import { Actor } from "apify";
import { validateTargetHost } from "../security/ssrf.js";

export interface AiFirewallAuditInput {
  domain: string;
  verbose?: boolean;
}

export interface BotPermission {
  bot: string;
  status: "ALLOWED" | "BLOCKED" | "PARTIAL" | "UNSPECIFIED";
  disallowRules: string[];
  allowRules: string[];
}

export interface AiFirewallAuditResult {
  valid: boolean;
  errorCode?: string;
  reason?: string;
  domain?: string;
  robotsTxtPresent?: boolean;
  aiFriendlinessScore?: number;
  status?: "OPEN" | "SELECTIVE" | "RESTRICTIVE" | "BLOCKED";
  allowedBots?: string[];
  blockedBots?: string[];
  botPermissions?: BotPermission[];
  wildcardDisallowed?: boolean;
  hasCrawlDelay?: boolean;
  crawlDelaySeconds?: number | null;
  issues?: string[];
  recommendations?: string[];
  rawSnippet?: string;
}

const MONITORED_AI_BOTS = [
  "GPTBot",
  "ChatGPT-User",
  "ClaudeBot",
  "PerplexityBot",
  "Google-Extended",
  "CCBot",
  "ByteSpider",
  "cohere-ai",
  "Meta-ExternalAgent"
];

