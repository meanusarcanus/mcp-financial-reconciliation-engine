import express from "express";
import { fileURLToPath } from "node:url";
import { Actor } from "apify";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createFinancialReconciliationMcpServer } from "./server.js";
import { auditInvoiceMath } from "./finance/invoice.js";
import { reconcileStatement } from "./finance/reconciliation.js";
import { executeFinancialCalculation, FinancialOperation } from "./finance/calculator.js";

export function createExpressApp() {
  const app = express();
  app.use(express.json({ limit: "2mb" }));

  // Root endpoint: handles Apify Standby readiness probe and root discovery
  app.get("/", (req, res) => {
    if (req.headers["x-apify-container-server-readiness-probe"]) {
      return res.status(200).json({
        ready: true,
        status: "ok",
        server: "mcp-financial-reconciliation-engine"
      });
    }

    return res.status(200).json({
      name: "mcp-financial-reconciliation-engine",
      version: "1.0.0",
      description: "Arbitrary-Precision Financial Reconciliation & Audit MCP Server",
      mcpEndpoint: "/mcp",
      healthEndpoint: "/health",
      protocol: "Streamable HTTP (MCP)",
      monetization: "Apify Pay-Per-Event (invoice-reconcile, statement-match, financial-calc)"
    });
  });

  // Health check endpoint for container monitoring
  app.get("/health", (_req, res) => {
    res.status(200).json({
      status: "ok",
      server: "mcp-financial-reconciliation-engine",
      version: "1.0.0",
      uptime: process.uptime(),
      standby: true,
      tools: [
        "reconcile_invoice_math",
        "match_statement_to_invoices",
        "exact_financial_calculator"
      ]
    });
  });

  // Streamable HTTP MCP endpoint (POST /mcp)
  app.post("/mcp", async (req, res) => {
    const mcpServer = createFinancialReconciliationMcpServer();
    try {
      // Stateless mode: sessionIdGenerator is undefined
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined
      });

      await mcpServer.connect(transport);
      await transport.handleRequest(req, res, req.body);

      res.on("close", () => {
        transport.close();
        mcpServer.close();
      });
    } catch (error: any) {
      console.error("[MCP Server] Error handling request:", error);
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: "2.0",
          error: {
            code: -32603,
            message: "Internal server error"
          },
          id: null
        });
      }
    }
  });

  // GET and DELETE /mcp (Stateless server returns 405 Method Not Allowed per MCP spec)
  app.get("/mcp", (_req, res) => {
    res.status(405).json({
      jsonrpc: "2.0",
      error: {
        code: -32000,
        message: "Method not allowed. Use POST /mcp for stateless Streamable HTTP requests."
      },
      id: null
    });
  });

  app.delete("/mcp", (_req, res) => {
    res.status(405).json({
      jsonrpc: "2.0",
      error: {
        code: -32000,
        message: "Method not allowed. Stateless server does not maintain sessions."
      },
      id: null
    });
  });

  return app;
}

async function main() {
  await Actor.init();

  // Register abort handler for clean container termination
  Actor.on("aborting", async () => {
    console.log("[Actor] Abort signal received from Apify platform, cleaning up...");
  });

  const isApifyStandby = process.env.APIFY_META_ORIGIN === "STANDBY";
  const isLocalDev = !Actor.isAtHome();

  // In Standby mode or local dev, listen for incoming HTTP / MCP requests
  if (isApifyStandby || isLocalDev) {
    const port = parseInt(
      process.env.ACTOR_STANDBY_PORT || process.env.PORT || "8080",
      10
    );
    const app = createExpressApp();

    const server = app.listen(port, "0.0.0.0", () => {
      console.log(
        `[MCP Server] Listening on 0.0.0.0:${port} | Mode: ${
          isApifyStandby ? "Apify Standby" : "Local Development"
        }`
      );
      console.log(`[MCP Server] MCP Endpoint: http://0.0.0.0:${port}/mcp`);
      console.log(`[MCP Server] Health Check: http://0.0.0.0:${port}/health`);
    });

    const shutdown = async () => {
      console.log("[MCP Server] Shutting down gracefully...");
      server.close();
      await Actor.exit();
    };

    process.on("SIGTERM", shutdown);
    process.on("SIGINT", shutdown);
  } else {
    // Fallback single-run mode for Apify Console manual runs or scheduled test jobs
    console.log("[MCP Server] Running in single-run fallback mode...");
    const input = ((await Actor.getInput()) as any) || {};
    const tool = input.tool || "health";
    const payload = input.payload || {};

    let result: any;
    try {
      switch (tool) {
        case "reconcile_invoice_math": {
          result = auditInvoiceMath(payload);
          try {
            await Actor.charge({ eventName: "invoice-reconcile" });
          } catch (e: any) {
            console.warn("[Actor Charge Notice]", e?.message);
          }
          break;
        }
        case "match_statement_to_invoices": {
          result = reconcileStatement(payload);
          try {
            await Actor.charge({ eventName: "statement-match" });
          } catch (e: any) {
            console.warn("[Actor Charge Notice]", e?.message);
          }
          break;
        }
        case "exact_financial_calculator": {
          result = executeFinancialCalculation(payload.operation as FinancialOperation, payload.params || {});
          try {
            await Actor.charge({ eventName: "financial-calc" });
          } catch (e: any) {
            console.warn("[Actor Charge Notice]", e?.message);
          }
          break;
        }
        case "health":
        default: {
          result = {
            status: "ok",
            server: "mcp-financial-reconciliation-engine",
            version: "1.0.0",
            message: "Financial Reconciliation MCP Server is operational. Deploy with usesStandbyMode: true.",
            availableTools: [
              "reconcile_invoice_math",
              "match_statement_to_invoices",
              "exact_financial_calculator"
            ]
          };
          break;
        }
      }
    } catch (err: any) {
      result = {
        valid: false,
        errorCode: "FALLBACK_EXECUTION_ERROR",
        reason: err?.message || String(err)
      };
    }

    console.log("[MCP Server] Fallback execution result:", JSON.stringify(result, null, 2));
    await Actor.setValue("OUTPUT", result);
    await Actor.exit();
  }
}

const isDirectEntry = Boolean(
  process.argv[1] &&
    (fileURLToPath(import.meta.url) === process.argv[1] ||
      process.argv[1].endsWith("/main.js") ||
      process.argv[1].endsWith("/main.ts"))
);

if (isDirectEntry && process.env.NODE_ENV !== "test") {
  main().catch(async (err) => {
    console.error("[MCP Server] Fatal initialization error:", err);
    await Actor.exit({ exitCode: 1 });
  });
}
