import dns from "node:dns/promises";
import ipaddr from "ipaddr.js";

export interface SsrValidationResult {
  allowed: boolean;
  errorCode?: string;
  reason?: string;
  resolvedIps?: string[];
}

const BLOCKED_IPV4_RANGES = new Set([
  "loopback",
  "private",
  "linkLocal",
  "carrierGradeNat",
  "unspecified",
  "broadcast",
  "multicast",
  "reserved"
]);

const BLOCKED_IPV6_RANGES = new Set([
  "loopback",
  "linkLocal",
  "uniqueLocal",
  "unspecified",
  "multicast",
  "rfc6145",
  "rfc6052"
]);

/**
 * Checks if a given IP address string is in a private, loopback, or restricted range.
 */
export function isIpRestricted(ipString: string): { restricted: boolean; reason?: string } {
  try {
    let addr = ipaddr.parse(ipString);

    // If IPv4-mapped IPv6 (e.g. ::ffff:127.0.0.1), extract IPv4
    if (addr.kind() === "ipv6" && (addr as ipaddr.IPv6).isIPv4MappedAddress()) {
      addr = (addr as ipaddr.IPv6).toIPv4Address();
    }

    const range = addr.range();

    if (addr.kind() === "ipv4") {
      if (BLOCKED_IPV4_RANGES.has(range)) {
        return {
          restricted: true,
          reason: `Restricted IPv4 address in '${range}' range (${ipString})`
        };
      }
    } else if (addr.kind() === "ipv6") {
      if (BLOCKED_IPV6_RANGES.has(range)) {
        return {
          restricted: true,
          reason: `Restricted IPv6 address in '${range}' range (${ipString})`
        };
      }
    }

    return { restricted: false };
  } catch {
    // If it cannot be parsed as a valid IP, treat as invalid/restricted
    return { restricted: true, reason: `Invalid IP format: ${ipString}` };
  }
}

/**
 * Validates a target host (hostname or IP literal) against SSRF restrictions.
 * Enforces a strict DNS resolution timeout budget using asynchronous c-ares resolution.
 */
export async function validateTargetHost(
  host: string,
  timeoutMs: number = 3000
): Promise<SsrValidationResult> {
  const cleanHost = host.trim().toLowerCase().replace(/^\[|\]$/g, "");

  if (!cleanHost) {
    return {
      allowed: false,
      errorCode: "INVALID_HOST",
      reason: "Host cannot be empty."
    };
  }

  // Explicit forbidden hostnames
  if (
    cleanHost === "localhost" ||
    cleanHost.endsWith(".localhost") ||
    cleanHost.endsWith(".local") ||
    cleanHost.endsWith(".internal") ||
    cleanHost.endsWith(".lan") ||
    cleanHost.endsWith(".home.arpa")
  ) {
    return {
      allowed: false,
      errorCode: "SSRF_BLOCKED",
      reason: `Blocked reserved or local domain: '${cleanHost}'`
    };
  }

  // Check if it's already an IP literal
  if (ipaddr.isValid(cleanHost)) {
    const check = isIpRestricted(cleanHost);
    if (check.restricted) {
      return {
        allowed: false,
        errorCode: "SSRF_BLOCKED",
        reason: check.reason
      };
    }
    return { allowed: true, resolvedIps: [cleanHost] };
  }

  // Hostname DNS resolution with strict timeout via non-blocking c-ares
  try {
    let timer: NodeJS.Timeout;
    const timeoutPromise = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        const err = new Error(`DNS resolution timed out after ${timeoutMs}ms for host '${cleanHost}'.`);
        (err as any).code = "DNS_TIMEOUT";
        reject(err);
      }, timeoutMs);
      timer.unref?.();
    });

    const resolvePromise = (async () => {
      const [v4Result, v6Result] = await Promise.allSettled([
        dns.resolve4(cleanHost),
        dns.resolve6(cleanHost)
      ]);

      const ips: string[] = [];
      if (v4Result.status === "fulfilled") {
        ips.push(...v4Result.value);
      }
      if (v6Result.status === "fulfilled") {
        ips.push(...v6Result.value);
      }

      if (ips.length > 0) {
        return ips;
      }

      // Check errors from c-ares
      const err = (v4Result.status === "rejected" ? v4Result.reason : null) ||
                  (v6Result.status === "rejected" ? v6Result.reason : null);
      throw err || new Error(`No DNS records found for host '${cleanHost}'.`);
    })();

    let resolvedIps: string[] = [];
    try {
      resolvedIps = await Promise.race([resolvePromise, timeoutPromise]);
    } finally {
      clearTimeout(timer!);
    }

    if (!resolvedIps || resolvedIps.length === 0) {
      return {
        allowed: false,
        errorCode: "DNS_RESOLUTION_FAILED",
        reason: `Could not resolve hostname: '${cleanHost}'`
      };
    }

    for (const ip of resolvedIps) {
      const check = isIpRestricted(ip);
      if (check.restricted) {
        return {
          allowed: false,
          errorCode: "SSRF_BLOCKED",
          reason: `Resolved IP ${ip} for host '${cleanHost}' is blocked (${check.reason}).`
        };
      }
    }

    return { allowed: true, resolvedIps };
  } catch (err: any) {
    if (err.code === "DNS_TIMEOUT" || err.name === "AbortError") {
      return {
        allowed: false,
        errorCode: "DNS_TIMEOUT",
        reason: `DNS resolution timed out after ${timeoutMs}ms for host '${cleanHost}'.`
      };
    }
    if (
      err.code === "ENOTFOUND" ||
      err.code === "ENODATA" ||
      err.code === "EAI_AGAIN" ||
      err.code === "ETIMEOUT"
    ) {
      return {
        allowed: false,
        errorCode: "DNS_NXDOMAIN",
        reason: `Domain does not exist or has no DNS records: '${cleanHost}'.`
      };
    }
    return {
      allowed: false,
      errorCode: "DNS_LOOKUP_ERROR",
      reason: `DNS lookup failed for '${cleanHost}': ${err.message || String(err)}`
    };
  }
}
