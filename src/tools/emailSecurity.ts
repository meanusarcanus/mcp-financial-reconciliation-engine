import dns from "node:dns/promises";
import { Actor } from "apify";
import { validateTargetHost } from "../security/ssrf.js";

export interface AuditDomainEmailSecurityInput {
  domain: string;
  dkimSelectors?: string[];
  verbose?: boolean;
  skipCharge?: boolean;
}

export interface EmailSecurityResult {
  valid: boolean;
  errorCode?: string;
  reason?: string;
  domain?: string;
  riskScore?: number;
  status?: "PASS" | "WARNING" | "FAIL";
  spf?: {
    present: boolean;
    valid: boolean;
    recordCount: number;
    policy?: "strict" | "softfail" | "neutral" | "allow_all" | "unknown";
    raw?: string;
    mechanisms?: string[];
  };
  dmarc?: {
    present: boolean;
    valid?: boolean;
    policy?: string;
    subdomainPolicy?: string;
    percentage?: number;
    ruaConfigured?: boolean;
    raw?: string;
  };
  mx?: {
    present: boolean;
    count: number;
    records?: Array<{ exchange: string; priority: number }>;
  };
  dkim?: {
    checked: boolean;
    validSelectors: string[];
    missingSelectors: string[];
  };
  issues?: string[];
  recommendations?: string[];
}