function cleanDomain(input: string): string {
  let domain = input.trim().toLowerCase();
  domain = domain.replace(/^[a-z]+:\/\//i, "");
  domain = domain.split("/")[0].split(":")[0];
  return domain.replace(/\.+$/, "");
}

export async function auditAiCrawlerFirewall(
  input: AiFirewallAuditInput
): Promise<AiFirewallAuditResult> {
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

  const timeoutMs = 3000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  let robotsContent = "";
  let robotsTxtPresent = false;
  let finalUrl = `https://${domain}/robots.txt`;

  try {
    let response: Response;
    try {
      response = await fetch(finalUrl, {
        headers: {
          "User-Agent": "MCP-AI-Firewall-Auditor/1.0 (+https://apify.com)",
          "Accept": "text/plain,*/*"
        },
        signal: controller.signal,
        redirect: "follow"
      });
    } catch {
      // Fallback to HTTP if HTTPS fails
      finalUrl = `http://${domain}/robots.txt`;
      response = await fetch(finalUrl, {
        headers: {
          "User-Agent": "MCP-AI-Firewall-Auditor/1.0 (+https://apify.com)",
          "Accept": "text/plain,*/*"
        },
        signal: controller.signal,
        redirect: "follow"
      });
    }

    if (response.status === 200) {
      robotsContent = await response.text();
      robotsTxtPresent = true;
    } else if (response.status === 404) {
      robotsTxtPresent = false;
    } else {
      robotsTxtPresent = false;
    }
  } catch (err: any) {
    if (err.name === "AbortError") {
      return {
        valid: false,
        errorCode: "PROBE_TIMEOUT",
        reason: `Fetching robots.txt for '${domain}' timed out after ${timeoutMs}ms.`
      };
    }
    return {
      valid: false,
      errorCode: "FETCH_ERROR",
      reason: `Failed to fetch robots.txt: ${err.message || String(err)}`
    };
  } finally {
    clearTimeout(timer);
  }

  // Parse robots.txt
  const botRules = new Map<string, { disallow: string[]; allow: string[] }>();
  let currentAgents: string[] = [];
  let crawlDelay: number | null = null;

  if (robotsTxtPresent && robotsContent) {
    const lines = robotsContent.split("\n");
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) continue;

      const colonIdx = line.indexOf(":");
      if (colonIdx === -1) continue;

      const directive = line.slice(0, colonIdx).trim().toLowerCase();
      const value = line.slice(colonIdx + 1).trim();

      if (directive === "user-agent") {
        const agentLower = value.toLowerCase();
        currentAgents = [agentLower];
        if (!botRules.has(agentLower)) {
          botRules.set(agentLower, { disallow: [], allow: [] });
        }
      } else if (directive === "disallow" && currentAgents.length > 0) {
        for (const agent of currentAgents) {
          const rules = botRules.get(agent);
          if (rules && value) {
            rules.disallow.push(value);
          }
        }
      } else if (directive === "allow" && currentAgents.length > 0) {
        for (const agent of currentAgents) {
          const rules = botRules.get(agent);
          if (rules && value) {
            rules.allow.push(value);
          }
        }
      } else if (directive === "crawl-delay") {
        const delay = parseFloat(value);
        if (!isNaN(delay)) crawlDelay = delay;
      }
    }
  }

  const wildcardRules = botRules.get("*");
  const wildcardDisallowed = Boolean(
    wildcardRules?.disallow.some((d) => d === "/" || d === "/*")
  );

  const permissions: BotPermission[] = [];
  const allowedBots: string[] = [];
  const blockedBots: string[] = [];
  const issues: string[] = [];
  const recommendations: string[] = [];

  for (const botName of MONITORED_AI_BOTS) {
    const botLower = botName.toLowerCase();
    const explicitRules = botRules.get(botLower);

    let status: "ALLOWED" | "BLOCKED" | "PARTIAL" | "UNSPECIFIED" = "ALLOWED";

    if (explicitRules && explicitRules.disallow.length > 0) {
      if (explicitRules.disallow.some((d) => d === "/" || d === "/*")) {
        status = "BLOCKED";
      } else {
        status = "PARTIAL";
      }
    } else if (explicitRules && explicitRules.disallow.length === 0) {
      status = "ALLOWED";
    } else if (wildcardDisallowed) {
      status = "BLOCKED";
    } else if (wildcardRules && wildcardRules.disallow.length > 0) {
      status = "PARTIAL";
    } else {
      status = "ALLOWED";
    }

    permissions.push({
      bot: botName,
      status,
      disallowRules: explicitRules?.disallow || [],
      allowRules: explicitRules?.allow || []
    });

    if (status === "BLOCKED") {
      blockedBots.push(botName);
    } else {
      allowedBots.push(botName);
    }
  }

  let aiFriendlinessScore = 100;
  if (!robotsTxtPresent) {
    aiFriendlinessScore = 100;
    recommendations.push("No robots.txt found; all AI crawlers can access the site according to standard RFC 9309.");
  } else {
    const blockedRatio = blockedBots.length / MONITORED_AI_BOTS.length;
    aiFriendlinessScore = Math.round((1 - blockedRatio) * 100);

    if (blockedBots.length > 0) {
      issues.push(`Website explicitly blocks ${blockedBots.length} AI crawlers: ${blockedBots.join(", ")}.`);
    }
    if (wildcardDisallowed) {
      issues.push("Wildcard User-agent (*) is disallowed from root (/), which blocks unlisted AI scrapers by default.");
    }
    if (crawlDelay) {
      issues.push(`A crawl-delay of ${crawlDelay}s is specified.`);
    }
  }

  let status: "OPEN" | "SELECTIVE" | "RESTRICTIVE" | "BLOCKED" = "OPEN";
  if (aiFriendlinessScore === 0) {
    status = "BLOCKED";
  } else if (aiFriendlinessScore <= 40) {
    status = "RESTRICTIVE";
  } else if (aiFriendlinessScore <= 80) {
    status = "SELECTIVE";
  }

  // Charge Pay-Per-Event only on completed verification
  try {
    if (Actor.isAtHome()) {
      await Actor.charge({ eventName: "ai-firewall-audit" });
    }
  } catch (err) {
    console.error("Failed to record Actor.charge for ai-firewall-audit:", err);
  }

  return {
    valid: true,
    domain,
    robotsTxtPresent,
    aiFriendlinessScore,
    status,
    allowedBots,
    blockedBots,
    botPermissions: input.verbose ? permissions : undefined,
    wildcardDisallowed,
    hasCrawlDelay: crawlDelay !== null,
    crawlDelaySeconds: crawlDelay,
    issues,
    recommendations,
    rawSnippet: input.verbose && robotsContent ? robotsContent.slice(0, 1000) : undefined
  };
}
