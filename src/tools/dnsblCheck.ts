import dns from "node:dns/promises";
import ipaddr from "ipaddr.js";
import { Actor } from "apify";
import { validateTargetHost } from "../security/ssrf.js";

export interface DnsblCheckInput {
  target: string;
  verbose?: boolean;
}

export interface DnsblListing {
  zone: string;
  listed: boolean;
  returnCode?: string;
  description?: string;
}

export interface DnsblCheckResult {
  valid: boolean;
  errorCode?: string;
  reason?: string;
  target?: string;
  ip?: string;
  reputationScore?: number;
  rating?: "EXCELLENT" | "GOOD" | "POOR" | "CRITICAL";
  clean?: boolean;
  totalChecked?: number;
  listedCount?: number;
  listings?: DnsblListing[];
  issues?: string[];
  recommendations?: string[];
}

const TOP_DNSBL_ZONES: Array<{ zone: string; weight: number; name: string }> = [
  { zone: "zen.spamhaus.org", weight: 30, name: "Spamhaus ZEN" },
  { zone: "b.barracudacentral.org", weight: 25, name: "Barracuda Reputation" },
  { zone: "bl.spamcop.net", weight: 25, name: "SpamCop Blocking List" },
  { zone: "dnsbl.sorbs.net", weight: 15, name: "SORBS Aggregate" },
  { zone: "truncate.gbudb.net", weight: 10, name: "GBUdb Truncate" },
  { zone: "bl.mailspike.net", weight: 10, name: "Mailspike BL" },
  { zone: "psbl.surriel.com", weight: 10, name: "Passive Spam Block List (PSBL)" },
  { zone: "bl.nordspam.com", weight: 10, name: "Nordspam BL" },
  { zone: "dnsbl-1.uceprotect.net", weight: 10, name: "UCEPROTECT Level 1" },
  { zone: "dnsbl.dronebl.org", weight: 10, name: "DroneBL" }
];

function reverseIpv4(ip: string): string {
  return ip.split(".").reverse().join(".");
}

export async function checkDnsblSpamBlacklists(
  input: DnsblCheckInput
): Promise<DnsblCheckResult> {
  const rawTarget = input?.target?.trim();
  if (!rawTarget) {
    return {
      valid: false,
      errorCode: "INVALID_TARGET",
      reason: "Target parameter (IP address or domain) must be a non-empty string."
    };
  }

  // Check if target is an IP or domain
  let targetIp = rawTarget;
  if (!ipaddr.isValid(rawTarget)) {
    // Treat as domain, resolve IP
    const ssrfCheck = await validateTargetHost(rawTarget, 3000);
    if (!ssrfCheck.allowed) {
      return {
        valid: false,
        errorCode: ssrfCheck.errorCode || "SSRF_BLOCKED",
        reason: ssrfCheck.reason || "Target host is blocked or unresolvable."
      };
    }
    const resolvedIp = ssrfCheck.resolvedIps?.[0];
    if (!resolvedIp) {
      return {
        valid: false,
        errorCode: "NO_IP_FOUND",
        reason: `Could not resolve IP for domain '${rawTarget}'.`
      };
    }
    targetIp = resolvedIp;
  }

  // Ensure it's IPv4 for standard DNSBLs
  if (!ipaddr.IPv4.isValid(targetIp)) {
    return {
      valid: false,
      errorCode: "IPV4_REQUIRED",
      reason: `DNSBL reputation lookup currently requires an IPv4 address. Provided: '${targetIp}'.`
    };
  }

  // Verify target IP against SSRF firewall
  const ssrfCheck = await validateTargetHost(targetIp, 3000);
  if (!ssrfCheck.allowed) {
    return {
      valid: false,
      errorCode: ssrfCheck.errorCode || "SSRF_BLOCKED",
      reason: ssrfCheck.reason || "Target IP is in a private, loopback, or restricted range."
    };
  }

  const reversed = reverseIpv4(targetIp);
  const timeoutMs = 2500;

  // Query all DNSBL zones in parallel
  const queryZone = async (zoneConfig: typeof TOP_DNSBL_ZONES[0]): Promise<DnsblListing> => {
    const lookupHost = `${reversed}.${zoneConfig.zone}`;
    let timer: NodeJS.Timeout;
    const timeoutPromise = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), timeoutMs);
      timer.unref?.();
    });

    try {
      const resolvePromise = dns.resolve4(lookupHost);
      const res = await Promise.race([resolvePromise, timeoutPromise]);
      if (res && Array.isArray(res) && res.length > 0) {
        return {
          zone: zoneConfig.name,
          listed: true,
          returnCode: res[0],
          description: `Listed in ${zoneConfig.name} (${res[0]})`
        };
      }
      return { zone: zoneConfig.name, listed: false };
    } catch {
      // ENOTFOUND / ENODATA means clean!
      return { zone: zoneConfig.name, listed: false };
    } finally {
      clearTimeout(timer!);
    }
  };

  const results = await Promise.all(TOP_DNSBL_ZONES.map(queryZone));
  const activeListings = results.filter((r) => r.listed);
  const issues: string[] = [];
  const recommendations: string[] = [];

  let penalty = 0;
  for (const item of activeListings) {
    const zoneConfig = TOP_DNSBL_ZONES.find((z) => z.name === item.zone);
    const weight = zoneConfig?.weight || 15;
    penalty += weight;
    issues.push(`Target is actively listed on ${item.zone} (Response: ${item.returnCode}).`);
  }

  if (activeListings.length > 0) {
    recommendations.push("Request delisting via the respective DNSBL removal portals.");
    recommendations.push("Inspect mail server logs for compromised credentials or outbound spam spikes.");
  }

  const reputationScore = Math.max(0, 100 - penalty);
  let rating: "EXCELLENT" | "GOOD" | "POOR" | "CRITICAL" = "EXCELLENT";
  if (reputationScore < 50) {
    rating = "CRITICAL";
  } else if (reputationScore < 75) {
    rating = "POOR";
  } else if (reputationScore < 90) {
    rating = "GOOD";
  }

  // Charge Pay-Per-Event only on completed verification
  try {
    if (Actor.isAtHome()) {
      await Actor.charge({ eventName: "dnsbl-check" });
    }
  } catch (err) {
    console.error("Failed to record Actor.charge for dnsbl-check:", err);
  }

  const cleanOutputListings = input.verbose
    ? results
    : activeListings.map((l) => ({ zone: l.zone, listed: true, returnCode: l.returnCode }));

  return {
    valid: true,
    target: rawTarget,
    ip: targetIp,
    reputationScore,
    rating,
    clean: activeListings.length === 0,
    totalChecked: TOP_DNSBL_ZONES.length,
    listedCount: activeListings.length,
    listings: cleanOutputListings,
    issues,
    recommendations
  };
}
