import { Actor } from "apify";
import { validateTargetHost } from "../security/ssrf.js";
import {
  auditDomainEmailSecurity,
  type EmailSecurityResult
} from "./emailSecurity.js";
import {
  inspectSslCertificate,
  type SslInspectionResult
} from "./sslInspection.js";
import {
  verifyWebhookEndpoint,
  type WebhookProbeResult
} from "./webhookProbe.js";

export interface CompositeHealthInput {
  domain: string;
  webhookUrl?: string;
  port?: number;
  verbose?: boolean;
}

export interface CompositeHealthResult {
  valid: boolean;
  errorCode?: string;
  reason?: string;
  domain?: string;
  reliabilityScore?: number;
  rating?: "EXCELLENT" | "GOOD" | "DEGRADED" | "CRITICAL";
  emailSecurity?: EmailSecurityResult;
  ssl?: SslInspectionResult;
  webhook?: WebhookProbeResult;
  issues?: string[];
  recommendations?: string[];
  executionTimeMs?: number;
}

function cleanDomain(input: string): string {
  let domain = input.trim().toLowerCase();
  domain = domain.replace(/^[a-z]+:\/\//i, "");
  domain = domain.split("/")[0].split(":")[0];
  return domain.replace(/\.+$/, "");
}

export async function auditCompleteInfrastructureHealth(
  input: CompositeHealthInput
): Promise<CompositeHealthResult> {
  const startTime = Date.now();
  const rawDomain = input?.domain;

  if (!rawDomain || typeof rawDomain !== "string") {
    return {
      valid: false,
      errorCode: "INVALID_DOMAIN",
      reason: "Domain parameter must be a non-empty string."
    };
  }

  const domain = cleanDomain(rawDomain);
  if (!domain || domain.length > 253 || !domain.includes(".")) {
    return {
      valid: false,
      errorCode: "INVALID_DOMAIN_SYNTAX",
      reason: `Domain '${domain}' is syntactically invalid.`
    };
  }

  // SSRF check on base domain
  const ssrfCheck = await validateTargetHost(domain);
  if (!ssrfCheck.allowed) {
    return {
      valid: false,
      errorCode: "SSRF_BLOCKED",
      reason: ssrfCheck.reason || "Domain resolved to a restricted IP address."
    };
  }

  const port = Number(input.port) || 443;
  const webhookUrl = input.webhookUrl?.trim() || `https://${domain}`;

  // Execute sub-checks in parallel with skipCharge = true
  const [emailCheck, sslCheck, webhookCheck] = await Promise.allSettled([
    auditDomainEmailSecurity({ domain, verbose: input.verbose, skipCharge: true }),
    inspectSslCertificate({ hostname: domain, port, verbose: input.verbose, skipCharge: true }),
    verifyWebhookEndpoint({ url: webhookUrl, verbose: input.verbose, skipCharge: true })
  ]);

  const emailResult: EmailSecurityResult =
    emailCheck.status === "fulfilled"
      ? emailCheck.value
      : { valid: false, errorCode: "EMAIL_CHECK_FAILED", reason: String(emailCheck.reason) };

  const sslResult: SslInspectionResult =
    sslCheck.status === "fulfilled"
      ? sslCheck.value
      : { valid: false, errorCode: "SSL_CHECK_FAILED", reason: String(sslCheck.reason) };

  const webhookResult: WebhookProbeResult =
    webhookCheck.status === "fulfilled"
      ? webhookCheck.value
      : { valid: false, errorCode: "WEBHOOK_CHECK_FAILED", reason: String(webhookCheck.reason) };

  // Calculate composite reliability score (0 - 100)
  let penalty = 0;
  const issues: string[] = [];
  const recommendations: string[] = [];

  // 1. Email Security Deductions
  if (!emailResult.valid) {
    penalty += 20;
    issues.push(`Email security check failed: ${emailResult.reason}`);
  } else {
    if (emailResult.spf && !emailResult.spf.present) {
      penalty += 10;
      issues.push("Missing SPF record: outbound emails risk spoofing and spam flagging.");
    }
    if (emailResult.dmarc && !emailResult.dmarc.present) {
      penalty += 15;
      issues.push("Missing DMARC policy: no enforcement against domain impersonation.");
    } else if (emailResult.dmarc?.policy === "none") {
      penalty += 5;
      issues.push("DMARC policy is 'none': monitoring only, no rejection of unauthorized mail.");
    }
    if (emailResult.mx && !emailResult.mx.present) {
      penalty += 10;
      issues.push("No MX records configured: domain cannot receive inbound email.");
    }
    if (emailResult.issues) {
      for (const iss of emailResult.issues) {
        if (!issues.includes(iss)) issues.push(iss);
      }
    }
  }

  // 2. SSL/TLS Deductions
  if (!sslResult.valid) {
    penalty += 25;
    issues.push(`SSL/TLS inspection failed: ${sslResult.reason}`);
  } else {
    if (!sslResult.authorized) {
      penalty += 30;
      issues.push(`Untrusted SSL certificate: ${sslResult.authorizationError || "Validation failed"}`);
    }
    if (sslResult.isExpired) {
      penalty += 35;
      issues.push("SSL certificate is expired.");
    } else if (sslResult.daysUntilExpiration !== undefined && sslResult.daysUntilExpiration < 14) {
      penalty += 10;
      issues.push(`SSL certificate expires soon (${sslResult.daysUntilExpiration} days remaining).`);
    }
  }

  // 3. Webhook / HTTP Deductions
  if (!webhookResult.valid) {
    penalty += 20;
    issues.push(`HTTP reachability check failed: ${webhookResult.reason}`);
  } else {
    if (webhookResult.status && (webhookResult.status >= 400 || webhookResult.status < 200)) {
      penalty += 15;
      issues.push(`HTTP endpoint returned error status ${webhookResult.status} ${webhookResult.statusText || ""}`);
    }
    if (webhookResult.ttfbMs && webhookResult.ttfbMs > 1500) {
      penalty += 10;
      issues.push(`Slow HTTP response latency (${webhookResult.ttfbMs}ms TTFB > 1500ms target).`);
    }
    if (webhookResult.securityHeaders && !webhookResult.securityHeaders.hsts) {
      penalty += 5;
      issues.push("Missing HTTP Strict Transport Security (HSTS) header.");
    }
  }

  const reliabilityScore = Math.max(0, Math.min(100, 100 - penalty));

  let rating: "EXCELLENT" | "GOOD" | "DEGRADED" | "CRITICAL" = "EXCELLENT";
  if (reliabilityScore < 50) {
    rating = "CRITICAL";
    recommendations.push("Immediate remediation needed: resolve expired certificates, HTTP downtime, or missing authentication.");
  } else if (reliabilityScore < 75) {
    rating = "DEGRADED";
    recommendations.push("Degraded infrastructure reliability: tighten email security policies and improve web response times.");
  } else if (reliabilityScore < 90) {
    rating = "GOOD";
    recommendations.push("Good operational health: consider enabling HSTS and strict DMARC enforcement.");
  } else {
    recommendations.push("Infrastructure is in excellent operational condition across DNS, TLS, and HTTP vectors.");
  }

  // Successful composite audit: Charge Pay-Per-Event
  try {
    if (Actor.isAtHome()) {
      await Actor.charge({ eventName: "composite-health-audit" });
    }
  } catch (chargeErr) {
    console.error("Failed to record Actor.charge for composite-health-audit:", chargeErr);
  }

  return {
    valid: true,
    domain,
    reliabilityScore,
    rating,
    emailSecurity: emailResult,
    ssl: sslResult,
    webhook: webhookResult,
    issues,
    recommendations,
    executionTimeMs: Date.now() - startTime
  };
}
