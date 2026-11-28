"""
CLI entry point for Python mcp-technical-verification SDK
"""

import sys
import json
import argparse
from .client import TechnicalVerificationClient

def main():
    parser = argparse.ArgumentParser(description="Deterministic Technical Verification Client CLI")
    subparsers = parser.add_subparsers(dest="command")

    # verify
    verify_parser = subparsers.add_parser("verify", help="Audit complete infrastructure health for a domain")
    verify_parser.add_argument("domain", help="Target domain (e.g. cloudflare.com)")
    verify_parser.add_argument("--webhook", help="Webhook URL to probe", default=None)
    verify_parser.add_argument("--port", type=int, default=443, help="SSL Port")
    verify_parser.add_argument("--min-score", type=int, default=70, help="Minimum acceptable score")

    # webhook
    webhook_parser = subparsers.add_parser("webhook", help="Probe webhook reachability and status")
    webhook_parser.add_argument("url", help="Target webhook URL (e.g. https://httpbin.org/status/200)")

    args = parser.parse_args()
    client = TechnicalVerificationClient()

    if args.command == "verify":
        print(f"\n🔍 Auditing infrastructure for: {args.domain}")
        res = client.audit_complete_infrastructure_health(domain=args.domain, port=args.port, webhook_url=args.webhook)
        score = res.get("reliabilityScore", 0)
        status = res.get("rating", "UNKNOWN")
        print(f"Overall Score: {score}/100 ({status})")
        print(f"Details:\n{json.dumps(res, indent=2)}")
        if score < args.min_score:
            sys.exit(1)
        sys.exit(0)

    elif args.command == "webhook":
        print(f"\n⚡ Probing webhook: {args.url}")
        res = client.verify_webhook_endpoint(args.url)
        print(f"Result:\n{json.dumps(res, indent=2)}")
        if not res.get("valid"):
            sys.exit(1)
        sys.exit(0)

    else:
        parser.print_help()
        sys.exit(0)

if __name__ == "__main__":
    main()