function cleanDomain(input: string): string {
  let domain = input.trim().toLowerCase();
  // Strip protocol if passed
  domain = domain.replace(/^[a-z]+:\/\//i, "");
  // Strip path or port if passed
  domain = domain.split("/")[0].split(":")[0];
  // Strip trailing dot
  domain = domain.replace(/\.+$/, "");
  return domain;
}

function isValidDomainSyntax(domain: string): boolean {
  if (!domain || domain.length > 253) return false;
  const domainRegex = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/i;
  return domainRegex.test(domain);
}

export async function auditDomainEmailSecurity(
  input: AuditDomainEmailSecurityInput
): Promise<EmailSecurityResult> {
  const rawDomain = input?.domain;
  if (!rawDomain || typeof rawDomain !== "string") {
    return {
      valid: false,
      errorCode: "INVALID_DOMAIN",
      reason: "Domain parameter must be a non-empty string."
    };
  }

  const domain = cleanDomain(rawDomain);
  if (!isValidDomainSyntax(domain)) {
    return {
      valid: false,
      errorCode: "INVALID_DOMAIN_SYNTAX",
      reason: `Domain '${rawDomain}' has an invalid domain format.`
    };
  }

  // SSRF check
  const ssrfCheck = await validateTargetHost(domain, 3000);
  if (!ssrfCheck.allowed) {
    return {
      valid: false,
      errorCode: ssrfCheck.errorCode || "SSRF_BLOCKED",
      reason: ssrfCheck.reason || "Domain resolution failed or was blocked by firewall."
    };
  }

  const timeoutMs = 3000;
  const issues: string[] = [];
  const recommendations: string[] = [];
  let riskScore = 0;

  // Helper with strict timeout budget
  const withTimeout = async <T>(promise: Promise<T>): Promise<T | null> => {
    let timer: NodeJS.Timeout;
    const timeoutPromise = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), timeoutMs);
    });
    try {
      const result = await Promise.race([promise, timeoutPromise]);
      return result;
    } catch {
      return null;
    } finally {
      clearTimeout(timer!);
    }
  };

  // 1. Query TXT records on domain (SPF)
  const txtRecords = await withTimeout(dns.resolveTxt(domain));
  const spfRecords: string[] = [];

  if (txtRecords && Array.isArray(txtRecords)) {
    for (const chunkGroup of txtRecords) {
      const joined = chunkGroup.join("");
      if (joined.trim().startsWith("v=spf1")) {
        spfRecords.push(joined.trim());
      }
    }
  }

  let spfData: EmailSecurityResult["spf"] = {
    present: spfRecords.length > 0,
    valid: false,
    recordCount: spfRecords.length
  };

  if (spfRecords.length === 0) {
    riskScore += 30;
    issues.push("Missing SPF record: Domain does not define authorized sending mail servers.");
    recommendations.push("Publish a TXT SPF record (e.g. 'v=spf1 include:_spf.yourprovider.com ~all').");
  } else if (spfRecords.length > 1) {
    riskScore += 25;
    spfData.valid = false;
    issues.push(`Multiple SPF records found (${spfRecords.length}). RFC 7208 mandates exactly one SPF record (PermError).`);
    recommendations.push("Consolidate multiple SPF records into a single TXT record.");
  } else {
    spfData.valid = true;
    const spfRaw = spfRecords[0];
    if (input.verbose) {
      spfData.raw = spfRaw;
    }
    const mechanisms = spfRaw.split(/\s+/).slice(1);
    spfData.mechanisms = mechanisms;

    // Check all mechanism
    if (mechanisms.includes("+all")) {
      spfData.policy = "allow_all";
      riskScore += 30;
      issues.push("SPF contains '+all' qualifier which explicitly permits ANY host to send email as this domain (critical spoofing vulnerability).");
      recommendations.push("Replace '+all' with '-all' (hard fail) or '~all' (soft fail).");
    } else if (mechanisms.includes("?all")) {
      spfData.policy = "neutral";
      riskScore += 20;
      issues.push("SPF contains '?all' (neutral) qualifier, offering no spoofing protection.");
      recommendations.push("Upgrade SPF qualifier to '-all' or '~all'.");
    } else if (mechanisms.includes("~all")) {
      spfData.policy = "softfail";
      riskScore += 10;
      issues.push("SPF uses softfail (~all) instead of strict hard fail (-all).");
      recommendations.push("Consider transitioning SPF policy to '-all' for strict enforcement.");
    } else if (mechanisms.includes("-all")) {
      spfData.policy = "strict";
    } else {
      spfData.policy = "unknown";
      riskScore += 15;
      issues.push("SPF record does not specify an explicit default qualifier (e.g. ~all or -all).");
    }

    if (mechanisms.some((m) => m.toLowerCase().includes("ptr"))) {
      riskScore += 10;
      issues.push("SPF record contains deprecated 'ptr' mechanism (RFC 7208 section 5.5).");
      recommendations.push("Remove 'ptr' mechanism from SPF record to prevent slow/unreliable DNS queries.");
    }
  }

  // 2. Query DMARC record on _dmarc.<domain>
  const dmarcTxtRecords = await withTimeout(dns.resolveTxt(`_dmarc.${domain}`));
  let dmarcRecord: string | null = null;

  if (dmarcTxtRecords && Array.isArray(dmarcTxtRecords)) {
    for (const chunkGroup of dmarcTxtRecords) {
      const joined = chunkGroup.join("");
      if (joined.trim().startsWith("v=DMARC1")) {
        dmarcRecord = joined.trim();
        break;
      }
    }
  }

  let dmarcData: EmailSecurityResult["dmarc"] = {
    present: Boolean(dmarcRecord),
    valid: false
  };

  if (!dmarcRecord) {
    riskScore += 35;
    issues.push("Missing DMARC record: Receiving mail servers cannot enforce policy on spoofed emails.");
    recommendations.push(`Publish a DMARC TXT record at '_dmarc.${domain}' (e.g. 'v=DMARC1; p=quarantine; rua=mailto:dmarc@${domain}').`);
  } else {
    dmarcData.valid = true;
    if (input.verbose) {
      dmarcData.raw = dmarcRecord;
    }

    const tags = new Map<string, string>();
    for (const part of dmarcRecord.split(";")) {
      const trimmed = part.trim();
      const eqIdx = trimmed.indexOf("=");
      if (eqIdx !== -1) {
        tags.set(trimmed.substring(0, eqIdx).toLowerCase().trim(), trimmed.substring(eqIdx + 1).trim());
      }
    }

    const policy = tags.get("p")?.toLowerCase() || "none";
    dmarcData.policy = policy;
    dmarcData.subdomainPolicy = tags.get("sp")?.toLowerCase();
    dmarcData.percentage = tags.has("pct") ? parseInt(tags.get("pct")!, 10) : 100;
    dmarcData.ruaConfigured = tags.has("rua");

    if (policy === "none") {
      riskScore += 20;
      issues.push("DMARC policy is set to 'p=none' (monitoring only). Spoofed emails will still be delivered.");
      recommendations.push("Upgrade DMARC policy from 'p=none' to 'p=quarantine' or 'p=reject'.");
    } else if (policy === "quarantine") {
      riskScore += 5;
    } else if (policy === "reject") {
      // Best practice
    }

    if (!dmarcData.ruaConfigured) {
      riskScore += 5;
      issues.push("DMARC record lacks aggregate reporting URI ('rua='). You will not receive deliverability telemetry.");
      recommendations.push(`Add 'rua=mailto:dmarc-reports@${domain}' to capture aggregate DMARC feedback.`);
    }
  }

  // 3. Query MX records
  const mxRecords = await withTimeout(dns.resolveMx(domain));
  let mxData: EmailSecurityResult["mx"] = {
    present: Boolean(mxRecords && mxRecords.length > 0),
    count: mxRecords ? mxRecords.length : 0
  };

  if (!mxRecords || mxRecords.length === 0) {
    riskScore += 10;
    issues.push("No MX records configured for this domain.");
    recommendations.push("If this domain is intended to receive email, configure mail exchange (MX) DNS records.");
  } else {
    if (input.verbose) {
      mxData.records = mxRecords.map((r) => ({ exchange: r.exchange, priority: r.priority }));
    }
  }

  // 4. Query DKIM records if selectors provided
  const dkimSelectors = input.dkimSelectors || [];
  const validSelectors: string[] = [];
  const missingSelectors: string[] = [];

  if (dkimSelectors.length > 0) {
    for (const selector of dkimSelectors) {
      const cleanSel = selector.trim();
      if (!cleanSel) continue;
      const dkimHost = `${cleanSel}._domainkey.${domain}`;
      const dkimTxt = await withTimeout(dns.resolveTxt(dkimHost));
      let found = false;
      if (dkimTxt && Array.isArray(dkimTxt)) {
        for (const chunkGroup of dkimTxt) {
          const joined = chunkGroup.join("");
          if (joined.includes("v=DKIM1") || joined.includes("p=")) {
            found = true;
            break;
          }
        }
      }
      if (found) {
        validSelectors.push(cleanSel);
      } else {
        missingSelectors.push(cleanSel);
      }
    }

    if (validSelectors.length === 0 && dkimSelectors.length > 0) {
      riskScore += 15;
      issues.push(`None of the checked DKIM selectors (${dkimSelectors.join(", ")}) resolved with a valid public key.`);
    }
  }

  // Normalize risk score between 0 and 100
  const finalRiskScore = Math.min(100, Math.max(0, riskScore));
  let status: "PASS" | "WARNING" | "FAIL" = "PASS";
  if (finalRiskScore > 50) {
    status = "FAIL";
  } else if (finalRiskScore > 20) {
    status = "WARNING";
  }

  // Successful DNS verification: Charge Pay-Per-Event
  try {
    if (!input.skipCharge && Actor.isAtHome()) {
      await Actor.charge({ eventName: "security-audit" });
    }
  } catch (chargeErr) {
    // Log but don't fail client response
    console.error("Failed to record Actor.charge for security-audit:", chargeErr);
  }

  return {
    valid: true,
    domain,
    riskScore: finalRiskScore,
    status,
    spf: spfData,
    dmarc: dmarcData,
    mx: mxData,
    dkim: {
      checked: dkimSelectors.length > 0,
      validSelectors,
      missingSelectors
    },
    issues,
    recommendations
  };
}
