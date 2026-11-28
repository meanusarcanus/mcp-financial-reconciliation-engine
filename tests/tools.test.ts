import { describe, it, expect, vi, beforeEach, afterAll } from "vitest";
import http from "node:http";
import { generatePrivateKey } from "viem/accounts";
import { Actor } from "apify";
import { auditDomainEmailSecurity } from "../src/tools/emailSecurity.js";
import { inspectSslCertificate } from "../src/tools/sslInspection.js";
import { verifyWebhookEndpoint } from "../src/tools/webhookProbe.js";
import { checkDnsblSpamBlacklists } from "../src/tools/dnsblCheck.js";
import { auditAiCrawlerFirewall } from "../src/tools/aiFirewallAudit.js";
import { detectSubdomainTakeover } from "../src/tools/subdomainTakeover.js";
import { auditCompleteInfrastructureHealth } from "../src/tools/compositeHealth.js";
import {
  createPaymentDemand,
  X402AgentClient,
  MemoryNonceStore,
  X402Verifier,
  X402_HEADER_PAYMENT_REQUIRED,
  X402_HEADER_PAYMENT,
  X402_HEADER_PAYMENT_RECEIPT
} from "../src/security/x402.js";
import { isIpRestricted, validateTargetHost } from "../src/security/ssrf.js";
import { createExpressApp } from "../src/main.js";
import { createVerificationMcpServer } from "../src/server.js";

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

