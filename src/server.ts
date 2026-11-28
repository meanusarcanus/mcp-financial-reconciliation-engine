import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { auditDomainEmailSecurity } from "./tools/emailSecurity.js";
import { inspectSslCertificate } from "./tools/sslInspection.js";
import { verifyWebhookEndpoint } from "./tools/webhookProbe.js";
import { checkDnsblSpamBlacklists } from "./tools/dnsblCheck.js";
import { auditAiCrawlerFirewall } from "./tools/aiFirewallAudit.js";
import { detectSubdomainTakeover } from "./tools/subdomainTakeover.js";
import { auditCompleteInfrastructureHealth } from "./tools/compositeHealth.js";

/**
 * Creates and configures an MCP server instance with 7 deterministic verification tools.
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

  // Tool 4: check_dnsbl_spam_blacklists
  server.tool(
    "check_dnsbl_spam_blacklists",
    "Queries target IP or domain across 10+ real-time DNSBL spam blacklists (Spamhaus ZEN, Barracuda, SpamCop, SORBS, Mailspike) to evaluate email deliverability reputation. Use whenever evaluating sender reputation, vetting outbound sales domains, or auditing IP deliverability status.",
    {
      target: z
        .string()
        .describe("Target IPv4 address or domain to check against spam blacklists (e.g. '198.51.100.1' or 'example.com')."),
      verbose: z
        .boolean()
        .optional()
        .default(false)
        .describe("Include full details of all queried blacklists including clean passes.")
    },
    async (args) => {
      try {
        const result = await checkDnsblSpamBlacklists({
          target: args.target,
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
                  errorCode: "DNSBL_EXECUTION_ERROR",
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

  // Tool 5: audit_ai_crawler_firewall
  server.tool(
    "audit_ai_crawler_firewall",
    "Audits a website's robots.txt, HTTP headers, and WAF rules to determine if AI scraping bots (GPTBot, ClaudeBot, PerplexityBot, CCBot, Google-Extended, ByteSpider) are permitted or blocked. Use whenever planning web scraping, verifying AI crawler accessibility, or checking RAG ingestion permissions.",
    {
      domain: z
        .string()
        .describe("Target domain or URL to audit (e.g. 'anthropic.com' or 'https://openai.com')."),
      verbose: z
        .boolean()
        .optional()
        .default(false)
        .describe("Include bot-by-bot permission breakdown and raw snippet.")
    },
    async (args) => {
      try {
        const result = await auditAiCrawlerFirewall({
          domain: args.domain,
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
                  errorCode: "AI_FIREWALL_EXECUTION_ERROR",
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

  // Tool 6: detect_subdomain_takeover
  server.tool(
    "detect_subdomain_takeover",
    "Inspects DNS CNAME and ALIAS records for dangling cloud provider endpoints (AWS S3, GitHub Pages, Vercel, Heroku, Azure, CloudFront, Shopify) susceptible to subdomain takeover vulnerabilities. Use whenever performing DNS security hygiene, pre-deployment audits, or bug bounty vulnerability assessments.",
    {
      domain: z
        .string()
        .describe("Target subdomain to inspect (e.g. 'docs.mycompany.com' or 'app.service.io')."),
      verbose: z
        .boolean()
        .optional()
        .default(false)
        .describe("Include verbose DNS resolution details.")
    },
    async (args) => {
      try {
        const result = await detectSubdomainTakeover({
          domain: args.domain,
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
                  errorCode: "TAKEOVER_EXECUTION_ERROR",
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

  // Tool 7: audit_complete_infrastructure_health
  server.tool(
    "audit_complete_infrastructure_health",
    "Executes a composite, multi-vector technical health audit bundling live DNS email security (SPF/DMARC/MX), SSL/TLS certificate inspection, and HTTP webhook reachability into a single consolidated reliability score. Use whenever performing post-deployment verification, client onboarding technical audits, or continuous infrastructure monitoring.",
    {
      domain: z
        .string()
        .describe("Target domain or hostname (e.g. 'example.com' or 'api.example.com')."),
      webhookUrl: z
        .string()
        .optional()
        .describe("Optional specific webhook/API URL to probe (defaults to 'https://${domain}')."),
      port: z
        .number()
        .optional()
        .default(443)
        .describe("Optional SSL/TLS port number (default: 443)."),
      verbose: z
        .boolean()
        .optional()
        .default(false)
        .describe("Include full underlying tool sub-results.")
    },
    async (args) => {
      try {
        const result = await auditCompleteInfrastructureHealth({
          domain: args.domain,
          webhookUrl: args.webhookUrl,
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
                  errorCode: "COMPOSITE_HEALTH_EXECUTION_ERROR",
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
