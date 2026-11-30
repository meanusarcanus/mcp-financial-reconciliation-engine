import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { extractCleanMarkdown } from "./tools/markdown.js";
import { extractStructuredMetadata } from "./tools/metadata.js";
import { extractCleanLinks } from "./tools/links.js";

/**
 * Creates and configures the production-ready Model Context Protocol (MCP) server.
 * All tool descriptions use vector-matched semantic keywords and explicit conditional triggers ("Use whenever...").
 */
export function createWebMarkdownMcpServer(): McpServer {
  const server = new McpServer(
    {
      name: "mcp-clean-web-markdown",
      version: "1.0.0"
    },
    {
      capabilities: {
        tools: {}
      }
    }
  );

  // Tool 1: extract_clean_markdown
  server.tool(
    "extract_clean_markdown",
    "Fetches a public web page, documentation page, or article and converts its main content into clean, noise-free GitHub-Flavored Markdown with code blocks and tables preserved. Use whenever an AI agent needs to read a URL, documentation page, blog post, or reference article without raw HTML bloat or token overflow.",
    {
      url: z
        .string()
        .url()
        .describe("Public HTTP/HTTPS URL of the web page, article, or documentation to extract."),
      maxChars: z
        .number()
        .int()
        .min(500)
        .max(100000)
        .default(12000)
        .describe("Maximum character limit for extracted Markdown to enforce context-window token budgeting (default: 12000)."),
      includeLinks: z
        .boolean()
        .default(false)
        .describe("Whether to preserve hyperlinks in Markdown output. Set false (default) to minimize token consumption.")
    },
    async (args) => {
      try {
        const result = await extractCleanMarkdown({
          url: args.url,
          maxChars: args.maxChars,
          includeLinks: args.includeLinks
        });

        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(result, null, 2)
            }
          ]
        };
      } catch (err: any) {
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                {
                  success: false,
                  url: args.url,
                  errorCode: "TOOL_EXECUTION_ERROR",
                  reason: err.message || String(err)
                },
                null,
                2
              )
            }
          ]
        };
      }
    }
  );

  // Tool 2: extract_structured_metadata
  server.tool(
    "extract_structured_metadata",
    "Extracts structured semantic metadata from a URL including JSON-LD / Schema.org objects, OpenGraph tags, Twitter cards, canonical URL, language, and heading outline (H1-H3). Use whenever inspecting page schema, verifying SEO/article metadata, or mapping documentation structure before full extraction.",
    {
      url: z
        .string()
        .url()
        .describe("Public HTTP/HTTPS URL to inspect for structured semantic metadata, JSON-LD, and OpenGraph tags.")
    },
    async (args) => {
      try {
        const result = await extractStructuredMetadata({
          url: args.url
        });

        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(result, null, 2)
            }
          ]
        };
      } catch (err: any) {
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                {
                  success: false,
                  url: args.url,
                  errorCode: "TOOL_EXECUTION_ERROR",
                  reason: err.message || String(err)
                },
                null,
                2
              )
            }
          ]
        };
      }
    }
  );

  // Tool 3: extract_clean_links
  server.tool(
    "extract_clean_links",
    "Extracts and deduplicates clean, categorized outbound and internal navigation links (with anchor text) from a public web page while filtering out tracking parameters and boilerplate clutter. Use whenever discovering documentation subpages, sitemaps, or outbound references on a site.",
    {
      url: z
        .string()
        .url()
        .describe("Public HTTP/HTTPS URL to extract and deduplicate clean navigation links from."),
      filterScope: z
        .enum(["all", "internal", "external"])
        .default("all")
        .describe("Filter scope for extracted links: 'all', 'internal' (same domain/subdomains), or 'external'."),
      limit: z
        .number()
        .int()
        .min(1)
        .max(200)
        .default(50)
        .describe("Maximum number of deduplicated links to return (1-200, default: 50).")
    },
    async (args) => {
      try {
        const result = await extractCleanLinks({
          url: args.url,
          filterScope: args.filterScope,
          limit: args.limit
        });

        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(result, null, 2)
            }
          ]
        };
      } catch (err: any) {
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                {
                  success: false,
                  url: args.url,
                  errorCode: "TOOL_EXECUTION_ERROR",
                  reason: err.message || String(err)
                },
                null,
                2
              )
            }
          ]
        };
      }
    }
  );

  return server;
}
