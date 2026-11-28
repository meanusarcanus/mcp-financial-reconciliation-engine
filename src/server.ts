import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { auditDomainEmailSecurity } from "./tools/emailSecurity.js";
import { inspectSslCertificate } from "./tools/sslInspection.js";
import { verifyWebhookEndpoint } from "./tools/webhookProbe.js";

/**
 * Creates and configures an MCP server instance with deterministic verification tools.
 * Every tool description contains exact protocol keywords and explicit conditional routing triggers ("Use whenever...").
 */
export function createVerificationMcpServer(): McpServer {
  const server = new McpServer(
    {
      name: "mcp-technical-verification",
      version: "1.0.0"
    },
    {
      capabilities: {
        tools: {}
      }
    }
  );

  // Tool 1: audit_domain_email_security
  server.tool(
    "audit_domain_email_security",
    "Deterministically audits live DNS records (SPF, DMARC, DKIM, MX) for email spoofing vulnerabilities and deliverability readiness. Use whenever verifying custom domain setup, outbound email health, or vendor DNS security compliance. Returns a 0-100 risk score, pass/fail flags, and exact missing DNS records.",
    {
      domain: z
        .string()
        .describe("Target domain to inspect (e.g. 'google.com', 'stripe.com')."),
      dkimSelectors: z
        .array(z.string())
        .optional()
        .describe("Optional list of DKIM selector prefixes to audit (e.g. ['google', 'default', 'k1'])."),
      verbose: z
        .boolean()
        .optional()
        .default(false)
        .describe("Include full raw DNS strings and complete MX records in output.")
    },
    async (args) => {
      try {
        const result = await auditDomainEmailSecurity({
          domain: args.domain,
          dkimSelectors: args.dkimSelectors,
          verbose: args.verbose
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
                  valid: false,
                  errorCode: "AUDIT_EXECUTION_ERROR",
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

  // Tool 2: inspect_ssl_certificate
  server.tool(
    "inspect_ssl_certificate",
    "Opens a live TLS handshake to inspect a server's SSL/TLS certificate chain, exact days until expiration, Subject Alternative Names (SANs), cipher suite, and TLS protocol version. Use whenever verifying HTTPS deployment health, SSL renewal status, or endpoint encryption compliance.",
    {
      hostname: z
        .string()
        .describe("Target hostname or domain (e.g. 'cloudflare.com', 'api.github.com')."),
      port: z
        .number()
        .optional()
        .default(443)
        .describe("Port number to connect to (default: 443)."),
      verbose: z
        .boolean()
        .optional()
        .default(false)
        .describe("Include full raw certificate chain details and issuer objects.")
    },
    async (args) => {
      try {
        const result = await inspectSslCertificate({
          hostname: args.hostname,
          port: args.port,
          verbose: args.verbose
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
                  valid: false,
                  errorCode: "INSPECTION_EXECUTION_ERROR",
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

  // Tool 3: verify_webhook_endpoint
  server.tool(
    "verify_webhook_endpoint",
    "Probes a public URL from an external vantage point using a safe, non-mutating HEAD/OPTIONS request to verify HTTP status, TTFB latency in milliseconds, TLS validity, and security headers. Use whenever testing webhook reachability, API uptime, or post-deployment endpoint health.",
    {
      url: z
        .string()
        .url()
        .describe("Public target webhook or API URL to probe (e.g. 'https://httpbin.org/get')."),
      expectedStatus: z
        .number()
        .optional()
        .default(200)
        .describe("Expected HTTP status code (default: 200)."),
      verbose: z
        .boolean()
        .optional()
        .default(false)
        .describe("Include all response headers and partial body snippet.")
    },
    async (args) => {
      try {
        const result = await verifyWebhookEndpoint({
          url: args.url,
          expectedStatus: args.expectedStatus,
          verbose: args.verbose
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
                  valid: false,
                  errorCode: "PROBE_EXECUTION_ERROR",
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
