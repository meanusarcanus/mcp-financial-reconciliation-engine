#!/usr/bin/env node

/**
 * Live MCP Standby Server Verification & Telemetry-Warming Script
 * Tests all 3 financial MCP tools across valid audits, edge-cases, and invalid-input safeguards.
 */

import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";

// 1. Load .env if present
const envPath = path.resolve(process.cwd(), ".env");
if (fs.existsSync(envPath)) {
  const lines = fs.readFileSync(envPath, "utf-8").split("\n");
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx !== -1) {
      const key = trimmed.slice(0, eqIdx).trim();
      const val = trimmed.slice(eqIdx + 1).trim().replace(/^['"]|['"]$/g, "");
      if (!process.env[key]) {
        process.env[key] = val;
      }
    }
  }
}

const STANDBY_URL =
  process.env.STANDBY_URL ||
  "http://localhost:8080/mcp";
const APIFY_TOKEN = process.env.APIFY_TOKEN;

console.log("====================================================================");
console.log("  🚀 FINANCIAL MCP STANDBY SERVER VERIFICATION & TEST RUN");
console.log("====================================================================");
console.log(`Endpoint Target: ${STANDBY_URL}`);
console.log(`Started At:      ${new Date().toISOString()}`);
console.log("--------------------------------------------------------------------\n");

const TEST_CASES = [
  // --- Category 1: Invoice Auditing ---
  {
    category: "Invoice Math",
    tool: "reconcile_invoice_math",
    input: {
      lineItems: [
        { id: "L1", description: "Cloud Compute", quantity: "4", unitPrice: "250.00", discountAmount: "50.00", taxRatePercent: "8.25" },
        { id: "L2", description: "Dedicated Support", quantity: "1", unitPrice: "500.00", discountAmount: "0.00", taxRatePercent: "8.25" }
      ],
      claimedSubtotal: "1450.00",
      claimedTaxTotal: "119.63",
      claimedGrandTotal: "1569.63"
    },
    targetDisplay: "Exact 2-line invoice audit",
    validate: (res) => res?.valid === true && res?.isReconciled === true && res?.exactGrandTotal === "1569.63"
  },
  {
    category: "Invoice Math",
    tool: "reconcile_invoice_math",
    input: {
      lineItems: [
        { quantity: "1", unitPrice: "100.00", taxRatePercent: "10" }
      ],
      claimedGrandTotal: "110.01" // 1-cent discrepancy
    },
    targetDisplay: "Penny discrepancy detection",
    validate: (res) => res?.valid === true && res?.isReconciled === false && res?.grandTotalDelta === "0.01"
  },

  // --- Category 2: Bank Statement Matching ---
  {
    category: "Statement Match",
    tool: "match_statement_to_invoices",
    input: {
      transactions: [
        { id: "TX-1", date: "2026-03-01", amount: "500.00", reference: "Client A" },
        { id: "TX-2", date: "2026-03-05", amount: "1200.00", reference: "Lump sum B+C" }
      ],
      invoices: [
        { id: "INV-A", openAmount: "500.00", counterparty: "Client A" },
        { id: "INV-B", openAmount: "700.00", counterparty: "Client B" },
        { id: "INV-C", openAmount: "500.00", counterparty: "Client C" }
      ],
      toleranceAmount: "0.00",
      maxSubsetSize: 3
    },
    targetDisplay: "1-to-1 and 1-to-many subset match",
    validate: (res) => res?.valid === true && res?.exactMatches?.length === 1 && res?.subsetMatches?.length === 1
  },

  // --- Category 3: Financial Calculations ---
  {
    category: "Calculator",
    tool: "exact_financial_calculator",
    input: {
      operation: "XIRR",
      params: {
        cashflows: [
          { amount: "-10000", date: "2025-01-01" },
          { amount: "3000", date: "2025-06-01" },
          { amount: "8500", date: "2026-01-01" }
        ]
      }
    },
    targetDisplay: "XIRR irregular cashflows",
    validate: (res) => res?.valid === true && res?.result?.xirrPercent?.includes("%")
  },
  {
    category: "Calculator",
    tool: "exact_financial_calculator",
    input: {
      operation: "AMORTIZATION",
      params: {
        principal: "10000.00",
        annualRatePercent: "5.5",
        periods: 12,
        paymentFrequency: "MONTHLY"
      }
    },
    targetDisplay: "Amortization schedule",
    validate: (res) => res?.valid === true && res?.schedule?.length === 12 && res?.schedule[11]?.endingBalance === "0.00"
  },
  {
    category: "Calculator",
    tool: "exact_financial_calculator",
    input: {
      operation: "FX_CONVERT",
      params: {
        amount: "5000",
        rate: "1.0850",
        spreadBps: "20",
        direction: "BUY"
      }
    },
    targetDisplay: "FX conversion with 20 bps spread",
    validate: (res) => res?.valid === true && res?.result?.convertedAmount
  },

  // --- Category 4: Zero-Exception Telemetry ---
  {
    category: "Zero-Exception",
    tool: "exact_financial_calculator",
    input: {
      operation: "XIRR",
      params: {
        cashflows: [{ amount: "1000", date: "invalid-date" }]
      }
    },
    targetDisplay: "Zero-exception invalid date handling",
    validate: (res) => res?.valid === false && res?.errorCode === "CALCULATION_ERROR"
  }
];

async function runVerification() {
  let passed = 0;
  let failed = 0;

  for (let i = 0; i < TEST_CASES.length; i++) {
    const tc = TEST_CASES[i];
    const rpcPayload = {
      jsonrpc: "2.0",
      id: i + 1,
      method: "tools/call",
      params: {
        name: tc.tool,
        arguments: tc.input
      }
    };

    const headers = {
      "Content-Type": "application/json",
      "Accept": "application/json, text/event-stream"
    };
    if (APIFY_TOKEN) {
      headers["Authorization"] = `Bearer ${APIFY_TOKEN}`;
    }

    const t0 = performance.now();
    try {
      const res = await fetch(STANDBY_URL, {
        method: "POST",
        headers,
        body: JSON.stringify(rpcPayload)
      });

      const resText = await res.text();
      let json;
      if (resText.includes("data:")) {
        const dataLine = resText.split("\n").find((l) => l.startsWith("data:"));
        json = JSON.parse(dataLine ? dataLine.replace(/^data:\s*/, "") : resText);
      } else {
        json = JSON.parse(resText);
      }

      const latencyMs = (performance.now() - t0).toFixed(1);
      const contentText = json?.result?.content?.[0]?.text;
      const parsedData = contentText ? JSON.parse(contentText) : json;

      const ok = tc.validate(parsedData);
      if (ok) {
        passed++;
        console.log(`[PASS] [${tc.category}] ${tc.targetDisplay} (${latencyMs}ms)`);
      } else {
        failed++;
        console.error(`[FAIL] [${tc.category}] ${tc.targetDisplay} (${latencyMs}ms) -> Response:`, parsedData);
      }
    } catch (err) {
      failed++;
      console.error(`[ERROR] [${tc.category}] ${tc.targetDisplay} ->`, err.message);
    }
  }

  console.log("\n--------------------------------------------------------------------");
  console.log(`Verification Summary: Passed: ${passed} / ${TEST_CASES.length} | Failed: ${failed}`);
  console.log("====================================================================");
}

runVerification();
