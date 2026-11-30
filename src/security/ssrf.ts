import dns from "node:dns/promises";
import ipaddr from "ipaddr.js";

export interface SsrValidationResult {
  allowed: boolean;
  errorCode?: string;
  reason?: string;
  resolvedIps?: string[];
}

export interface SafeFetchOptions {
  timeoutMs?: number;
  maxRedirects?: number;
  maxSizeBytes?: number;
  headers?: Record<string, string>;
}

export type SafeFetchResult =
  | {
      success: true;
      httpStatus: number;
      finalUrl: string;
      html: string;
      contentType: string;
    }
  | {
      success: false;
      httpStatus?: number;
      errorCode: string;
      reason: string;
    };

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
  timeoutMs: number = 2000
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
    cleanHost.endsWith(".home.arpa") ||
    cleanHost === "metadata.google.internal"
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
      const err =
        (v4Result.status === "rejected" ? v4Result.reason : null) ||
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

/**
 * Validates a complete target URL:
 * - Scheme must be http: or https:
 * - Host must be valid and pass SSRF firewall checks
 */
export async function validateTargetUrl(
  rawUrl: string,
  dnsTimeoutMs: number = 2000
): Promise<{ allowed: boolean; parsedUrl?: URL; errorCode?: string; reason?: string }> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return {
      allowed: false,
      errorCode: "INVALID_URL",
      reason: `Failed to parse URL '${rawUrl}'. Must be a valid absolute HTTP/HTTPS URL.`
    };
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return {
      allowed: false,
      errorCode: "UNSUPPORTED_PROTOCOL",
      reason: `Protocol '${parsed.protocol}' is forbidden. Only 'http:' and 'https:' are supported.`
    };
  }

  const hostCheck = await validateTargetHost(parsed.hostname, dnsTimeoutMs);
  if (!hostCheck.allowed) {
    return {
      allowed: false,
      errorCode: hostCheck.errorCode || "SSRF_BLOCKED",
      reason: hostCheck.reason || "Target host blocked by SSRF firewall."
    };
  }

  return { allowed: true, parsedUrl: parsed };
}

/**
 * Lightweight, safe HTTP fetch wrapper:
 * - Strict 4000ms global timeout budget
 * - Safe redirect following (verifying SSRF on every redirect hop)
 * - Size limit protection (default 5MB)
 * - Returns structured error object on any HTTP error, network failure, or timeout
 * - Never throws unhandled exceptions
 */
export async function safeFetch(
  rawUrl: string,
  options: SafeFetchOptions = {}
): Promise<SafeFetchResult> {
  const timeoutMs = options.timeoutMs ?? 4000;
  const maxRedirects = options.maxRedirects ?? 5;
  const maxSizeBytes = options.maxSizeBytes ?? 5 * 1024 * 1024; // 5MB max
  const startTime = Date.now();

  let currentUrl = rawUrl;
  let redirectsCount = 0;

  const defaultHeaders: Record<string, string> = {
    "User-Agent":
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36 ApifyBot/1.0 (+https://apify.com)",
    Accept:
      "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
    "Accept-Language": "en-US,en;q=0.9",
    "Cache-Control": "no-cache",
    Pragma: "no-cache",
    ...options.headers
  };

  while (redirectsCount <= maxRedirects) {
    const elapsed = Date.now() - startTime;
    const remainingTime = timeoutMs - elapsed;

    if (remainingTime <= 0) {
      return {
        success: false,
        errorCode: "FETCH_TIMEOUT",
        reason: `Fetch request timed out after ${timeoutMs}ms.`
      };
    }

    // SSRF validation before request
    const validation = await validateTargetUrl(currentUrl, Math.min(2000, remainingTime));
    if (!validation.allowed) {
      return {
        success: false,
        errorCode: validation.errorCode || "SSRF_BLOCKED",
        reason: validation.reason || "URL blocked by SSRF firewall."
      };
    }

    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), remainingTime);
      timer.unref?.();

      let response: Response;
      try {
        response = await fetch(currentUrl, {
          method: "GET",
          headers: defaultHeaders,
          redirect: "manual",
          signal: controller.signal
        });
      } finally {
        clearTimeout(timer);
      }

      // Check for redirects (301, 302, 303, 307, 308)
      if (
        response.status === 301 ||
        response.status === 302 ||
        response.status === 303 ||
        response.status === 307 ||
        response.status === 308
      ) {
        const locationHeader = response.headers.get("location");
        if (!locationHeader) {
          return {
            success: false,
            httpStatus: response.status,
            errorCode: "INVALID_REDIRECT",
            reason: `Target returned ${response.status} redirect without a Location header.`
          };
        }

        redirectsCount++;
        if (redirectsCount > maxRedirects) {
          return {
            success: false,
            httpStatus: response.status,
            errorCode: "TOO_MANY_REDIRECTS",
            reason: `Exceeded maximum redirect depth of ${maxRedirects}.`
          };
        }

        try {
          const nextUrl = new URL(locationHeader, currentUrl).toString();
          currentUrl = nextUrl;
          continue;
        } catch {
          return {
            success: false,
            httpStatus: response.status,
            errorCode: "INVALID_REDIRECT_URL",
            reason: `Invalid redirect location URL: '${locationHeader}'.`
          };
        }
      }

      // Check HTTP status code
      if (!response.ok) {
        return {
          success: false,
          httpStatus: response.status,
          errorCode: `HTTP_${response.status}`,
          reason: `Target server responded with HTTP status ${response.status} (${response.statusText || "Error"}).`
        };
      }

      const contentType = response.headers.get("content-type") || "";

      // Enforce max size reading body
      const contentLengthHeader = response.headers.get("content-length");
      if (contentLengthHeader) {
        const length = parseInt(contentLengthHeader, 10);
        if (!isNaN(length) && length > maxSizeBytes) {
          return {
            success: false,
            httpStatus: response.status,
            errorCode: "CONTENT_TOO_LARGE",
            reason: `Response content-length (${length} bytes) exceeds maximum limit of ${maxSizeBytes} bytes.`
          };
        }
      }

      // Stream / read text safely
      const html = await response.text();
      if (html.length > maxSizeBytes) {
        return {
          success: false,
          httpStatus: response.status,
          errorCode: "CONTENT_TOO_LARGE",
          reason: `HTML body size (${html.length} chars) exceeds maximum limit of ${maxSizeBytes} bytes.`
        };
      }

      return {
        success: true,
        httpStatus: response.status,
        finalUrl: currentUrl,
        html,
        contentType
      };
    } catch (err: any) {
      if (err.name === "AbortError" || err.code === "ABORT_ERR") {
        return {
          success: false,
          errorCode: "FETCH_TIMEOUT",
          reason: `Fetch request timed out after ${timeoutMs}ms.`
        };
      }

      return {
        success: false,
        errorCode: err.code || "FETCH_FAILED",
        reason: `Failed to fetch '${currentUrl}': ${err.message || String(err)}`
      };
    }
  }

  return {
    success: false,
    errorCode: "TOO_MANY_REDIRECTS",
    reason: `Exceeded maximum redirect depth of ${maxRedirects}.`
  };
}
