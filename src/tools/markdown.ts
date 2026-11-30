import { Actor } from "apify";
import { parseHTML } from "linkedom";
import { Readability } from "@mozilla/readability";
import TurndownService from "turndown";
import { gfm } from "turndown-plugin-gfm";
import { safeFetch } from "../security/ssrf.js";

export interface ExtractMarkdownInput {
  url: string;
  maxChars?: number;
  includeLinks?: boolean;
}

export interface ExtractMarkdownSuccess {
  success: true;
  url: string;
  title: string;
  byline: string | null;
  siteName: string | null;
  wordCount: number;
  truncated: boolean;
  markdown: string;
}

export interface ExtractMarkdownFailure {
  success: false;
  url: string;
  httpStatus?: number;
  errorCode: string;
  reason: string;
}

export type ExtractMarkdownResult = ExtractMarkdownSuccess | ExtractMarkdownFailure;

function countWords(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

/**
 * Strips noisy boilerplate elements and base64 inline images from DOM
 */
function cleanDom(document: any) {
  const noisySelectors = [
    "script",
    "style",
    "noscript",
    "canvas",
    "svg",
    "iframe",
    "frame"
  ];

  for (const selector of noisySelectors) {
    const elements = document.querySelectorAll(selector);
    for (const el of elements) {
      el.remove();
    }
  }

  // Remove base64 data URIs from images to prevent token bloat
  const images = document.querySelectorAll("img");
  for (const img of images) {
    const src = img.getAttribute("src") || "";
    if (src.startsWith("data:")) {
      img.remove();
    }
  }
}

/**
 * Extracts clean, noise-free GitHub-Flavored Markdown from a URL using readability and turndown.
 * Enforces token budget and context window constraints.
 */
export async function extractCleanMarkdown(
  input: ExtractMarkdownInput
): Promise<ExtractMarkdownResult> {
  const url = input.url;
  const maxChars = input.maxChars ?? 12000;
  const includeLinks = input.includeLinks ?? false;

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

    // Initial DOM cleanup
    cleanDom(document);

    // Parse main content with Mozilla Readability
    let articleTitle = "";
    let articleByline: string | null = null;
    let articleSiteName: string | null = null;
    let htmlContent = "";

    try {
      const reader = new Readability(document);
      const article = reader.parse();

      if (article && article.content) {
        articleTitle = article.title || "";
        articleByline = article.byline || null;
        articleSiteName = article.siteName || null;
        htmlContent = article.content;
      }
    } catch {
      // Fallback if Readability fails
    }

    // Fallback if readability produced empty content
    if (!htmlContent) {
      const mainEl = document.querySelector("main, article, [role='main']") || document.body;
      htmlContent = mainEl ? mainEl.innerHTML : "";
      articleTitle = document.querySelector("title")?.textContent?.trim() || "";
    }

    if (!htmlContent || !htmlContent.trim()) {
      return {
        success: false,
        url: fetchResult.finalUrl || url,
        httpStatus: fetchResult.httpStatus,
        errorCode: "EMPTY_CONTENT",
        reason: "No readable article or body content could be extracted from the target page."
      };
    }

    // Configure Turndown with GFM (tables, code blocks, etc.)
    const turndown = new TurndownService({
      headingStyle: "atx",
      hr: "---",
      bulletListMarker: "-",
      codeBlockStyle: "fenced"
    });

    turndown.use(gfm);

    // Strip inline base64 images
    turndown.addRule("stripBase64Images", {
      filter: (node) => {
        return (
          node.nodeName === "IMG" &&
          (node.getAttribute("src") || "").startsWith("data:")
        );
      },
      replacement: () => ""
    });

    // Strip links if includeLinks is false
    if (!includeLinks) {
      turndown.addRule("stripLinks", {
        filter: "a",
        replacement: (content) => content
      });
    }

    let markdown = turndown.turndown(htmlContent).trim();

    // Remove multiple consecutive blank lines
    markdown = markdown.replace(/\n{3,}/g, "\n\n");

    // If title exists and markdown does not already start with an H1 heading, prepend it
    if (articleTitle && !markdown.startsWith("# ")) {
      markdown = `# ${articleTitle}\n\n${markdown}`;
    }

    if (!markdown) {
      return {
        success: false,
        url: fetchResult.finalUrl || url,
        httpStatus: fetchResult.httpStatus,
        errorCode: "EMPTY_MARKDOWN",
        reason: "Content was extracted but resulted in empty Markdown after conversion."
      };
    }

    // Handle token budgeting truncation
    let truncated = false;
    if (markdown.length > maxChars) {
      markdown = markdown.slice(0, maxChars) + `\n\n... [Content truncated to token budget of ${maxChars} characters]`;
      truncated = true;
    }

    const wordCount = countWords(markdown);

    // Only charge for successful, non-empty extractions
    try {
      await Actor.charge({ eventName: "markdown-extract" });
    } catch (chargeErr) {
      console.warn("[Actor.charge] Charge skipped or failed (local/unsupported):", chargeErr);
    }

    return {
      success: true,
      url: fetchResult.finalUrl || url,
      title: articleTitle,
      byline: articleByline,
      siteName: articleSiteName,
      wordCount,
      truncated,
      markdown
    };
  } catch (err: any) {
    return {
      success: false,
      url,
      errorCode: "MARKDOWN_EXTRACTION_ERROR",
      reason: `Failed to extract markdown: ${err.message || String(err)}`
    };
  }
}
