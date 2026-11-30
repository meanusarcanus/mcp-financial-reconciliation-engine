import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { Actor } from "apify";
import { auditInvoiceMath } from "./finance/invoice.js";
import { reconcileStatement } from "./finance/reconciliation.js";
import { executeFinancialCalculation, FinancialOperation } from "./finance/calculator.js";

/**
 * Safely executes Apify Actor.charge, logging any spending cap or charging limitation
 * without failing the response to the caller.
 */
async function safeCharge(eventName: string): Promise<void> {
  try {
    // Only charge if running inside Apify environment or Actor is initialized
    if (typeof Actor.charge === "function") {
      await Actor.charge({ eventName });
    }
  } catch (chargeErr: any) {
    console.warn(`[Apify Charge Notice] Failed to charge event '${eventName}': ${chargeErr?.message || chargeErr}`);
  }
}

/**
 * Formats a successful MCP text content response.
 */
function successResponse(data: Record<string, any>) {
  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify({ valid: true, ...data }, null, 2)
      }
    ]
  };
}

/**
 * Formats a validation error MCP text content response without throwing and without charging.
 */
function errorResponse(errorCode: string, reason: string) {
  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(
          {
            valid: false,
            errorCode,
            reason
          },
          null,
          2
        )
      }
    ]
  };
}

/**
 * Creates and configures the production-ready Model Context Protocol (MCP) server.
 * Uses exact vector-matched descriptions starting with "Use whenever..." and accounting keywords.
 */
