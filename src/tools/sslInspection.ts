import tls from "node:tls";
import { Actor } from "apify";
import { validateTargetHost } from "../security/ssrf.js";

export interface InspectSslCertificateInput {
  hostname: string;
  port?: number;
  verbose?: boolean;
  skipCharge?: boolean;
}

export interface SslInspectionResult {
  valid: boolean;
  errorCode?: string;
  reason?: string;
  hostname?: string;
  port?: number;
  authorized?: boolean;
  authorizationError?: string | null;
  subject?: string;
  issuer?: string;
  validFrom?: string;
  validTo?: string;
  daysUntilExpiration?: number;
  isExpired?: boolean;
  sans?: string[];
  protocol?: string;
  cipher?: string;
  serialNumber?: string;
  fingerprint256?: string;
  rawCertificate?: any;
}

function cleanHostname(input: string): string {
  let host = input.trim().toLowerCase();
  host = host.replace(/^[a-z]+:\/\//i, "");
  host = host.split("/")[0].split(":")[0];
  return host.replace(/\.+$/, "");
}

function formatField(val: any): string {
  if (Array.isArray(val)) return val.join(", ");
  if (typeof val === "string") return val;
  if (typeof val === "object" && val !== null) return JSON.stringify(val);
  return String(val || "unknown");
}

export async function inspectSslCertificate(
  input: InspectSslCertificateInput
): Promise<SslInspectionResult> {
  const rawHostname = input?.hostname;
  if (!rawHostname || typeof rawHostname !== "string") {
    return {
      valid: false,
      errorCode: "INVALID_HOSTNAME",
      reason: "Hostname parameter must be a non-empty string."
    };
  }

  const hostname = cleanHostname(rawHostname);
  const port = Number(input.port) || 443;

  if (port < 1 || port > 65535) {
    return {
      valid: false,
      errorCode: "INVALID_PORT",
      reason: `Port '${port}' is outside the valid range (1-65535).`
    };
  }

  // SSRF check
  const ssrfCheck = await validateTargetHost(hostname, 3000);
  if (!ssrfCheck.allowed) {
    return {
      valid: false,
      errorCode: ssrfCheck.errorCode || "SSRF_BLOCKED",
      reason: ssrfCheck.reason || "Target host is blocked by security firewall."
    };
  }

  const timeoutMs = 3000;
  const targetIp = ssrfCheck.resolvedIps?.[0] || hostname;

  return new Promise<SslInspectionResult>((resolve) => {
    let resolved = false;
    let timer: NodeJS.Timeout;

    const cleanup = () => {
      if (timer) clearTimeout(timer);
    };

    const finish = (result: SslInspectionResult) => {
      if (resolved) return;
      resolved = true;
      cleanup();
      resolve(result);
    };

    timer = setTimeout(() => {
      finish({
        valid: false,
        errorCode: "TLS_TIMEOUT",
        reason: `TLS handshake with '${hostname}:${port}' timed out after ${timeoutMs}ms.`
      });
    }, timeoutMs);

    let socket: tls.TLSSocket;
    try {
      socket = tls.connect(
        {
          host: targetIp,
          port,
          servername: hostname, // SNI support
          rejectUnauthorized: false, // Extract certificate data even if self-signed/expired
          timeout: timeoutMs
        },
        async () => {
          try {
            const cert = socket.getPeerCertificate(Boolean(input.verbose));
            const authorized = socket.authorized;
            const authError = socket.authorizationError ? String(socket.authorizationError) : null;
            const cipher = socket.getCipher()?.name || "unknown";
            const protocol = socket.getProtocol() || "unknown";

            socket.end();
            socket.destroy();

            if (!cert || Object.keys(cert).length === 0) {
              return finish({
                valid: false,
                errorCode: "NO_CERTIFICATE",
                reason: `Server at '${hostname}:${port}' did not present a peer certificate.`
              });
            }

            const validFromDate = new Date(cert.valid_from);
            const validToDate = new Date(cert.valid_to);
            const now = Date.now();
            const daysRemaining = Math.floor(
              (validToDate.getTime() - now) / (1000 * 60 * 60 * 24)
            );
            const isExpired = now > validToDate.getTime();

            // Extract SANs (Subject Alternative Names)
            const sans: string[] = [];
            if (cert.subjectaltname) {
              for (const part of cert.subjectaltname.split(",")) {
                const trimmed = part.trim();
                if (trimmed.startsWith("DNS:")) {
                  sans.push(trimmed.substring(4));
                } else if (trimmed.startsWith("IP Address:")) {
                  sans.push(trimmed.substring(11));
                } else if (trimmed) {
                  sans.push(trimmed);
                }
              }
            }

            // Charge Pay-Per-Event only on completed inspection
            try {
              if (!input.skipCharge && Actor.isAtHome()) {
                await Actor.charge({ eventName: "ssl-inspection" });
              }
            } catch (chargeErr) {
              console.error("Failed to record Actor.charge for ssl-inspection:", chargeErr);
            }

            const subject = formatField(cert.subject?.CN || cert.subject);
            const issuer = formatField(cert.issuer?.O || cert.issuer?.CN || cert.issuer);

            const result: SslInspectionResult = {
              valid: true,
              hostname,
              port,
              authorized,
              authorizationError: authError,
              subject,
              issuer,
              validFrom: validFromDate.toISOString(),
              validTo: validToDate.toISOString(),
              daysUntilExpiration: daysRemaining,
              isExpired,
              sans,
              protocol,
              cipher,
              serialNumber: cert.serialNumber,
              fingerprint256: cert.fingerprint256
            };

            if (input.verbose) {
              result.rawCertificate = cert;
            }

            return finish(result);
          } catch (err: any) {
            socket.destroy();
            return finish({
              valid: false,
              errorCode: "TLS_PARSE_ERROR",
              reason: `Error extracting TLS certificate: ${err.message || String(err)}`
            });
          }
        }
      );

      socket.on("error", (err: any) => {
        socket.destroy();
        finish({
          valid: false,
          errorCode: err.code || "TLS_CONNECTION_ERROR",
          reason: `Connection error during TLS handshake with '${hostname}:${port}': ${err.message || String(err)}`
        });
      });

      socket.on("timeout", () => {
        socket.destroy();
        finish({
          valid: false,
          errorCode: "TLS_TIMEOUT",
          reason: `Socket timed out while connecting to '${hostname}:${port}'.`
        });
      });
    } catch (err: any) {
      finish({
        valid: false,
        errorCode: "TLS_INITIALIZATION_ERROR",
        reason: `Failed to initiate TLS connection: ${err.message || String(err)}`
      });
    }
  });
}
