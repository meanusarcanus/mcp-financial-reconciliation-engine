import { describe, it, expect, vi, beforeEach } from "vitest";
import { Actor } from "apify";
import request from "supertest";
import { auditInvoiceMath } from "../src/finance/invoice.js";
import { reconcileStatement } from "../src/finance/reconciliation.js";
import {
  calculateIrr,
  calculateXirr,
  calculateAmortization,
  calculateFxConvert,
  calculateProrate,
  executeFinancialCalculation
} from "../src/finance/calculator.js";
import { createFinancialReconciliationMcpServer } from "../src/server.js";
import { createExpressApp } from "../src/main.js";

describe("Arbitrary-Precision Financial Tools", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  describe("Invoice Auditing & Float Traps (reconcile_invoice_math)", () => {
    it("eliminates classic JS 0.1 + 0.2 floating-point drift", () => {
      // In native JS: 0.1 + 0.2 = 0.30000000000000004
      const result = auditInvoiceMath({
        lineItems: [
          { quantity: 1, unitPrice: "0.10" },
          { quantity: 1, unitPrice: "0.20" }
        ],
        claimedGrandTotal: "0.30"
      });

      expect(result.exactSubtotal).toBe("0.30");
      expect(result.exactGrandTotal).toBe("0.30");
      expect(result.grandTotalDelta).toBe("0.00");
      expect(result.isReconciled).toBe(true);
      expect(result.lineDiscrepancies).toHaveLength(0);
    });

    it("detects a $0.01 OCR discrepancy on a 10-line invoice with tax", () => {
      // 10 line items at $100.55 each with 8.25% tax
      // Per line: subtotal = 100.55, tax = 100.55 * 0.0825 = 8.295375 -> rounded HALF_UP = 8.30
      // Line total = 108.85
      // 10 lines: exact subtotal = 1005.50, exact tax = 83.00, exact grand total = 1088.50
      const lineItems = Array.from({ length: 10 }, (_, i) => ({
        id: `item-${i + 1}`,
        description: `Consulting Unit ${i + 1}`,
        quantity: "1",
        unitPrice: "100.55",
        taxRatePercent: "8.25"
      }));

      // Case A: Claimed OCR total has a $0.01 penny discrepancy (1088.51 instead of 1088.50)
      const auditMismatch = auditInvoiceMath({
        lineItems,
        claimedSubtotal: "1005.50",
        claimedTaxTotal: "83.00",
        claimedGrandTotal: "1088.51"
      });

      expect(auditMismatch.isReconciled).toBe(false);
      expect(auditMismatch.exactSubtotal).toBe("1005.50");
      expect(auditMismatch.exactTaxTotal).toBe("83.00");
      expect(auditMismatch.exactGrandTotal).toBe("1088.50");
      expect(auditMismatch.grandTotalDelta).toBe("0.01");
      expect(auditMismatch.lineDiscrepancies).toHaveLength(1);
      expect(auditMismatch.lineDiscrepancies[0].type).toBe("GRAND_TOTAL_MISMATCH");
      expect(auditMismatch.auditSummary).toContain("AUDIT FAILED");

      // Case B: Correct claimed total reconciles perfectly
      const auditMatch = auditInvoiceMath({
        lineItems,
        claimedSubtotal: "1005.50",
        claimedTaxTotal: "83.00",
        claimedGrandTotal: "1088.50"
      });

      expect(auditMatch.isReconciled).toBe(true);
      expect(auditMatch.grandTotalDelta).toBe("0.00");
      expect(auditMatch.lineDiscrepancies).toHaveLength(0);
      expect(auditMatch.auditSummary).toContain("AUDIT PASSED");
    });

    it("supports Bankers Rounding (ROUND_HALF_EVEN) vs Commercial (ROUND_HALF_UP)", () => {
      // 12.5 cents: half up = 13, half even (bankers to even) = 12
      const lineItems = [{ quantity: 1, unitPrice: "0.125" }];

      const halfUpResult = auditInvoiceMath({
        lineItems,
        claimedGrandTotal: "0.13",
        currencyDecimals: 2,
        roundingMode: "HALF_UP"
      });
      expect(halfUpResult.exactGrandTotal).toBe("0.13");

      const bankersResult = auditInvoiceMath({
        lineItems,
        claimedGrandTotal: "0.12",
        currencyDecimals: 2,
        roundingMode: "BANKERS"
      });
      expect(bankersResult.exactGrandTotal).toBe("0.12");
    });
  });

  describe("Bank Statement to Invoice Reconciliation (match_statement_to_invoices)", () => {
    it("performs exact 1-to-1 matching and 1-to-many subset-sum payment matching", () => {
      const transactions = [
        // 1-to-1 exact match with INV-1
        { id: "TX-1", date: "2026-03-01", amount: "450.00", reference: "Inv 1 payment" },
        // 1-to-many lump-sum match: 2500.00 matches INV-2 (1500.00) + INV-3 (1000.00)
        { id: "TX-2", date: "2026-03-05", amount: "2500.00", reference: "Lump sum vendor pmt" },
        // Unmatched transaction
        { id: "TX-3", date: "2026-03-10", amount: "888.88", reference: "Unknown wire" }
      ];

      const invoices = [
        { id: "INV-1", dueDate: "2026-03-02", openAmount: "450.00", counterparty: "Acme Corp" },
        { id: "INV-2", dueDate: "2026-03-06", openAmount: "1500.00", counterparty: "Beta LLC" },
        { id: "INV-3", dueDate: "2026-03-07", openAmount: "1000.00", counterparty: "Beta LLC" },
        // Unmatched invoice
        { id: "INV-4", dueDate: "2026-03-15", openAmount: "99.00", counterparty: "Gamma Inc" }
      ];

      const result = reconcileStatement({
        transactions,
        invoices,
        toleranceAmount: "0.00",
        maxSubsetSize: 3
      });

      // 1-to-1 matches
      expect(result.exactMatches).toHaveLength(1);
      expect(result.exactMatches[0].transactionId).toBe("TX-1");
      expect(result.exactMatches[0].invoiceId).toBe("INV-1");
      expect(result.exactMatches[0].delta).toBe("0.00");

      // Subset matches
      expect(result.subsetMatches).toHaveLength(1);
      expect(result.subsetMatches[0].transactionId).toBe("TX-2");
      expect(result.subsetMatches[0].invoiceIds).toEqual(["INV-2", "INV-3"]);
      expect(result.subsetMatches[0].invoiceTotal).toBe("2500.00");
      expect(result.subsetMatches[0].delta).toBe("0.00");

      // Residuals
      expect(result.unmatchedTransactions).toHaveLength(1);
      expect(result.unmatchedTransactions[0].id).toBe("TX-3");
      expect(result.unmatchedInvoices).toHaveLength(1);
      expect(result.unmatchedInvoices[0].id).toBe("INV-4");

      // Total matched amount: 450.00 + 2500.00 = 2950.00
      expect(result.totalMatchedAmount).toBe("2950.00");
    });
  });

  describe("Arbitrary-Precision Financial Calculator (exact_financial_calculator)", () => {
    it("calculates exact XIRR with irregular cash flow dates", () => {
      // Cash flows: -$10,000 on 2025-01-01, +$3,000 on 2025-06-01, +$8,500 on 2026-01-01
      const result = calculateXirr({
        cashflows: [
          { amount: "-10000", date: "2025-01-01" },
          { amount: "3000", date: "2025-06-01" },
          { amount: "8500", date: "2026-01-01" }
        ]
      });

      expect(parseFloat(result.xirr)).toBeGreaterThan(0.17);
      expect(parseFloat(result.xirr)).toBeLessThan(0.19);
      expect(parseFloat(result.xirr)).toBeCloseTo(0.1807, 3);
      expect(result.xirrPercent).toBe("18.068413%");
      expect(parseFloat(result.npvAtSolution)).toBeCloseTo(0, 8);
    });

    it("calculates periodic IRR", () => {
      const result = calculateIrr({
        cashflows: ["-1000", "400", "400", "400"]
      });

      expect(parseFloat(result.irrPeriodic)).toBeGreaterThan(0.09);
      expect(parseFloat(result.irrPeriodic)).toBeLessThan(0.10);
    });

    it("generates loan amortization schedule with final-cent drift elimination", () => {
      // $12,000 loan at 6.0% annual interest over 12 monthly periods
      const scheduleResult = calculateAmortization({
        principal: "12000.00",
        annualRatePercent: "6.0",
        periods: 12,
        paymentFrequency: "MONTHLY"
      });

      expect(scheduleResult.periods).toBe(12);
      expect(scheduleResult.totalPrincipal).toBe("12000.00");
      expect(scheduleResult.schedule).toHaveLength(12);

      // Verify final period ending balance is EXACTLY 0.00
      const lastPeriod = scheduleResult.schedule[11];
      expect(lastPeriod.period).toBe(12);
      expect(lastPeriod.endingBalance).toBe("0.00");
    });

    it("calculates FX conversion with basis-point spread", () => {
      // 10,000 EUR to USD at mid rate 1.0850 with 25 bps spread on BUY
      const fx = calculateFxConvert({
        amount: "10000",
        rate: "1.0850",
        spreadBps: "25",
        direction: "BUY",
        decimals: 2
      });

      // midConverted = 10000 * 1.0850 = 10850.00
      // 25 bps = 0.0025 -> effectiveRate = 1.0850 * 1.0025 = 1.0877125
      // convertedAmount = 10877.13
      // spreadCost = 27.13
      expect(fx.midConvertedAmount).toBe("10850.00");
      expect(fx.convertedAmount).toBe("10877.13");
      expect(fx.spreadCost).toBe("27.13");
    });

    it("calculates subscription proration split with zero drift", () => {
      // Full monthly subscription $310.00 from 2026-03-01 to 2026-03-31 (30 days total)
      // Effective date 2026-03-16 (15 days remaining)
      const proration = calculateProrate({
        fullPeriodAmount: "310.00",
        periodStartDate: "2026-03-01",
        periodEndDate: "2026-03-31",
        effectiveDate: "2026-03-16",
        mode: "REMAINING_PERIOD",
        decimals: 2
      });

      expect(proration.totalDays).toBe(30);
      expect(proration.activeDays).toBe(15);
      expect(proration.proratedAmount).toBe("155.00");
      expect(proration.unearnedAmount).toBe("155.00");
    });
  });

  describe("Zero-Exception Telemetry & Apify Charging Safeguards", () => {
    it("never calls Actor.charge() when validation fails on malformed input", async () => {
      const chargeSpy = vi.spyOn(Actor, "charge").mockResolvedValue(undefined as any);
      const server = createFinancialReconciliationMcpServer();

      // Retrieve tools registered on McpServer
      const tools = (server as any)._registeredTools;
      expect(tools["reconcile_invoice_math"]).toBeDefined();

      // Invoke with malformed numeric string
      const invalidResult = await tools["reconcile_invoice_math"].handler({
        lineItems: [
          { quantity: "NOT_A_NUMBER", unitPrice: "10.00" }
        ],
        claimedGrandTotal: "10.00",
        currencyDecimals: 2,
        roundingMode: "HALF_UP"
      });

      const parsedResponse = JSON.parse(invalidResult.content[0].text);
      expect(parsedResponse.valid).toBe(false);
      expect(parsedResponse.errorCode).toBe("INVOICE_AUDIT_ERROR");
      expect(parsedResponse.reason).toContain("Failed to parse decimal value");

      // Verify Actor.charge was NOT called on validation error!
      expect(chargeSpy).not.toHaveBeenCalled();
    });

    it("calls Actor.charge() only upon valid computation", async () => {
      const chargeSpy = vi.spyOn(Actor, "charge").mockResolvedValue(undefined as any);
      const server = createFinancialReconciliationMcpServer();

      const tools = (server as any)._registeredTools;

      // Valid financial calculation
      const validResult = await tools["exact_financial_calculator"].handler({
        operation: "FX_CONVERT",
        params: {
          amount: "1000",
          rate: "1.25",
          spreadBps: "10"
        }
      });

      const parsedResponse = JSON.parse(validResult.content[0].text);
      expect(parsedResponse.valid).toBe(true);
      expect(parsedResponse.operation).toBe("FX_CONVERT");

      // Verify Actor.charge WAS called with 'financial-calc'
      expect(chargeSpy).toHaveBeenCalledTimes(1);
      expect(chargeSpy).toHaveBeenCalledWith({ eventName: "financial-calc" });
    });
  });

  describe("Apify Standby Readiness Probe & Streamable HTTP Server", () => {
    const app = createExpressApp();

    it("immediately returns 200 OK for Apify standby readiness probe", async () => {
      const res = await request(app)
        .get("/")
        .set("x-apify-container-server-readiness-probe", "true");

      expect(res.status).toBe(200);
      expect(res.body.ready).toBe(true);
      expect(res.body.server).toBe("mcp-financial-reconciliation-engine");
    });

    it("returns 200 OK and tool listing on /health", async () => {
      const res = await request(app).get("/health");

      expect(res.status).toBe(200);
      expect(res.body.status).toBe("ok");
      expect(res.body.tools).toContain("reconcile_invoice_math");
      expect(res.body.tools).toContain("match_statement_to_invoices");
      expect(res.body.tools).toContain("exact_financial_calculator");
    });

    it("returns 405 Method Not Allowed on GET /mcp per MCP Streamable HTTP spec", async () => {
      const res = await request(app).get("/mcp");
      expect(res.status).toBe(405);
      expect(res.body.error.code).toBe(-32000);
    });
  });
});
