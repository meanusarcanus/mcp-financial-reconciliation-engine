#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createVerificationMcpServer } from "./server.js";
import { createExpressApp } from "./main.js";

async function runCli() {
  const args = process.argv.slice(2);
  const isHttp =
    args.includes("--http") ||
    process.env.PORT !== undefined ||
    process.env.APIFY_META_ORIGIN !== undefined;

  if (isHttp) {
    const port = parseInt(process.env.PORT || "8080", 10);
    const app = createExpressApp();
    app.listen(port, "0.0.0.0", () => {
      console.error(`[MCP Technical Verification] HTTP Server listening on port ${port}`);
      console.error(`[MCP Technical Verification] Endpoint: http://0.0.0.0:${port}/mcp`);
    });
  } else {
    // Default mode: Stdio transport for Claude Desktop, Cursor, Cline, Windsurf
    const server = createVerificationMcpServer();
    const transport = new StdioServerTransport();
    await server.connect(transport);
  }
}

runCli().catch((err) => {
  console.error("Fatal error in MCP CLI:", err);
  process.exit(1);
});