export function createFinancialReconciliationMcpServer(): McpServer {
  const server = new McpServer(
    {
      name: "mcp-financial-reconciliation-engine",
      version: "1.0.0"
    },
    {
      capabilities: {
        tools: {}
      }
    }
  );

  // Tool 1: reconcile_invoice_math
  server.tool(
    "reconcile_invoice_math",
    "Deterministically audits invoice line items, quantities, unit prices, discounts, tax rates, and totals using arbitrary-precision Decimal arithmetic to detect penny discrepancies and OCR extraction errors. Use whenever an AI agent extracts, verifies, or validates an invoice, receipt, purchase order, or quote before posting to accounting or ERP systems.",
    {
      lineItems: z
        .array(
          z.object({
            id: z.string().optional().describe("Optional unique line item identifier or SKU."),
            description: z.string().optional().describe("Optional product or service description."),
            quantity: z
              .union([z.string(), z.number()])
              .describe("Quantity billed (e.g. '3' or 3)."),
            unitPrice: z
              .union([z.string(), z.number()])
              .describe("Unit price per item (e.g. '19.99' or 19.99)."),
            discountAmount: z
              .union([z.string(), z.number()])
              .default("0")
              .describe("Line-item discount amount (default: '0')."),
            taxRatePercent: z
              .union([z.string(), z.number()])
              .default("0")
              .describe("Line-item tax percentage rate (e.g. '8.25' or 8.25, default: '0')."),
            claimedLineTotal: z
              .union([z.string(), z.number()])
              .optional()
              .describe("Optional OCR-claimed line item total to audit individually.")
          })
        )
        .min(1)
        .max(500)
        .describe("Array of 1 to 500 invoice line items to audit with arbitrary precision."),
      claimedSubtotal: z
        .union([z.string(), z.number()])
        .optional()
        .describe("Optional claimed net subtotal from the invoice document before tax."),
      claimedTaxTotal: z
        .union([z.string(), z.number()])
        .optional()
        .describe("Optional claimed total tax from the invoice document."),
      claimedGrandTotal: z
        .union([z.string(), z.number()])
        .describe("Claimed invoice grand total to audit against calculated line items."),
      currencyDecimals: z
        .number()
        .int()
        .min(0)
        .max(8)
        .default(2)
        .describe("Currency decimal places for precision quantization (0-8, default: 2)."),
      roundingMode: z
        .enum(["HALF_UP", "BANKERS"])
        .default("HALF_UP")
        .describe("Rounding mode: 'HALF_UP' (standard commercial) or 'BANKERS' (round half to even).")
    },
    async (args) => {
      try {
        const audit = auditInvoiceMath({
          lineItems: args.lineItems,
          claimedSubtotal: args.claimedSubtotal,
          claimedTaxTotal: args.claimedTaxTotal,
          claimedGrandTotal: args.claimedGrandTotal,
          currencyDecimals: args.currencyDecimals,
          roundingMode: args.roundingMode
        });

        // Charge ONLY after successful audit
        await safeCharge("invoice-reconcile");

        return successResponse(audit);
      } catch (err: any) {
        return errorResponse("INVOICE_AUDIT_ERROR", err?.message || String(err));
      }
    }
  );

  // Tool 2: match_statement_to_invoices
  server.tool(
    "match_statement_to_invoices",
    "Reconciles bank statement transactions against open invoices or bills using exact decimal matching, date-window filtering, and bounded subset-sum matching (matching one lump-sum payment to multiple invoices). Use whenever automating accounts receivable/payable reconciliation, matching payments to open invoices, or auditing bank statement balances.",
    {
      transactions: z
        .array(
          z.object({
            id: z.string().describe("Transaction unique identifier (e.g. 'TX-1001')."),
            date: z.string().describe("Transaction booking date in ISO 8601 format (YYYY-MM-DD)."),
            amount: z
              .union([z.string(), z.number()])
              .describe("Exact transaction amount (e.g. '1250.00' or 1250.00)."),
            reference: z.string().optional().describe("Optional bank payment reference or memo.")
          })
        )
        .min(1)
        .max(200)
        .describe("Array of 1 to 200 bank statement transactions to reconcile."),
      invoices: z
        .array(
          z.object({
            id: z.string().describe("Invoice or bill unique identifier (e.g. 'INV-2026-001')."),
            dueDate: z
              .string()
              .optional()
              .describe("Optional invoice due date in ISO 8601 format (YYYY-MM-DD)."),
            openAmount: z
              .union([z.string(), z.number()])
              .describe("Exact open balance amount of the invoice."),
            counterparty: z
              .string()
              .optional()
              .describe("Optional customer or vendor counterparty name.")
          })
        )
        .min(1)
        .max(200)
        .describe("Array of 1 to 200 open invoices or bills."),
      toleranceAmount: z
        .union([z.string(), z.number()])
        .default("0.00")
        .describe("Acceptable discrepancy tolerance (e.g. '0.00' for exact matching, or '0.05' for penny rounding tolerance)."),
      maxSubsetSize: z
        .number()
        .int()
        .min(1)
        .max(5)
        .default(3)
        .describe("Maximum number of open invoices to combine in subset-sum matching for a single lump-sum transaction (1-5, default: 3).")
    },
    async (args) => {
      try {
        const matchResult = reconcileStatement({
          transactions: args.transactions,
          invoices: args.invoices,
          toleranceAmount: args.toleranceAmount,
          maxSubsetSize: args.maxSubsetSize
        });

        // Charge ONLY after successful reconciliation
        await safeCharge("statement-match");

        return successResponse(matchResult);
      } catch (err: any) {
        return errorResponse("STATEMENT_RECONCILIATION_ERROR", err?.message || String(err));
      }
    }
  );

  // Tool 3: exact_financial_calculator
  server.tool(
    "exact_financial_calculator",
    "Executes arbitrary-precision financial and treasury calculations including IRR, XIRR (irregular cashflow dates), loan/lease amortization schedules, FX spread conversions, and exact pro-rata subscription billing splits with zero floating-point drift. Use whenever a finance or treasury agent needs exact monetary math, yield metrics, or payment schedules.",
    {
      operation: z
        .enum(["IRR", "XIRR", "AMORTIZATION", "FX_CONVERT", "PRORATE"])
        .describe("Financial operation to execute: 'IRR', 'XIRR', 'AMORTIZATION', 'FX_CONVERT', or 'PRORATE'."),
      params: z
        .record(z.any())
        .describe("Operation-specific parameter payload (e.g. cashflows, dates, principal, annualRatePercent, periods, amount, rate, spreadBps).")
    },
    async (args) => {
      try {
        const result = executeFinancialCalculation(args.operation as FinancialOperation, args.params);

        // Charge ONLY after successful calculation
        await safeCharge("financial-calc");

        return successResponse(result);
      } catch (err: any) {
        return errorResponse("CALCULATION_ERROR", err?.message || String(err));
      }
    }
  );

  return server;
}
