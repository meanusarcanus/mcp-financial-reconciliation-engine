# MCP Technical Verification Python Client SDK

Official Python Client SDK for the **Deterministic Technical Verification Model Context Protocol (MCP)** server. Specifically designed for autonomous AI agent frameworks including **LangChain**, **CrewAI**, **AutoGen**, and **LlamaIndex**.

## 📦 Installation

```bash
pip install mcp-technical-verification
```

## ⚡ Quickstart

```python
from mcp_technical_verification import TechnicalVerificationClient

# Initialize client (uses remote Apify Standby Actor or local fallback)
client = TechnicalVerificationClient(
    apify_token="your-apify-token" # Optional, or set APIFY_TOKEN env var
)

# 1. Audit complete domain infrastructure (DNS, SSL, Webhook)
health = client.audit_complete_infrastructure_health("google.com")
print(f"Reliability Score: {health['reliabilityScore']}/100 ({health['rating']})")

# 2. Inspect live TLS/SSL certificate
ssl_info = client.inspect_ssl_certificate("cloudflare.com")
print(f"SSL Valid: {ssl_info['valid']}, Protocol: {ssl_info.get('protocol')}")

# 3. Probe webhook endpoint reachability
probe = client.verify_webhook_endpoint("https://httpbin.org/status/200")
print(f"Webhook Status: {probe['status']}, TTFB: {probe['ttfbMs']}ms")
```

## 🛠️ CLI Usage

```bash
# Verify complete infrastructure
mcp-technical-verification verify cloudflare.com --min-score 70

# Probe a webhook endpoint
mcp-technical-verification webhook https://httpbin.org/status/200
```

## 📄 License
Apache-2.0
