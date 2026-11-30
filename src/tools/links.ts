import { Actor } from "apify";
import { parseHTML } from "linkedom";
import { safeFetch } from "../security/ssrf.js";

export interface ExtractLinksInput {
  url: string;
  filterScope?: "all" | "internal" | "external";
  limit?: number;
}

export interface CleanLinkItem {
  href: string;
  text: string;
  isInternal: boolean;
}

export interface ExtractLinksSuccess {
  success: true;
  url: string;
  totalFound: number;
  links: CleanLinkItem[];
}

export interface ExtractLinksFailure {
  success: false;
  url: string;
  httpStatus?: number;
  errorCode: string;
  reason: string;
}

export type ExtractLinksResult = ExtractLinksSuccess | ExtractLinksFailure;

const TRACKING_PARAMS = new Set([
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_term",
  "utm_content",
  "utm_id",
  "fbclid",
  "gclid",
  "msclkid",
  "mc_eid",
  "dclid",
  "zanpid",
  "ref",
  "ref_src",
  "source",
  "_hsenc",
  "_hsmi",
  "yclid",
  "igshid"
]);

/**
 * Strips tracking parameters and removes hash fragments for clean canonical links.
 */
function cleanUrl(rawHref: string, base: URL): string | null {
  try {
    const parsed = new URL(rawHref, base);

    // Only allow HTTP/HTTPS URLs
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }

    // Strip hash
    parsed.hash = "";

    // Strip tracking parameters
    const searchParams = parsed.searchParams;
    const keysToRemove: string[] = [];
    for (const key of searchParams.keys()) {
      if (TRACKING_PARAMS.has(key.toLowerCase()) || key.startsWith("utm_")) {
        keysToRemove.push(key);
      }
    }
    for (const key of keysToRemove) {
      searchParams.delete(key);
    }

    // Remove trailing slash if path is not root
    let href = parsed.toString();
    if (parsed.pathname !== "/" && href.endsWith("/")) {
      href = href.slice(0, -1);
    }

    return href;
  } catch {
    return null;
  }
}

/**
 * Checks if target link URL is internal to the base URL's domain/subdomains.
 */
function isInternalLink(linkUrl: URL, baseUrl: URL): boolean {
  const linkHost = linkUrl.hostname.toLowerCase();
  const baseHost = baseUrl.hostname.toLowerCase();

  return linkHost === baseHost || linkHost.endsWith("." + baseHost);
}

/**
 * Extracts and deduplicates clean, categorized outbound and internal navigation links
 * from a public web page while filtering out tracking parameters and boilerplate clutter.
 */
export async function extractCleanLinks(
  input: ExtractLinksInput
): Promise<ExtractLinksResult> {
  const url = input.url;
  const filterScope = input.filterScope ?? "all";
  const limit = Math.min(200, Math.max(1, input.limit ?? 50));

  try {
    const fetchResult = await safeFetch(url, { timeoutMs: 4000 });

    if (!fetchResult.success) {
      return {
        success: false,
        url,
        httpStatus: fetchResult.httpStatus,
        errorCode: fetchResult.errorCode,
        reason: fetchResult.reason
      };
    }

    const baseUrl = new URL(fetchResult.finalUrl || url);
    const { document } = parseHTML(fetchResult.html);

    const anchorElements = document.querySelectorAll("a[href]");
    const seenHrefs = new Set<string>();
    const allCleanLinks: CleanLinkItem[] = [];

    for (const a of anchorElements) {
      const rawHref = a.getAttribute("href")?.trim();
      if (!rawHref || rawHref.startsWith("javascript:") || rawHref.startsWith("mailto:") || rawHref.startsWith("tel:") || rawHref === "#") {
        continue;
      }

      const cleanedHref = cleanUrl(rawHref, baseUrl);
      if (!cleanedHref || seenHrefs.has(cleanedHref)) {
        continue;
      }

      let linkParsed: URL;
      try {
        linkParsed = new URL(cleanedHref);
      } catch {
        continue;
      }

      const isInternal = isInternalLink(linkParsed, baseUrl);

      // Filter by scope
      if (filterScope === "internal" && !isInternal) {
        continue;
      }
      if (filterScope === "external" && isInternal) {
        continue;
      }

      seenHrefs.add(cleanedHref);

      const anchorText = (a.textContent || "").trim().replace(/\s+/g, " ") || cleanedHref;

      allCleanLinks.push({
        href: cleanedHref,
        text: anchorText,
        isInternal
      });
    }

    const totalFound = allCleanLinks.length;
    const limitedLinks = allCleanLinks.slice(0, limit);

    // Charge Pay-Per-Event only after successful extraction
    try {
      await Actor.charge({ eventName: "links-extract" });
    } catch (chargeErr) {
      console.warn("[Actor.charge] Charge skipped or failed (local/unsupported):", chargeErr);
    }

    return {
      success: true,
      url: fetchResult.finalUrl || url,
      totalFound,
      links: limitedLinks
    };
  } catch (err: any) {
    return {
      success: false,
      url,
      errorCode: "LINKS_EXTRACTION_ERROR",
      reason: `Failed to extract links: ${err.message || String(err)}`
    };
  }
}
