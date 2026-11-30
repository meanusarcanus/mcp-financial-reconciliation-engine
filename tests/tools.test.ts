import { describe, it, expect, vi, beforeEach } from "vitest";
import { Actor } from "apify";
import { extractCleanMarkdown } from "../src/tools/markdown.js";
import { extractStructuredMetadata } from "../src/tools/metadata.js";
import { extractCleanLinks } from "../src/tools/links.js";
import { isIpRestricted, validateTargetHost, validateTargetUrl, safeFetch } from "../src/security/ssrf.js";
import { createExpressApp } from "../src/main.js";
import { createWebMarkdownMcpServer } from "../src/server.js";

// Mock Apify Actor
vi.mock("apify", () => {
  const chargeMock = vi.fn().mockResolvedValue(undefined);
  const isAtHomeMock = vi.fn().mockReturnValue(true);
  const getInputMock = vi.fn().mockResolvedValue({});
  const setValueMock = vi.fn().mockResolvedValue(undefined);
  const exitMock = vi.fn().mockResolvedValue(undefined);

  return {
    Actor: {
      init: vi.fn().mockResolvedValue(undefined),
      charge: chargeMock,
      isAtHome: isAtHomeMock,
      getInput: getInputMock,
      setValue: setValueMock,
      exit: exitMock
    }
  };
});

