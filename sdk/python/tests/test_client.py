import pytest
from mcp_technical_verification.client import TechnicalVerificationClient

@pytest.fixture
def client():
    # Use client with prefer_remote=False to test local fallbacks deterministically
    return TechnicalVerificationClient(prefer_remote=False)

def test_local_ssl_inspection_live(client):
    res = client.inspect_ssl_certificate("cloudflare.com")
    assert res["valid"] is True
    assert "TLS" in res.get("protocol", "")

def test_local_ssl_ssrf_block(client):
    res = client.inspect_ssl_certificate("127.0.0.1")
    assert res["valid"] is False
    assert res.get("errorCode") == "SSRF_BLOCKED"

def test_webhook_probe_live(client):
    res = client.verify_webhook_endpoint("https://httpbin.org/status/200")
    assert res["valid"] is True
    assert res["status"] == 200

def test_webhook_probe_ssrf_block(client):
    res = client.verify_webhook_endpoint("http://127.0.0.1:8080")
    assert res["valid"] is False
    assert res.get("errorCode") == "SSRF_BLOCKED"

def test_composite_health_audit(client):
    res = client.audit_complete_infrastructure_health("cloudflare.com")
    assert res["valid"] is True
    assert res["reliabilityScore"] >= 70
