import express from "express";
import { fileURLToPath } from "node:url";
import { Actor } from "apify";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createVerificationMcpServer } from "./server.js";
import { auditDomainEmailSecurity } from "./tools/emailSecurity.js";
import { inspectSslCertificate } from "./tools/sslInspection.js";
import { verifyWebhookEndpoint } from "./tools/webhookProbe.js";
import { checkDnsblSpamBlacklists } from "./tools/dnsblCheck.js";
import { auditAiCrawlerFirewall } from "./tools/aiFirewallAudit.js";
import { detectSubdomainTakeover } from "./tools/subdomainTakeover.js";
import { auditCompleteInfrastructureHealth } from "./tools/compositeHealth.js";
import { createX402Middleware } from "./security/x402.js";

export function createExpressApp() {
  const app = express();
  app.use(express.json());

  // Health check endpoint for Apify Standby container monitoring
  app.get("/health", (_req, res) => {
    res.status(200).json({
      status: "ok",
      server: "mcp-technical-verification",
      version: "1.0.0",
      uptime: process.uptime(),
      standby: true,
      tools: [
        "audit_domain_email_security",
        "inspect_ssl_certificate",
        "verify_webhook_endpoint",
        "check_dnsbl_spam_blacklists",
        "audit_ai_crawler_firewall",
        "detect_subdomain_takeover",
        "audit_complete_infrastructure_health"
      ]
    });
  });

  // Root endpoint for simple ping
  app.get("/", (_req, res) => {
    res.status(200).json({
      name: "Deterministic Technical Verification MCP Server",
      mcpEndpoint: "/mcp",
      healthEndpoint: "/health",
      protocol: "Streamable HTTP (MCP)",
      monetization: {
        web2: "Apify Pay-Per-Event (Bearer Token)",
        web3: "x402 Micropayments on Base (USDC)"
      }
    });
  });

  // Dual-channel billing & payment verification middleware (x402 + Apify Bearer)
  app.use(createX402Middleware());

  // Streamable HTTP MCP endpoint (POST)
  app.post("/mcp", async (req, res) => {
    const mcpServer = createVerificationMcpServer();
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
      console.error("Error handling MCP request:", error);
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

  // GET and DELETE /mcp (Stateless mode returns 405 Method Not Allowed per MCP spec)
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

  const isApifyStandby = process.env.APIFY_META_ORIGIN === "STANDBY";
  const isLocalDev = !Actor.isAtHome();

  // If in Standby mode or running locally, start the HTTP server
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
    // Fallback single-run mode for automated console testing or CLI execution
    console.log("[MCP Server] Running in single-run fallback mode...");
    const input = ((await Actor.getInput()) as any) || {};
    const action = input.action || "health";

    let result: any;
    switch (action) {
      case "audit_domain_email_security":
        result = await auditDomainEmailSecurity({
          domain: input.domain || "google.com",
          dkimSelectors: input.dkimSelectors,
          verbose: input.verbose
        });
        break;
      case "inspect_ssl_certificate":
        result = await inspectSslCertificate({
          hostname: input.hostname || "cloudflare.com",
          port: input.port || 443,
          verbose: input.verbose
        });
        break;
      case "verify_webhook_endpoint":
        result = await verifyWebhookEndpoint({
          url: input.url || "https://httpbin.org/get",
          expectedStatus: input.expectedStatus || 200,
          verbose: input.verbose
        });
        break;
      case "check_dnsbl_spam_blacklists":
        result = await checkDnsblSpamBlacklists({
          target: input.target || "8.8.8.8",
          verbose: input.verbose
        });
        break;
      case "audit_ai_crawler_firewall":
        result = await auditAiCrawlerFirewall({
          domain: input.domain || "https://openai.com",
          verbose: input.verbose
        });
        break;
      case "detect_subdomain_takeover":
        result = await detectSubdomainTakeover({
          domain: input.domain || "example.com",
          verbose: input.verbose
        });
        break;
      case "audit_complete_infrastructure_health":
        result = await auditCompleteInfrastructureHealth({
          domain: input.domain || "google.com",
          webhookUrl: input.webhookUrl,
          port: input.port || 443,
          verbose: input.verbose
        });
        break;
      case "health":
      default:
        result = {
          status: "ok",
          message:
            "Deterministic Technical Verification MCP Server is operational. In production, configure usesStandbyMode: true.",
          availableTools: [
            "audit_domain_email_security",
            "inspect_ssl_certificate",
            "verify_webhook_endpoint",
            "check_dnsbl_spam_blacklists",
            "audit_ai_crawler_firewall",
            "detect_subdomain_takeover",
            "audit_complete_infrastructure_health"
          ]
        };
        break;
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
