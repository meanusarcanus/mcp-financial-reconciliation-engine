import { Actor } from "apify";
import { parseHTML } from "linkedom";
import { safeFetch } from "../security/ssrf.js";

export interface ExtractMetadataInput {
  url: string;
}

export interface HeadingItem {
  level: number;
  text: string;
}

export interface ExtractMetadataSuccess {
  success: true;
  url: string;
  canonicalUrl: string | null;
  title: string | null;
  description: string | null;
  language: string | null;
  openGraph: Record<string, string>;
  jsonLd: any[];
  headings: HeadingItem[];
}

export interface ExtractMetadataFailure {
  success: false;
  url: string;
  httpStatus?: number;
  errorCode: string;
  reason: string;
}

export type ExtractMetadataResult = ExtractMetadataSuccess | ExtractMetadataFailure;

/**
 * Extracts structured semantic metadata from a URL:
 * - JSON-LD / Schema.org objects
 * - OpenGraph and Twitter card metadata
 * - Canonical URL and page title / description / language
 * - Heading outline (H1-H3)
 */
export async function extractStructuredMetadata(
  input: ExtractMetadataInput
): Promise<ExtractMetadataResult> {
  const url = input.url;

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

    const { document } = parseHTML(fetchResult.html);

    // 1. Title
    let title: string | null = null;
    const titleTag = document.querySelector("title");
    if (titleTag && titleTag.textContent) {
      title = titleTag.textContent.trim();
    }

    // 2. Canonical URL
    let canonicalUrl: string | null = null;
    const canonicalLink = document.querySelector("link[rel='canonical']");
    if (canonicalLink) {
      const href = canonicalLink.getAttribute("href");
      if (href) {
        try {
          canonicalUrl = new URL(href, fetchResult.finalUrl || url).toString();
        } catch {
          canonicalUrl = href;
        }
      }
    }

    // 3. Description
    let description: string | null = null;
    const descMeta =
      document.querySelector("meta[name='description']") ||
      document.querySelector("meta[property='description']");
    if (descMeta) {
      description = descMeta.getAttribute("content")?.trim() || null;
    }

    // 4. Language
    let language: string | null = null;
    const htmlTag = document.querySelector("html");
    if (htmlTag) {
      language = htmlTag.getAttribute("lang") || htmlTag.getAttribute("xml:lang") || null;
    }
    if (!language) {
      const httpEquivLang = document.querySelector("meta[http-equiv='content-language']");
      if (httpEquivLang) {
        language = httpEquivLang.getAttribute("content")?.trim() || null;
      }
    }

    // 5. OpenGraph & Twitter tags
    const openGraph: Record<string, string> = {};
    const metaTags = document.querySelectorAll("meta");
    for (const meta of metaTags) {
      const prop = meta.getAttribute("property") || meta.getAttribute("name");
      const content = meta.getAttribute("content");
      if (prop && content && (prop.startsWith("og:") || prop.startsWith("twitter:"))) {
        openGraph[prop] = content.trim();

        // Fallbacks for title and description
        if (!title && (prop === "og:title" || prop === "twitter:title")) {
          title = content.trim();
        }
        if (!description && (prop === "og:description" || prop === "twitter:description")) {
          description = content.trim();
        }
        if (!canonicalUrl && prop === "og:url") {
          canonicalUrl = content.trim();
        }
      }
    }

    // 6. JSON-LD scripts
    const jsonLd: any[] = [];
    const jsonLdScripts = document.querySelectorAll("script[type='application/ld+json']");
    for (const script of jsonLdScripts) {
      const text = script.textContent?.trim();
      if (text) {
        try {
          const parsed = JSON.parse(text);
          if (Array.isArray(parsed)) {
            jsonLd.push(...parsed);
          } else {
            jsonLd.push(parsed);
          }
        } catch {
          // Gracefully omit unparseable JSON-LD snippets
        }
      }
    }

    // 7. Headings outline (H1-H3)
    const headings: HeadingItem[] = [];
    const headingElements = document.querySelectorAll("h1, h2, h3");
    for (const h of headingElements) {
      const level = parseInt(h.tagName.substring(1), 10);
      const text = (h.textContent || "").trim().replace(/\s+/g, " ");
      if (text) {
        headings.push({ level, text });
      }
    }

    // Charge Pay-Per-Event only after successful parsing
    try {
      await Actor.charge({ eventName: "metadata-extract" });
    } catch (chargeErr) {
      console.warn("[Actor.charge] Charge skipped or failed (local/unsupported):", chargeErr);
    }

    return {
      success: true,
      url: fetchResult.finalUrl || url,
      canonicalUrl,
      title,
      description,
      language,
      openGraph,
      jsonLd,
      headings
    };
  } catch (err: any) {
    return {
      success: false,
      url,
      errorCode: "METADATA_EXTRACTION_ERROR",
      reason: `Failed to extract metadata: ${err.message || String(err)}`
    };
  }
}
