import { Actor } from "apify";
import { validateTargetHost } from "../security/ssrf.js";

export interface VerifyWebhookEndpointInput {
  url: string;
  expectedStatus?: number;
  verbose?: boolean;
  skipCharge?: boolean;
}

export interface WebhookProbeResult {
  valid: boolean;
  errorCode?: string;
  reason?: string;
  url?: string;
  status?: number;
  statusText?: string;
  matchesExpectedStatus?: boolean;
  ttfbMs?: number;
  tlsValid?: boolean;
  contentType?: string | null;
  securityHeaders?: {
    hsts: boolean;
    xContentTypeOptions: boolean;
    xFrameOptions: string | null;
    contentSecurityPolicy: boolean;
    referrerPolicy: string | null;
  };
  headers?: Record<string, string>;
  responseSnippet?: string;
}

export async function verifyWebhookEndpoint(
  input: VerifyWebhookEndpointInput
): Promise<WebhookProbeResult> {
  const rawUrl = input?.url;
  if (!rawUrl || typeof rawUrl !== "string") {
    return {
      valid: false,
      errorCode: "INVALID_URL",
      reason: "URL parameter must be a non-empty string."
    };
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(rawUrl.trim());
  } catch (err: any) {
    return {
      valid: false,
      errorCode: "INVALID_URL_SYNTAX",
      reason: `Malformed URL: ${err.message || String(err)}`
    };
  }

  if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
    return {
      valid: false,
      errorCode: "UNSUPPORTED_PROTOCOL",
      reason: `Protocol '${parsedUrl.protocol}' is not supported. Use 'http:' or 'https:'.`
    };
  }

  const hostname = parsedUrl.hostname;

  // SSRF check
  const ssrfCheck = await validateTargetHost(hostname, 3000);
  if (!ssrfCheck.allowed) {
    return {
      valid: false,
      errorCode: ssrfCheck.errorCode || "SSRF_BLOCKED",
      reason: ssrfCheck.reason || "Target URL host is blocked by security firewall."
    };
  }

  const expectedStatus = Number(input.expectedStatus) || 200;
  const timeoutMs = 3000;
  const isHttps = parsedUrl.protocol === "https:";

  // Attempt non-mutating HTTP probe: HEAD first, fallback to GET if 405
  const executeProbe = async (method: "HEAD" | "GET"): Promise<{
    status: number;
    statusText: string;
    ttfbMs: number;
    headers: Headers;
    bodySnippet?: string;
  }> => {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

    const startTime = performance.now();
    try {
      const response = await fetch(parsedUrl.toString(), {
        method,
        headers: {
          "User-Agent": "MCP-Technical-Verification-Bot/1.0 (Apify Standby MCP Server; +https://apify.com)",
          "Accept": "*/*"
        },
        signal: controller.signal,
        redirect: "follow"
      });

      const ttfbMs = Math.round(performance.now() - startTime);

      let bodySnippet: string | undefined;
      if (input.verbose && method === "GET") {
        try {
          const text = await response.text();
          bodySnippet = text.slice(0, 500);
        } catch {
          // Ignore body read errors
        }
      }

      return {
        status: response.status,
        statusText: response.statusText,
        ttfbMs,
        headers: response.headers,
        bodySnippet
      };
    } finally {
      clearTimeout(timeoutId);
    }
  };

  try {
    let probe = await executeProbe("HEAD");

    // If server rejects HEAD with 405 Method Not Allowed, fallback to lightweight GET
    if (probe.status === 405) {
      probe = await executeProbe("GET");
    }

    // Charge Pay-Per-Event only on completed probe response
    try {
      if (!input.skipCharge && Actor.isAtHome()) {
        await Actor.charge({ eventName: "webhook-probe" });
      }
    } catch (chargeErr) {
      console.error("Failed to record Actor.charge for webhook-probe:", chargeErr);
    }

    const headersMap: Record<string, string> = {};
    probe.headers.forEach((value, key) => {
      headersMap[key.toLowerCase()] = value;
    });

    const securityHeaders = {
      hsts: Boolean(headersMap["strict-transport-security"]),
      xContentTypeOptions: headersMap["x-content-type-options"]?.toLowerCase() === "nosniff",
      xFrameOptions: headersMap["x-frame-options"] || null,
      contentSecurityPolicy: Boolean(headersMap["content-security-policy"]),
      referrerPolicy: headersMap["referrer-policy"] || null
    };

    const result: WebhookProbeResult = {
      valid: true,
      url: parsedUrl.toString(),
      status: probe.status,
      statusText: probe.statusText,
      matchesExpectedStatus: probe.status === expectedStatus,
      ttfbMs: probe.ttfbMs,
      tlsValid: isHttps,
      contentType: headersMap["content-type"] || null,
      securityHeaders
    };

    if (input.verbose) {
      result.headers = headersMap;
      if (probe.bodySnippet) {
        result.responseSnippet = probe.bodySnippet;
      }
    }

    return result;
  } catch (err: any) {
    if (err.name === "AbortError" || err.code === "ABORT_ERR") {
      return {
        valid: false,
        errorCode: "PROBE_TIMEOUT",
        reason: `HTTP probe to '${parsedUrl.toString()}' timed out after ${timeoutMs}ms.`
      };
    }
    return {
      valid: false,
      errorCode: err.code || "CONNECTION_FAILED",
      reason: `Failed to probe endpoint: ${err.message || String(err)}`
    };
  }
}
