#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createWebMarkdownMcpServer } from "./server.js";
import { createExpressApp } from "./main.js";

async function main() {
  const args = process.argv.slice(2);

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
  const mcpServer = createWebMarkdownMcpServer();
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