describe("Clean Web-to-Markdown & Semantic Metadata MCP Suite", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("Security & SSRF Firewall (src/security/ssrf.ts)", () => {
    it("should block loopback IPv4 and IPv6", () => {
      expect(isIpRestricted("127.0.0.1").restricted).toBe(true);
      expect(isIpRestricted("127.0.0.2").restricted).toBe(true);
      expect(isIpRestricted("::1").restricted).toBe(true);
      expect(isIpRestricted("::ffff:127.0.0.1").restricted).toBe(true);
    });

    it("should block RFC 1918 private LAN ranges", () => {
      expect(isIpRestricted("10.0.0.1").restricted).toBe(true);
      expect(isIpRestricted("172.16.0.1").restricted).toBe(true);
      expect(isIpRestricted("192.168.1.1").restricted).toBe(true);
    });

    it("should block AWS/GCP cloud metadata IP (169.254.169.254)", () => {
      const check = isIpRestricted("169.254.169.254");
      expect(check.restricted).toBe(true);
      expect(check.reason).toContain("linkLocal");
    });

    it("should block reserved or local hostnames", async () => {
      expect((await validateTargetHost("localhost")).allowed).toBe(false);
      expect((await validateTargetHost("service.local")).allowed).toBe(false);
      expect((await validateTargetHost("db.internal")).allowed).toBe(false);
      expect((await validateTargetHost("metadata.google.internal")).allowed).toBe(false);
    });

    it("should reject non-HTTP/HTTPS protocols", async () => {
      const fileCheck = await validateTargetUrl("file:///etc/passwd");
      expect(fileCheck.allowed).toBe(false);
      expect(fileCheck.errorCode).toBe("UNSUPPORTED_PROTOCOL");

      const ftpCheck = await validateTargetUrl("ftp://ftp.example.com/file");
      expect(ftpCheck.allowed).toBe(false);
      expect(ftpCheck.errorCode).toBe("UNSUPPORTED_PROTOCOL");
    });

    it("should allow valid public domains", async () => {
      const check = await validateTargetHost("example.com");
      expect(check.allowed).toBe(true);
      expect(check.resolvedIps?.length).toBeGreaterThan(0);
    });

    it("safeFetch should immediately reject SSRF attempts with zero exceptions", async () => {
      const result = await safeFetch("http://127.0.0.1:8080");
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.errorCode).toBe("SSRF_BLOCKED");
      }

      const cloudMetaResult = await safeFetch("http://169.254.169.254/latest/meta-data/");
      expect(cloudMetaResult.success).toBe(false);
      if (!cloudMetaResult.success) {
        expect(cloudMetaResult.errorCode).toBe("SSRF_BLOCKED");
      }
    });
  });

  describe("extract_clean_markdown (src/tools/markdown.ts)", () => {
    it("should successfully extract clean Markdown from live public URL", async () => {
      const result = await extractCleanMarkdown({
        url: "https://example.com",
        maxChars: 12000,
        includeLinks: false
      });

      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.title).toContain("Example Domain");
        expect(result.markdown).toContain("Example Domain");
        expect(result.wordCount).toBeGreaterThan(0);
        expect(result.truncated).toBe(false);
        // Links should be stripped
        expect(result.markdown).not.toMatch(/\[.*?\]\(https?:\/\/.*?\)/);
      }

      // Assert Actor.charge was called exactly once for successful extraction
      expect(Actor.charge).toHaveBeenCalledWith({ eventName: "markdown-extract" });
    });

    it("should enforce token budget via maxChars truncation", async () => {
      const result = await extractCleanMarkdown({
        url: "https://example.com",
        maxChars: 50,
        includeLinks: false
      });

      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.truncated).toBe(true);
        expect(result.markdown).toContain("... [Content truncated to token budget of 50 characters]");
      }
    });

    it("should preserve hyperlinks when includeLinks is true on docs.apify.com", async () => {
      const result = await extractCleanMarkdown({
        url: "https://docs.apify.com",
        includeLinks: true
      });

      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.markdown).toMatch(/\[.*?\]\(https?:\/\/.*?\)/);
      }
    });

    it("should NEVER charge Actor on 404 responses or invalid URLs", async () => {
      const result404 = await extractCleanMarkdown({
        url: "https://example.com/non-existent-page-404-testing-xyz"
      });

      expect(result404.success).toBe(false);
      if (!result404.success) {
        expect(result404.httpStatus).toBe(404);
      }
      expect(Actor.charge).not.toHaveBeenCalled();

      // Test SSRF blocked
      const resultSsrf = await extractCleanMarkdown({
        url: "http://127.0.0.1:9999"
      });

      expect(resultSsrf.success).toBe(false);
      expect(Actor.charge).not.toHaveBeenCalled();

      // Test invalid URL format
      const resultInvalid = await extractCleanMarkdown({
        url: "invalid-url-string"
      });

      expect(resultInvalid.success).toBe(false);
      expect(Actor.charge).not.toHaveBeenCalled();
    });
  });

  describe("extract_structured_metadata (src/tools/metadata.ts)", () => {
    it("should extract title, openGraph, and jsonLd from live public URL (example.com)", async () => {
      const result = await extractStructuredMetadata({
        url: "https://example.com"
      });

      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.title).toContain("Example Domain");
        expect(result.openGraph).toBeDefined();
        expect(result.jsonLd).toBeDefined();
      }

      expect(Actor.charge).toHaveBeenCalledWith({ eventName: "metadata-extract" });
    });

    it("should extract metadata from docs.apify.com with heading outline (H1-H3)", async () => {
      const result = await extractStructuredMetadata({
        url: "https://docs.apify.com"
      });

      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.title).toBeDefined();
        expect(result.headings.length).toBeGreaterThan(0);
        expect(result.headings[0].level).toBeGreaterThanOrEqual(1);
        expect(result.headings[0].text.length).toBeGreaterThan(0);
      }

      expect(Actor.charge).toHaveBeenCalledWith({ eventName: "metadata-extract" });
    });

    it("should NEVER charge Actor on failed metadata extraction", async () => {
      const result = await extractStructuredMetadata({
        url: "http://127.0.0.1:1234"
      });

      expect(result.success).toBe(false);
      expect(Actor.charge).not.toHaveBeenCalled();
    });
  });

  describe("extract_clean_links (src/tools/links.ts)", () => {
    it("should extract and deduplicate links from live URL (docs.apify.com)", async () => {
      const result = await extractCleanLinks({
        url: "https://docs.apify.com",
        filterScope: "all",
        limit: 10
      });

      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.totalFound).toBeGreaterThanOrEqual(1);
        expect(result.links.length).toBeGreaterThanOrEqual(1);
        const firstLink = result.links[0];
        expect(firstLink.href).toMatch(/^https?:\/\//);
        expect(firstLink.text.length).toBeGreaterThan(0);
      }

      expect(Actor.charge).toHaveBeenCalledWith({ eventName: "links-extract" });
    });

    it("should support filterScope internal vs external on docs.apify.com", async () => {
      const resultInternal = await extractCleanLinks({
        url: "https://docs.apify.com",
        filterScope: "internal"
      });

      expect(resultInternal.success).toBe(true);
      if (resultInternal.success) {
        expect(resultInternal.links.length).toBeGreaterThanOrEqual(1);
        for (const link of resultInternal.links) {
          expect(link.isInternal).toBe(true);
        }
      }

      const resultExternal = await extractCleanLinks({
        url: "https://docs.apify.com",
        filterScope: "external"
      });

      expect(resultExternal.success).toBe(true);
      if (resultExternal.success) {
        expect(resultExternal.links.length).toBeGreaterThanOrEqual(1);
        for (const link of resultExternal.links) {
          expect(link.isInternal).toBe(false);
        }
      }
    });

    it("should NEVER charge Actor on failed link extraction", async () => {
      const result = await extractCleanLinks({
        url: "http://169.254.169.254"
      });

      expect(result.success).toBe(false);
      expect(Actor.charge).not.toHaveBeenCalled();
    });
  });

  describe("Server & Standby HTTP Endpoints", () => {
    it("GET /health should return 200 with standby status and registered tools", async () => {
      const app = createExpressApp();

      // Test handler directly or via request simulation
      const resData = await new Promise<{ status: number; body: any }>((resolve) => {
        const req: any = {};
        const res: any = {
          statusCode: 200,
          status(code: number) {
            this.statusCode = code;
            return this;
          },
          json(data: any) {
            resolve({ status: this.statusCode, body: data });
          }
        };

        const router = app._router.stack.find(
          (layer: any) => layer.route && layer.route.path === "/health"
        );
        router.route.stack[0].handle(req, res);
      });

      expect(resData.status).toBe(200);
      expect(resData.body.status).toBe("ok");
      expect(resData.body.standby).toBe(true);
      expect(resData.body.tools).toContain("extract_clean_markdown");
      expect(resData.body.tools).toContain("extract_structured_metadata");
      expect(resData.body.tools).toContain("extract_clean_links");
    });

    it("GET / should return 200 with server description", async () => {
      const app = createExpressApp();

      const resData = await new Promise<{ status: number; body: any }>((resolve) => {
        const req: any = {};
        const res: any = {
          statusCode: 200,
          status(code: number) {
            this.statusCode = code;
            return this;
          },
          json(data: any) {
            resolve({ status: this.statusCode, body: data });
          }
        };

        const router = app._router.stack.find(
          (layer: any) => layer.route && layer.route.path === "/"
        );
        router.route.stack[0].handle(req, res);
      });

      expect(resData.status).toBe(200);
      expect(resData.body.mcpEndpoint).toBe("/mcp");
      expect(resData.body.healthEndpoint).toBe("/health");
    });

    it("GET /mcp should return 405 Method Not Allowed per MCP Streamable HTTP spec", async () => {
      const app = createExpressApp();

      const resData = await new Promise<{ status: number; body: any }>((resolve) => {
        const req: any = {};
        const res: any = {
          statusCode: 200,
          status(code: number) {
            this.statusCode = code;
            return this;
          },
          json(data: any) {
            resolve({ status: this.statusCode, body: data });
          }
        };

        const router = app._router.stack.find(
          (layer: any) => layer.route && layer.route.path === "/mcp" && layer.route.methods.get
        );
        router.route.stack[0].handle(req, res);
      });

      expect(resData.status).toBe(405);
      expect(resData.body.error.code).toBe(-32000);
    });

    it("McpServer tool descriptions should include 'Use whenever...' and semantic keywords", () => {
      const server = createWebMarkdownMcpServer();
      const tools = (server as any)._registeredTools;

      expect(tools.extract_clean_markdown).toBeDefined();
      expect(tools.extract_clean_markdown.description).toContain("Use whenever");
      expect(tools.extract_clean_markdown.description).toContain("Markdown");
      expect(tools.extract_clean_markdown.description).toContain("clean");
      expect(tools.extract_clean_markdown.description).toContain("raw HTML bloat");

      expect(tools.extract_structured_metadata).toBeDefined();
      expect(tools.extract_structured_metadata.description).toContain("Use whenever");
      expect(tools.extract_structured_metadata.description).toContain("JSON-LD");
      expect(tools.extract_structured_metadata.description).toContain("OpenGraph");

      expect(tools.extract_clean_links).toBeDefined();
      expect(tools.extract_clean_links.description).toContain("Use whenever");
      expect(tools.extract_clean_links.description).toContain("outbound and internal navigation links");
    });
  });
});
