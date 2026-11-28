// Client SDK
export {
  TechnicalVerificationClient,
  type TechnicalVerificationClientOptions
} from "./client.js";

// MCP Server & Express App
export { createVerificationMcpServer } from "./server.js";
export { createExpressApp } from "./main.js";

// 7 Verification Tools & Types
export {
  auditDomainEmailSecurity,
  type AuditDomainEmailSecurityInput,
  type EmailSecurityResult
} from "./tools/emailSecurity.js";

export {
  inspectSslCertificate,
  type InspectSslCertificateInput,
  type SslInspectionResult
} from "./tools/sslInspection.js";

export {
  verifyWebhookEndpoint,
  type VerifyWebhookEndpointInput,
  type WebhookProbeResult
} from "./tools/webhookProbe.js";

export {
  checkDnsblSpamBlacklists,
  type DnsblCheckInput,
  type DnsblCheckResult,
  type DnsblListing
} from "./tools/dnsblCheck.js";

export {
  auditAiCrawlerFirewall,
  type AiFirewallAuditInput,
  type AiFirewallAuditResult
} from "./tools/aiFirewallAudit.js";

export {
  detectSubdomainTakeover,
  type SubdomainTakeoverInput,
  type DetectSubdomainTakeoverResult
} from "./tools/subdomainTakeover.js";

export {
  auditCompleteInfrastructureHealth,
  type CompositeHealthInput,
  type CompositeHealthResult
} from "./tools/compositeHealth.js";

// Security & SSRF Firewall
export {
  validateTargetHost,
  isIpRestricted,
  type SsrValidationResult
} from "./security/ssrf.js";

// x402 Micropayments Engine
export {
  X402AgentClient,
  X402Verifier,
  MemoryNonceStore,
  createPaymentDemand,
  createX402Middleware,
  type PaymentDemand,
  type PaymentAuthorization,
  type PaymentReceipt,
  BASE_USDC_ADDRESS,
  BASE_CHAIN_ID,
  DEFAULT_MERCHANT_WALLET
} from "./security/x402.js";
