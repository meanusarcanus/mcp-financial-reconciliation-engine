import {
  auditDomainEmailSecurity,
  type AuditDomainEmailSecurityInput,
  type EmailSecurityResult
} from "./tools/emailSecurity.js";
import {
  inspectSslCertificate,
  type InspectSslCertificateInput,
  type SslInspectionResult
} from "./tools/sslInspection.js";
import {
  verifyWebhookEndpoint,
  type VerifyWebhookEndpointInput,
  type WebhookProbeResult
} from "./tools/webhookProbe.js";
import {
  checkDnsblSpamBlacklists,
  type DnsblCheckInput,
  type DnsblCheckResult
} from "./tools/dnsblCheck.js";
import {
  auditAiCrawlerFirewall,
  type AiFirewallAuditInput,
  type AiFirewallAuditResult
} from "./tools/aiFirewallAudit.js";
import {
  detectSubdomainTakeover,
  type SubdomainTakeoverInput,
  type DetectSubdomainTakeoverResult
} from "./tools/subdomainTakeover.js";
import {
  auditCompleteInfrastructureHealth,
  type CompositeHealthInput,
  type CompositeHealthResult
} from "./tools/compositeHealth.js";
import { X402AgentClient } from "./security/x402.js";
import type { Hex } from "viem";

export interface TechnicalVerificationClientOptions {
  /** Execution mode: 'remote' (calls live Apify Standby MCP container) or 'local' (direct execution) */
  mode?: "remote" | "local";
  /** Remote MCP Server Endpoint URL (defaults to Apify Standby Server) */
  endpoint?: string;
  /** Apify API Token for Bearer authentication */
  apifyToken?: string;
  /** Base wallet private key for autonomous x402 USDC micropayments (optional) */
  privateKey?: Hex;
}

/**
 * Universal TypeScript / JavaScript Client SDK for Deterministic Technical Verification.
 * Supports both direct local execution and remote Apify Standby / x402 execution.
 */
export class TechnicalVerificationClient {
  private mode: "remote" | "local";
  private endpoint: string;
  private apifyToken?: string;
  private x402Client?: X402AgentClient;

  constructor(options?: TechnicalVerificationClientOptions) {
    this.mode =
      options?.mode ||
      (options?.endpoint || options?.apifyToken || options?.privateKey ? "remote" : "local");
    this.endpoint =
      options?.endpoint || "https://meanusarcanus--mcp-technical-verification.apify.actor/mcp";
    this.apifyToken = options?.apifyToken;
    if (options?.privateKey) {
      this.x402Client = new X402AgentClient({ privateKey: options.privateKey });
    }
  }

  private async callRemoteTool<T>(toolName: string, args: Record<string, any>): Promise<T> {
    const payload = {
      jsonrpc: "2.0",
      id: `client-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      method: "tools/call",
      params: {
        name: toolName,
        arguments: args
      }
    };

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream"
    };
    if (this.apifyToken) {
      headers["Authorization"] = `Bearer ${this.apifyToken}`;
    }

    let response: Response;
    if (this.x402Client && !this.apifyToken) {
      response = await this.x402Client.fetch(this.endpoint, {
        method: "POST",
        headers,
        body: JSON.stringify(payload)
      });
    } else {
      response = await fetch(this.endpoint, {
        method: "POST",
        headers,
        body: JSON.stringify(payload)
      });
    }

    const text = await response.text();
    let parsed: any;
    for (const line of text.split("\n")) {
      if (line.startsWith("data: ")) {
        try {
          parsed = JSON.parse(line.slice(6));
          break;
        } catch {}
      }
    }
    if (!parsed) {
      try {
        parsed = JSON.parse(text);
      } catch {
        throw new Error(`Failed to parse MCP response: ${text.slice(0, 200)}`);
      }
    }

    if (parsed.error) {
      throw new Error(`MCP Error ${parsed.error.code}: ${parsed.error.message}`);
    }

    const contentText = parsed.result?.content?.[0]?.text;
    if (contentText) {
      try {
        return JSON.parse(contentText);
      } catch {
        return contentText as unknown as T;
      }
    }
    return parsed.result as T;
  }

  /**
   * Deterministically audits live DNS records (SPF, DMARC, DKIM, MX) for email spoofing vulnerabilities and deliverability readiness.
   */
  async auditDomainEmailSecurity(input: AuditDomainEmailSecurityInput): Promise<EmailSecurityResult> {
    if (this.mode === "local") return auditDomainEmailSecurity(input);
    return this.callRemoteTool<EmailSecurityResult>("audit_domain_email_security", input);
  }

  /**
   * Opens a live TLS handshake to inspect SSL certificate validity, days until expiration, and cipher suites.
   */
  async inspectSslCertificate(input: InspectSslCertificateInput): Promise<SslInspectionResult> {
    if (this.mode === "local") return inspectSslCertificate(input);
    return this.callRemoteTool<SslInspectionResult>("inspect_ssl_certificate", input);
  }

  /**
   * Probes public HTTP endpoints from an external vantage point for TTFB latency, status codes, and security headers.
   */
  async verifyWebhookEndpoint(input: VerifyWebhookEndpointInput): Promise<WebhookProbeResult> {
    if (this.mode === "local") return verifyWebhookEndpoint(input);
    return this.callRemoteTool<WebhookProbeResult>("verify_webhook_endpoint", input);
  }

  /**
   * Queries target IP or domain across 10+ real-time DNSBL spam blacklists to evaluate sender reputation.
   */
  async checkDnsblSpamBlacklists(input: DnsblCheckInput): Promise<DnsblCheckResult> {
    if (this.mode === "local") return checkDnsblSpamBlacklists(input);
    return this.callRemoteTool<DnsblCheckResult>("check_dnsbl_spam_blacklists", input);
  }

  /**
   * Audits a website's robots.txt and HTTP headers for AI scraping permissions (GPTBot, ClaudeBot, PerplexityBot).
   */
  async auditAiCrawlerFirewall(input: AiFirewallAuditInput): Promise<AiFirewallAuditResult> {
    if (this.mode === "local") return auditAiCrawlerFirewall(input);
    return this.callRemoteTool<AiFirewallAuditResult>("audit_ai_crawler_firewall", input);
  }

  /**
   * Inspects DNS CNAME records for dangling cloud provider endpoints susceptible to subdomain takeover.
   */
  async detectSubdomainTakeover(input: SubdomainTakeoverInput): Promise<DetectSubdomainTakeoverResult> {
    if (this.mode === "local") return detectSubdomainTakeover(input);
    return this.callRemoteTool<DetectSubdomainTakeoverResult>("detect_subdomain_takeover", input);
  }

  /**
   * Composite multi-vector technical health audit bundling DNS, SSL, and HTTP reachability into a 0-100 score.
   */
  async auditCompleteInfrastructureHealth(input: CompositeHealthInput): Promise<CompositeHealthResult> {
    if (this.mode === "local") return auditCompleteInfrastructureHealth(input);
    return this.callRemoteTool<CompositeHealthResult>("audit_complete_infrastructure_health", input);
  }
}
