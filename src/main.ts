import express from "express";
import { fileURLToPath } from "node:url";
import { Actor } from "apify";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createWebMarkdownMcpServer } from "./server.js";
import { extractCleanMarkdown } from "./tools/markdown.js";
import { extractStructuredMetadata } from "./tools/metadata.js";
import { extractCleanLinks } from "./tools/links.js";

export function createExpressApp() {
  const app = express();
  app.use(express.json());

  // Health check endpoint for Apify Standby container monitoring
  app.get("/health", (_req, res) => {
    res.status(200).json({
      status: "ok",
      server: "mcp-clean-web-markdown",
      version: "1.0.0",
      uptime: process.uptime(),
      standby: true,
      tools: [
        "extract_clean_markdown",
        "extract_structured_metadata",
        "extract_clean_links"
      ]
    });
  });

  // Root endpoint for simple discovery & ping
  app.get("/", (_req, res) => {
    res.status(200).json({
      name: "Clean Web-to-Markdown & Semantic Metadata MCP Server",
      version: "1.0.0",
      mcpEndpoint: "/mcp",
      healthEndpoint: "/health",
      protocol: "Streamable HTTP (MCP)",
      monetization: "Apify Pay-Per-Event (markdown-extract, metadata-extract, links-extract)"
    });
  });

  // Streamable HTTP MCP endpoint (POST)
  app.post("/mcp", async (req, res) => {
    const mcpServer = createWebMarkdownMcpServer();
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

  // If in Standby mode or running locally, start persistent HTTP listener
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
    // Fallback single-run mode for Apify Console manual runs or scheduled jobs
    console.log("[MCP Server] Running in single-run fallback mode...");
    const input = ((await Actor.getInput()) as any) || {};
    const mode = input.mode || input.action || "extract_clean_markdown";
    const targetUrl = input.url || "https://example.com";

    let result: any;
    switch (mode) {
      case "extract_clean_markdown":
        result = await extractCleanMarkdown({
          url: targetUrl,
          maxChars: input.maxChars,
          includeLinks: input.includeLinks
        });
        break;
      case "extract_structured_metadata":
        result = await extractStructuredMetadata({
          url: targetUrl
        });
        break;
      case "extract_clean_links":
        result = await extractCleanLinks({
          url: targetUrl,
          filterScope: input.filterScope,
          limit: input.limit
        });
        break;
      case "health":
      default:
        result = {
          status: "ok",
          message:
            "Web-to-Markdown & Structured Metadata MCP Server is operational. In production, configure usesStandbyMode: true.",
          availableTools: [
            "extract_clean_markdown",
            "extract_structured_metadata",
            "extract_clean_links"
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
