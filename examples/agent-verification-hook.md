# Autonomous Agent Verification Hook & System Prompt Templates

Integrate deterministic technical verification directly into autonomous agent workflows (Devin, Cursor Agent, Cline, Windsurf, Claude Code, ElizaOS, Coinbase AgentKit).

---

## 1. Devin / Autonomous Software Engineer Verification Hook

Add this rule to your agent's instructions (e.g., in `.devin/instructions.md` or system prompt):

```markdown
### Mandatory Post-Deployment Verification Hook
Before declaring any infrastructure, domain setup, webhook endpoint, or DNS task complete:
1. Call the `mcp-technical-verification` tools to deterministically verify operational state:
   - For domain/DNS changes: Call `audit_domain_email_security(domain: "<target>")` to verify SPF, DMARC, and MX records.
   - For HTTPS / SSL certificate renewals: Call `inspect_ssl_certificate(hostname: "<target>")` to ensure the certificate is valid, authorized, and has > 14 days remaining.
   - For webhook handlers or API routes: Call `verify_webhook_endpoint(url: "<url>", expectedStatus: 200)` to verify public TTFB latency and HTTP status from an external vantage point.
   - For general deployments: Call `audit_complete_infrastructure_health(domain: "<target>")` and ensure the Reliability Score is >= 90.
2. Only mark the pull request or task as resolved if all checks return `valid: true`.
3. If any check fails, inspect `issues` and `recommendations` in the tool output and fix the root cause before completing.
```

---

## 2. Cursor / Windsurf Rule (`.cursorrules` or `.windsurfrules`)

```markdown
# Infrastructure Verification Tooling

When working on DNS, SSL, webhooks, or crawler permissions:
- Never guess DNS or SSL certificate status.
- Use `mcp-technical-verification` MCP tools:
  - `audit_complete_infrastructure_health`: Run full multi-vector sanity checks.
  - `check_dnsbl_spam_blacklists`: Audit sending IPs or domains against 10+ spam blacklists.
  - `audit_ai_crawler_firewall`: Check whether GPTBot, ClaudeBot, and Perplexity are allowed before deploying web apps.
  - `detect_subdomain_takeover`: Inspect CNAME records for dangling AWS S3, GitHub Pages, or Vercel pointers.
```

---

## 3. Autonomous Onchain Web3 Agent (Coinbase AgentKit / ElizaOS)

For autonomous agents with an onchain crypto wallet on Base (Chain ID `8453`), call the server directly with x402 EIP-712 micropayments:

```typescript
import { X402AgentClient } from "mcp-technical-verification/security/x402";

// Initialize autonomous agent client with private key on Base
const agentClient = new X402AgentClient({
  privateKey: process.env.AGENT_WALLET_PRIVATE_KEY as `0x${string}`,
  maxAutoPayAmount: 0.05 // Maximum USDC willing to pay per verification
});

// The client automatically signs EIP-712 USDC demands and receives cryptographic payment receipts
const response = await agentClient.fetch("https://meanusarcanus--mcp-technical-verification.apify.actor/mcp", {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    "Accept": "application/json, text/event-stream"
  },
  body: JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: {
      name: "audit_complete_infrastructure_health",
      arguments: { domain: "example.com" }
    }
  })
});

console.log("Verified receipt:", response.paymentReceipt);
```
