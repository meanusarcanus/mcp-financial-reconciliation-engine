import dns from "node:dns/promises";
import { Actor } from "apify";
import { validateTargetHost } from "../security/ssrf.js";

export interface SubdomainTakeoverInput {
  domain: string;
  verbose?: boolean;
}

export interface TakeoverFingerprint {
  provider: string;
  cnameRegex: RegExp;
  responseBodySignatures: string[];
}

const PROVIDER_FINGERPRINTS: TakeoverFingerprint[] = [
  {
    provider: "AWS S3 Bucket",
    cnameRegex: /\.s3(-website)?[\.-].*amazonaws\.com$/i,
    responseBodySignatures: ["NoSuchBucket", "The specified bucket does not exist"]
  },
  {
    provider: "GitHub Pages",
    cnameRegex: /\.github\.io$/i,
    responseBodySignatures: ["There isn't a GitHub Pages site here", "For root URLs (like http://example.com/)"]
  },
  {
    provider: "Heroku",
    cnameRegex: /\.(herokuapp|herokudns)\.com$/i,
    responseBodySignatures: ["No such app", "Heroku | Welcome to your new app"]
  },
  {
    provider: "Vercel",
    cnameRegex: /cname\.vercel-dns\.com$/i,
    responseBodySignatures: ["The deployment could not be found on Vercel", "404: NOT_FOUND"]
  },
  {
    provider: "Surge.sh",
    cnameRegex: /\.surge\.sh$/i,
    responseBodySignatures: ["project not found"]
  },
  {
    provider: "Ghost",
    cnameRegex: /\.ghost\.io$/i,
    responseBodySignatures: ["The thing you were looking for is no longer here"]
  },
  {
    provider: "Shopify",
    cnameRegex: /\.myshopify\.com$/i,
    responseBodySignatures: ["Sorry, this shop is currently unavailable"]
  }
];

function cleanDomain(input: string): string {
  let domain = input.trim().toLowerCase();
  domain = domain.replace(/^[a-z]+:\/\//i, "");
  domain = domain.split("/")[0].split(":")[0];
  return domain.replace(/\.+$/, "");
}

export interface DetectSubdomainTakeoverResult {
  valid: boolean;
  errorCode?: string;
  reason?: string;
  domain?: string;
  hasCname?: boolean;
  cnameTarget?: string;
  provider?: string | null;
  vulnerable?: boolean;
  confidence?: "HIGH" | "NONE" | "SAFE";
  danglingProof?: string | null;
  issues?: string[];
  recommendations?: string[];
}

export async function detectSubdomainTakeover(
  input: SubdomainTakeoverInput
): Promise<DetectSubdomainTakeoverResult> {
  const rawDomain = input?.domain;
  if (!rawDomain || typeof rawDomain !== "string") {
    return {
      valid: false,
      errorCode: "INVALID_DOMAIN",
      reason: "Domain parameter must be a non-empty string."
    };
  }

  const domain = cleanDomain(rawDomain);
  const ssrfCheck = await validateTargetHost(domain, 3000);
  if (!ssrfCheck.allowed) {
    return {
      valid: false,
      errorCode: ssrfCheck.errorCode || "SSRF_BLOCKED",
      reason: ssrfCheck.reason || "Domain host is blocked by security firewall."
    };
  }

  const timeoutMs = 2500;
  let cnameList: string[] = [];

  try {
    let timer: NodeJS.Timeout;
    const timeoutPromise = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), timeoutMs);
      timer.unref?.();
    });

    const resolvePromise = dns.resolveCname(domain);
    const res = await Promise.race([resolvePromise, timeoutPromise]);
    if (res && Array.isArray(res)) {
      cnameList = res;
    }
  } catch {
    // ENODATA or ENOTFOUND means no CNAME record
  }

  if (cnameList.length === 0) {
    // Direct A/AAAA records - charge and return safe
    try {
      if (Actor.isAtHome()) {
        await Actor.charge({ eventName: "subdomain-takeover-scan" });
      }
    } catch {}

    return {
      valid: true,
      domain,
      hasCname: false,
      vulnerable: false,
      confidence: "NONE",
      issues: [],
      recommendations: ["No CNAME record found. Direct A/AAAA records are not susceptible to classic CNAME hijacking."]
    };
  }

  const cnameTarget = cnameList[0].toLowerCase().replace(/\.+$/, "");
  const matchedFingerprint = PROVIDER_FINGERPRINTS.find((p) => p.cnameRegex.test(cnameTarget));

  const issues: string[] = [];
  const recommendations: string[] = [];

  if (!matchedFingerprint) {
    try {
      if (Actor.isAtHome()) {
        await Actor.charge({ eventName: "subdomain-takeover-scan" });
      }
    } catch {}

    return {
      valid: true,
      domain,
      hasCname: true,
      cnameTarget,
      provider: null,
      vulnerable: false,
      confidence: "SAFE",
      issues: [],
      recommendations: [`CNAME points to '${cnameTarget}'. No known dangling cloud provider fingerprints matched.`]
    };
  }

  // Provider matched - perform active HTTP probe to verify dangling state
  let isDangling = false;
  let danglingProof: string | null = null;

  try {
    const probeController = new AbortController();
    const probeTimer = setTimeout(() => probeController.abort(), 2000);

    const probeRes = await fetch(`http://${domain}`, {
      headers: { "User-Agent": "MCP-Takeover-Scanner/1.0" },
      signal: probeController.signal
    });
    clearTimeout(probeTimer);

    const bodyText = await probeRes.text();
    for (const signature of matchedFingerprint.responseBodySignatures) {
      if (bodyText.includes(signature)) {
        isDangling = true;
        danglingProof = signature;
        break;
      }
    }
  } catch {
    // Timeout or refused probe
  }

  if (isDangling) {
    issues.push(`CRITICAL: Subdomain '${domain}' points to an unclaimed ${matchedFingerprint.provider} resource (${cnameTarget}).`);
    recommendations.push(`Claim the dangling resource in ${matchedFingerprint.provider} immediately or delete the CNAME record from DNS.`);
  } else {
    recommendations.push(`CNAME points to active ${matchedFingerprint.provider} (${cnameTarget}). No dangling signature detected.`);
  }

  try {
    if (Actor.isAtHome()) {
      await Actor.charge({ eventName: "subdomain-takeover-scan" });
    }
  } catch {}

  return {
    valid: true,
    domain,
    hasCname: true,
    cnameTarget,
    provider: matchedFingerprint.provider,
    vulnerable: isDangling,
    confidence: isDangling ? "HIGH" : "SAFE",
    danglingProof,
    issues,
    recommendations
  };
}
