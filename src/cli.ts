#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createFinancialReconciliationMcpServer } from "./server.js";
import { createExpressApp } from "./main.js";

async function main() {
  const args = process.argv.slice(2);

  // If --remote flag or APIFY_ACTOR_URL env var passed, proxy stdio to remote Apify Standby Actor
  const remoteIndex = args.indexOf("--remote");
  const remoteUrlStr = remoteIndex !== -1 ? args[remoteIndex + 1] : process.env.APIFY_ACTOR_URL;
  const tokenIndex = args.indexOf("--token");
  const token = tokenIndex !== -1 ? args[tokenIndex + 1] : process.env.APIFY_TOKEN;

  if (remoteUrlStr) {
    const remoteUrl = new URL(remoteUrlStr);
    if (token && !remoteUrl.searchParams.has("token")) {
      remoteUrl.searchParams.set("token", token);
    }
    const clientTransport = new StreamableHTTPClientTransport(remoteUrl);
    const serverTransport = new StdioServerTransport();

    serverTransport.onmessage = async (msg) => {
      await clientTransport.send(msg);
    };
    clientTransport.onmessage = async (msg) => {
      await serverTransport.send(msg);
    };
    serverTransport.onerror = (err) => console.error("[MCP Proxy] Stdio error:", err);
    clientTransport.onerror = (err) => console.error("[MCP Proxy] Remote error:", err);

    await clientTransport.start();
    await serverTransport.start();

    const cleanup = async () => {
      await clientTransport.close().catch(() => {});
      await serverTransport.close().catch(() => {});
      process.exit(0);
    };
    process.on("SIGINT", cleanup);
    process.on("SIGTERM", cleanup);
    return;
  }

  // If --port or --http flag passed, run in HTTP mode
  const portIndex = args.indexOf("--port");
  const isHttp = args.includes("--http") || portIndex !== -1;

  if (isHttp) {
    const port = portIndex !== -1 && args[portIndex + 1] ? parseInt(args[portIndex + 1], 10) : 8080;
    const app = createExpressApp();
    const server = app.listen(port, "0.0.0.0", () => {
      console.error(`[MCP Server] Listening on http://0.0.0.0:${port}/mcp`);
      console.error(`[MCP Server] Health check on http://0.0.0.0:${port}/health`);
    });

    process.on("SIGTERM", () => server.close());
    process.on("SIGINT", () => server.close());
    return;
  }

  // Default: stdio transport for Claude Desktop, Cursor, and Smithery
  const mcpServer = createFinancialReconciliationMcpServer();
  const transport = new StdioServerTransport();

  await mcpServer.connect(transport);

  process.on("SIGINT", async () => {
    await mcpServer.close();
    process.exit(0);
  });
  process.on("SIGTERM", async () => {
    await mcpServer.close();
    process.exit(0);
  });
}

main().catch((err) => {
  console.error("Fatal error running MCP CLI:", err);
  process.exit(1);
});
