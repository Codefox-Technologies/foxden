/**
 * Who signed a foxden release, checked with nothing installed. A release's SHA256SUMS is signed by the release workflow
 * with a certificate Sigstore's authority (Fulcio) gives out for ten minutes: it names the workflow, so the certificate
 * is the identity. Checked here: the signature over the bytes, the certificate up to Fulcio's pinned root, the workflow it
 * names, and that GitHub Actions vouched for it. Not checked: Sigstore's public log of when it was signed, which is
 * `cosign`'s to ask; `foxden update` runs cosign as well wherever it is installed.
 */
import { verify, X509Certificate } from "node:crypto";

/** `fulcio_v1.crt.pem` and `fulcio_intermediate_v1.crt.pem` from Sigstore's trust root, both valid to. */
const FULCIO_ROOT = `-----BEGIN CERTIFICATE-----
MIIB9zCCAXygAwIBAgIUALZNAPFdxHPwjeDloDwyYChAO/4wCgYIKoZIzj0EAwMw
KjEVMBMGA1UEChMMc2lnc3RvcmUuZGV2MREwDwYDVQQDEwhzaWdzdG9yZTAeFw0y
MTEwMDcxMzU2NTlaFw0zMTEwMDUxMzU2NThaMCoxFTATBgNVBAoTDHNpZ3N0b3Jl
LmRldjERMA8GA1UEAxMIc2lnc3RvcmUwdjAQBgcqhkjOPQIBBgUrgQQAIgNiAAT7
XeFT4rb3PQGwS4IajtLk3/OlnpgangaBclYpsYBr5i+4ynB07ceb3LP0OIOZdxex
X69c5iVuyJRQ+Hz05yi+UF3uBWAlHpiS5sh0+H2GHE7SXrk1EC5m1Tr19L9gg92j
YzBhMA4GA1UdDwEB/wQEAwIBBjAPBgNVHRMBAf8EBTADAQH/MB0GA1UdDgQWBBRY
wB5fkUWlZql6zJChkyLQKsXF+jAfBgNVHSMEGDAWgBRYwB5fkUWlZql6zJChkyLQ
KsXF+jAKBggqhkjOPQQDAwNpADBmAjEAj1nHeXZp+13NWBNa+EDsDP8G1WWg1tCM
WP/WHPqpaVo0jhsweNFZgSs0eE7wYI4qAjEA2WB9ot98sIkoF3vZYdd3/VtWB5b9
TNMea7Ix/stJ5TfcLLeABLE4BNJOsQ4vnBHJ
-----END CERTIFICATE-----`;
const FULCIO_INTERMEDIATE = `-----BEGIN CERTIFICATE-----
MIICGjCCAaGgAwIBAgIUALnViVfnU0brJasmRkHrn/UnfaQwCgYIKoZIzj0EAwMw
KjEVMBMGA1UEChMMc2lnc3RvcmUuZGV2MREwDwYDVQQDEwhzaWdzdG9yZTAeFw0y
MjA0MTMyMDA2MTVaFw0zMTEwMDUxMzU2NThaMDcxFTATBgNVBAoTDHNpZ3N0b3Jl
LmRldjEeMBwGA1UEAxMVc2lnc3RvcmUtaW50ZXJtZWRpYXRlMHYwEAYHKoZIzj0C
AQYFK4EEACIDYgAE8RVS/ysH+NOvuDZyPIZtilgUF9NlarYpAd9HP1vBBH1U5CV7
7LSS7s0ZiH4nE7Hv7ptS6LvvR/STk798LVgMzLlJ4HeIfF3tHSaexLcYpSASr1kS
0N/RgBJz/9jWCiXno3sweTAOBgNVHQ8BAf8EBAMCAQYwEwYDVR0lBAwwCgYIKwYB
BQUHAwMwEgYDVR0TAQH/BAgwBgEB/wIBADAdBgNVHQ4EFgQU39Ppz1YkEZb5qNjp
KFWixi4YZD8wHwYDVR0jBBgwFoAUWMAeX5FFpWapesyQoZMi0CrFxfowCgYIKoZI
zj0EAwMDZwAwZAIwPCsQK4DYiZYDPIaDi5HFKnfxXx6ASSVmERfsynYBiX2X6SJR
nZU84/9DZdnFvvxmAjBOt6QpBlc4J/0DxvkTCqpclvziL6BCCPnjdlIB3Pu3BxsP
mygUY7Ii2zbdCdliiow=
-----END CERTIFICATE-----`;

/** The files of one release, as downloaded: `SHA256SUMS`, its `.sig` and its `.pem`. */
export interface SignedSums {
  sums: string;
  signature: string;
  certificate: string;
}

export interface Signer {
  /** What the certificate's name must match: the release workflow, on main. */
  identity: RegExp;
  /** Who vouched for that workflow. */
  issuer: string;
}

/** Null when `signed` was signed by `signer`; otherwise what is wrong with it. */
export function signatureProblem(signed: SignedSums, signer: Signer): string | null {
  try {
    const pem = signed.certificate.includes("BEGIN CERTIFICATE") ? signed.certificate : Buffer.from(signed.certificate, "base64").toString("utf8");
    const leaf = new X509Certificate(pem);
    const root = new X509Certificate(FULCIO_ROOT);
    const intermediate = new X509Certificate(FULCIO_INTERMEDIATE);
    if (!intermediate.verify(root.publicKey) || !leaf.checkIssued(intermediate) || !leaf.verify(intermediate.publicKey)) {
      return "the certificate was not given out by Sigstore";
    }
    const names = (leaf.subjectAltName ?? "").split(", ").filter((n) => n.startsWith("URI:")).map((n) => n.slice("URI:".length));
    if (names.length !== 1 || !signer.identity.test(names[0]!)) return "it was signed by something other than Codefox's release workflow";
    // The issuer is an extension of the certificate Node does not name, and nothing else in one holds this address.
    if (!leaf.raw.includes(Buffer.from(signer.issuer))) return "the certificate does not come from a GitHub workflow";
    if (!verify("sha256", Buffer.from(signed.sums), leaf.publicKey, Buffer.from(signed.signature, "base64"))) return "the signature does not match the files";
    return null;
  } catch {
    return "the signature could not be read";
  }
}