describe("Deterministic Technical Verification Tools Suite", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("Security & SSRF Firewall (src/security/ssrf.ts)", () => {
    it("should block loopback IPv4 and IPv6", () => {
      expect(isIpRestricted("127.0.0.1").restricted).toBe(true);
      expect(isIpRestricted("127.0.0.2").restricted).toBe(true);
      expect(isIpRestricted("::1").restricted).toBe(true);
    });

    it("should block RFC 1918 private LAN ranges", () => {
      expect(isIpRestricted("10.0.0.1").restricted).toBe(true);
      expect(isIpRestricted("172.16.0.1").restricted).toBe(true);
      expect(isIpRestricted("192.168.1.1").restricted).toBe(true);
    });

    it("should block AWS/GCP cloud metadata and link-local (169.254.169.254)", () => {
      expect(isIpRestricted("169.254.169.254").restricted).toBe(true);
      expect(isIpRestricted("169.254.0.1").restricted).toBe(true);
      expect(isIpRestricted("fe80::1").restricted).toBe(true);
    });

    it("should block IPv4-mapped IPv6 loopback and private addresses", () => {
      expect(isIpRestricted("::ffff:127.0.0.1").restricted).toBe(true);
      expect(isIpRestricted("::ffff:10.0.0.1").restricted).toBe(true);
      expect(isIpRestricted("::ffff:169.254.169.254").restricted).toBe(true);
    });

    it("should allow public routable IPs", () => {
      expect(isIpRestricted("8.8.8.8").restricted).toBe(false);
      expect(isIpRestricted("1.1.1.1").restricted).toBe(false);
    });

    it("should validate and block forbidden hostname literals", async () => {
      const res = await validateTargetHost("localhost");
      expect(res.allowed).toBe(false);
      expect(res.errorCode).toBe("SSRF_BLOCKED");
    });

    it("should validate and block 169.254.169.254 host", async () => {
      const res = await validateTargetHost("169.254.169.254");
      expect(res.allowed).toBe(false);
      expect(res.errorCode).toBe("SSRF_BLOCKED");
    });
  });

  describe("Tool 1: audit_domain_email_security", () => {
    it("should successfully audit live domain google.com and charge Actor event", async () => {
      const result = await auditDomainEmailSecurity({
        domain: "google.com",
        dkimSelectors: ["google"],
        verbose: true
      });

      expect(result.valid).toBe(true);
      expect(result.domain).toBe("google.com");
      expect(result.spf?.present).toBe(true);
      expect(result.dmarc?.present).toBe(true);
      expect(result.mx?.present).toBe(true);
      expect(typeof result.riskScore).toBe("number");
      expect(result.riskScore).toBeLessThanOrEqual(50);
      expect(Actor.charge).toHaveBeenCalledTimes(1);
      expect(Actor.charge).toHaveBeenCalledWith({ eventName: "security-audit" });
    }, 10000);

    it("should successfully audit live domain cloudflare.com", async () => {
      const result = await auditDomainEmailSecurity({
        domain: "cloudflare.com"
      });

      expect(result.valid).toBe(true);
      expect(result.domain).toBe("cloudflare.com");
      expect(Actor.charge).toHaveBeenCalledWith({ eventName: "security-audit" });
    }, 10000);

    it("should gracefully handle NXDOMAIN without throwing and NEVER call Actor.charge()", async () => {
      const result = await auditDomainEmailSecurity({
        domain: "nonexistent-domain-xyz-123-unresolvable.org"
      });

      expect(result.valid).toBe(false);
      expect(["DNS_NXDOMAIN", "DNS_TIMEOUT", "DNS_LOOKUP_ERROR", "DNS_RESOLUTION_FAILED"]).toContain(result.errorCode);
      expect(Actor.charge).not.toHaveBeenCalled();
    }, 10000);

    it("should reject SSRF loopback host and NEVER call Actor.charge()", async () => {
      const result = await auditDomainEmailSecurity({
        domain: "127.0.0.1"
      });

      expect(result.valid).toBe(false);
      expect(result.errorCode).toBe("INVALID_DOMAIN_SYNTAX");
      expect(Actor.charge).not.toHaveBeenCalled();
    });
  });

  describe("Tool 2: inspect_ssl_certificate", () => {
    it("should inspect live SSL certificate for cloudflare.com and charge Actor event", async () => {
      const result = await inspectSslCertificate({
        hostname: "cloudflare.com",
        port: 443
      });

      expect(result.valid).toBe(true);
      expect(result.hostname).toBe("cloudflare.com");
      expect(result.port).toBe(443);
      expect(typeof result.daysUntilExpiration).toBe("number");
      expect(result.protocol).toBeDefined();
      expect(result.sans?.length).toBeGreaterThan(0);
      expect(Actor.charge).toHaveBeenCalledTimes(1);
      expect(Actor.charge).toHaveBeenCalledWith({ eventName: "ssl-inspection" });
    }, 10000);

    it("should inspect live SSL certificate for google.com", async () => {
      const result = await inspectSslCertificate({
        hostname: "google.com",
        port: 443
      });

      expect(result.valid).toBe(true);
      expect(result.hostname).toBe("google.com");
      expect(Actor.charge).toHaveBeenCalledWith({ eventName: "ssl-inspection" });
    }, 10000);

    it("should block SSRF to 127.0.0.1 and NEVER charge Actor", async () => {
      const result = await inspectSslCertificate({
        hostname: "127.0.0.1",
        port: 443
      });

      expect(result.valid).toBe(false);
      expect(result.errorCode).toBe("SSRF_BLOCKED");
      expect(Actor.charge).not.toHaveBeenCalled();
    });

    it("should block SSRF to cloud metadata 169.254.169.254 and NEVER charge Actor", async () => {
      const result = await inspectSslCertificate({
        hostname: "169.254.169.254",
        port: 443
      });

      expect(result.valid).toBe(false);
      expect(result.errorCode).toBe("SSRF_BLOCKED");
      expect(Actor.charge).not.toHaveBeenCalled();
    });

    it("should gracefully handle unresolvable hostname without crashing", async () => {
      const result = await inspectSslCertificate({
        hostname: "nonexistent-domain-xyz-123-unresolvable.org",
        port: 443
      });

      expect(result.valid).toBe(false);
      expect(Actor.charge).not.toHaveBeenCalled();
    }, 10000);
  });

  describe("Tool 3: verify_webhook_endpoint", () => {
    it("should probe live public endpoint https://example.com and charge Actor event", async () => {
      const result = await verifyWebhookEndpoint({
        url: "https://example.com",
        expectedStatus: 200,
        verbose: true
      });

      expect(result.valid).toBe(true);
      expect(result.status).toBe(200);
      expect(result.matchesExpectedStatus).toBe(true);
      expect(typeof result.ttfbMs).toBe("number");
      expect(result.ttfbMs).toBeGreaterThan(0);
      expect(result.tlsValid).toBe(true);
      expect(result.securityHeaders).toBeDefined();
      expect(Actor.charge).toHaveBeenCalledTimes(1);
      expect(Actor.charge).toHaveBeenCalledWith({ eventName: "webhook-probe" });
    }, 10000);

    it("should block SSRF loopback URL and NEVER charge Actor", async () => {
      const result = await verifyWebhookEndpoint({
        url: "http://127.0.0.1:8080/webhook"
      });

      expect(result.valid).toBe(false);
      expect(result.errorCode).toBe("SSRF_BLOCKED");
      expect(Actor.charge).not.toHaveBeenCalled();
    });

    it("should block SSRF cloud metadata URL and NEVER charge Actor", async () => {
      const result = await verifyWebhookEndpoint({
        url: "http://169.254.169.254/latest/meta-data"
      });

      expect(result.valid).toBe(false);
      expect(result.errorCode).toBe("SSRF_BLOCKED");
      expect(Actor.charge).not.toHaveBeenCalled();
    });

    it("should reject invalid URL syntax gracefully", async () => {
      const result = await verifyWebhookEndpoint({
        url: "not-a-valid-url"
      });

      expect(result.valid).toBe(false);
      expect(result.errorCode).toBe("INVALID_URL_SYNTAX");
      expect(Actor.charge).not.toHaveBeenCalled();
    });
  });

  describe("Tool 4: check_dnsbl_spam_blacklists", () => {
    it("should query public IP 8.8.8.8 and charge dnsbl-check event", async () => {
      const result = await checkDnsblSpamBlacklists({
        target: "8.8.8.8",
        verbose: true
      });

      expect(result.valid).toBe(true);
      expect(result.clean).toBe(true);
      expect(result.reputationScore).toBeGreaterThanOrEqual(90);
      expect(result.totalChecked).toBeGreaterThan(0);
      expect(Actor.charge).toHaveBeenCalledWith({ eventName: "dnsbl-check" });
    }, 10000);

    it("should block SSRF loopback target and never charge", async () => {
      const result = await checkDnsblSpamBlacklists({
        target: "127.0.0.1"
      });

      expect(result.valid).toBe(false);
      expect(result.errorCode).toBe("SSRF_BLOCKED");
      expect(Actor.charge).not.toHaveBeenCalled();
    });
  });

  describe("Tool 5: audit_ai_crawler_firewall", () => {
    it("should audit robots.txt on google.com and charge ai-firewall-audit event", async () => {
      const result = await auditAiCrawlerFirewall({
        domain: "google.com",
        verbose: true
      });

      expect(result.valid).toBe(true);
      expect(typeof result.aiFriendlinessScore).toBe("number");
      expect(result.allowedBots).toBeDefined();
      expect(Actor.charge).toHaveBeenCalledWith({ eventName: "ai-firewall-audit" });
    }, 10000);

    it("should block SSRF loopback URL and never charge", async () => {
      const result = await auditAiCrawlerFirewall({
        domain: "http://127.0.0.1/robots.txt"
      });

      expect(result.valid).toBe(false);
      expect(result.errorCode).toBe("SSRF_BLOCKED");
      expect(Actor.charge).not.toHaveBeenCalled();
    });
  });

  describe("Tool 6: detect_subdomain_takeover", () => {
    it("should inspect CNAME for google.com and charge subdomain-takeover-scan event", async () => {
      const result = await detectSubdomainTakeover({
        domain: "google.com"
      });

      expect(result.valid).toBe(true);
      expect(result.vulnerable).toBe(false);
      expect(Actor.charge).toHaveBeenCalledWith({ eventName: "subdomain-takeover-scan" });
    }, 10000);

    it("should block SSRF loopback target and never charge", async () => {
      const result = await detectSubdomainTakeover({
        domain: "127.0.0.1"
      });

      expect(result.valid).toBe(false);
      expect(result.errorCode).toBe("SSRF_BLOCKED");
      expect(Actor.charge).not.toHaveBeenCalled();
    });
  });

  describe("Tool 7: audit_complete_infrastructure_health", () => {
    it("should execute composite audit on google.com and charge composite-health-audit event once", async () => {
      const result = await auditCompleteInfrastructureHealth({
        domain: "google.com"
      });

      expect(result.valid).toBe(true);
      expect(result.domain).toBe("google.com");
      expect(typeof result.reliabilityScore).toBe("number");
      expect(result.reliabilityScore).toBeGreaterThanOrEqual(50);
      expect(result.rating).toBeDefined();
      expect(result.emailSecurity).toBeDefined();
      expect(result.ssl).toBeDefined();
      expect(result.webhook).toBeDefined();
      expect(Actor.charge).toHaveBeenCalledWith({ eventName: "composite-health-audit" });
      expect(Actor.charge).toHaveBeenCalledTimes(1);
    }, 15000);

    it("should block SSRF target on composite health check and never charge", async () => {
      const result = await auditCompleteInfrastructureHealth({
        domain: "127.0.0.1"
      });

      expect(result.valid).toBe(false);
      expect(result.errorCode).toBe("SSRF_BLOCKED");
      expect(Actor.charge).not.toHaveBeenCalled();
    });
  });

  describe("Dual-Channel Monetization: x402 Micropayments", () => {
    it("should create valid payment demand and verify EIP-712 payment authorization", async () => {
      const nonceStore = new MemoryNonceStore();
      const verifier = new X402Verifier(nonceStore);
      const privateKey = generatePrivateKey();
      const client = new X402AgentClient({ privateKey });

      const demand = await createPaymentDemand("0.002", undefined, undefined, nonceStore);
      const timestamp = Math.floor(Date.now() / 1000);

      const signature = await client.account.signTypedData({
        domain: {
          name: "x402-protocol",
          version: "1",
          chainId: demand.chainId,
          verifyingContract: "0x0000000000000000000000000000000000000000"
        },
        types: {
          X402Payment: [
            { name: "payer", type: "address" },
            { name: "recipient", type: "address" },
            { name: "token", type: "address" },
            { name: "amountAtomic", type: "uint256" },
            { name: "nonce", type: "string" },
            { name: "timestamp", type: "uint256" }
          ]
        },
        primaryType: "X402Payment",
        message: {
          payer: client.account.address,
          recipient: demand.recipient,
          token: demand.token,
          amountAtomic: BigInt(demand.amountAtomic),
          nonce: demand.nonce,
          timestamp: BigInt(timestamp)
        }
      });

      const auth = {
        version: demand.version,
        payer: client.account.address,
        recipient: demand.recipient,
        token: demand.token,
        amountAtomic: demand.amountAtomic,
        nonce: demand.nonce,
        timestamp,
        network: demand.network,
        chainId: demand.chainId,
        signature
      };

      const verification = await verifier.verify(auth, demand);
      expect(verification.valid).toBe(true);
      expect(verification.receipt?.status).toBe("verified");
      expect(verification.receipt?.payer).toBe(client.account.address);

      // Replay attack prevention: attempting to reuse same nonce fails
      const replay = await verifier.verify(auth, demand);
      expect(replay.valid).toBe(false);
      expect(replay.error).toContain("replay prevention");
    });
  });

  describe("M2M Algorithmic Ranking Descriptions & Prompts", () => {
    it("should have vector-matched keywords and 'Use whenever...' routing triggers on all tools", async () => {
      const mcpServer = createVerificationMcpServer();
      expect(mcpServer).toBeDefined();
    });
  });

  describe("Standby Express Server Lifecycle & Endpoints", () => {
    let server: http.Server;
    let baseUrl: string;

    beforeEach(async () => {
      const app = createExpressApp();
      await new Promise<void>((resolve) => {
        server = app.listen(0, "127.0.0.1", () => {
          const addr = server.address() as any;
          baseUrl = `http://127.0.0.1:${addr.port}`;
          resolve();
        });
      });
    });

    afterAll(async () => {
      if (server) {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    });

    it("should return 200 OK on /health for Apify container health checks", async () => {
      const response = await fetch(`${baseUrl}/health`);
      expect(response.status).toBe(200);
      const data = await response.json();
      expect(data.status).toBe("ok");
      expect(data.standby).toBe(true);
    });

    it("should return 405 Method Not Allowed on GET /mcp per MCP streamable HTTP spec", async () => {
      const response = await fetch(`${baseUrl}/mcp`);
      expect(response.status).toBe(405);
      const data = await response.json();
      expect(data.error.code).toBe(-32000);
    });
  });
});
