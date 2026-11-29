import { createHash, randomBytes } from "node:crypto";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import { type LookupFn, resolveOutboundAddresses } from "@codefox/shared/net/outbound.ts";
import * as asn1js from "asn1js";
import * as pkijs from "pkijs";
import "./pkijs-engine";

/**
 * RFC 3161 TSP client (spec §6 step 8). The client VERIFIES every TSA
 * response before returning — status granted, nonce echo, and the full
 * §12.2 token check list (TST signature, messageImprint, TSA cert EKU
 * id-kp-timeStamping, ESSCertID per RFC 5816) — never trust a TSA
 * blindly. `verifyTimestampToken` is also the upload-verify entry point.
 *
 * SPKI pinning (TSA_SPKI_PINS) applies to OUR OUTBOUND requests only —
 * `requestFromOne` passes the pins down, nothing else does. Pinning the
 * general verifier would make Corsac reject third-party PDFs carrying
 * perfectly good timestamps from authorities we simply do not use, which is
 * the opposite of what a verifier is for.
 */

const OID_SHA256 = "2.16.840.1.101.3.4.2.1";
const OID_ID_DATA = "1.2.840.113549.1.7.1";
const OID_ID_SIGNED_DATA = "1.2.840.113549.1.7.2";
const OID_ID_CT_TSTINFO = "1.2.840.113549.1.9.16.1.4";
const OID_SIGNING_CERTIFICATE = "1.2.840.113549.1.9.16.2.12";
const OID_SIGNING_CERTIFICATE_V2 = "1.2.840.113549.1.9.16.2.47";
const OID_EXT_KEY_USAGE = "2.5.29.37";
const OID_ID_KP_TIMESTAMPING = "1.3.6.1.5.5.7.3.8";

/** ESSCertID(v2) hash OIDs we can recompute locally. */
const HASH_OID_TO_NODE: Record<string, string> = {
  "1.3.14.3.2.26": "sha1",
  [OID_SHA256]: "sha256",
  "2.16.840.1.101.3.4.2.2": "sha384",
  "2.16.840.1.101.3.4.2.3": "sha512",
};

export class TsaError extends Error {
  constructor(
    msg: string,
    public url: string,
  ) {
    super(msg);
    this.name = "TsaError";
  }
}

/** Copy into an exactly-sized ArrayBuffer (asn1js wants ArrayBuffer). */
function toArrayBuffer(bytes: Buffer): ArrayBuffer {
  return new Uint8Array(bytes).buffer;
}

function errorMessage(e: unknown): string {
  if (!(e instanceof Error)) return String(e);
  return e.cause instanceof Error ? `${e.message}: ${e.cause.message}` : e.message;
}

/**
 * Global throttle: ≥1s between outbound TSA calls, process-wide. The
 * seal worker is the only production caller and calls sequentially, so a
 * simple gate suffices.
 */
const MIN_CALL_INTERVAL_MS = 1_000;
let lastCallAt = 0;

async function throttleGate(): Promise<void> {
  const wait = lastCallAt + MIN_CALL_INTERVAL_MS - Date.now();
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
  lastCallAt = Date.now();
}

/** Parsed token internals shared by the client and the verifier. */
function parseToken(tst: Buffer): { signedData: pkijs.SignedData; tstInfo: pkijs.TSTInfo } {
  const contentInfo = pkijs.ContentInfo.fromBER(new Uint8Array(tst));
  if (contentInfo.contentType !== OID_ID_SIGNED_DATA) {
    throw new Error(`token is not id-signedData (${contentInfo.contentType})`);
  }
  const signedData = new pkijs.SignedData({ schema: contentInfo.content });
  if (signedData.encapContentInfo.eContentType !== OID_ID_CT_TSTINFO) {
    throw new Error(`eContentType is not id-ct-TSTInfo (${signedData.encapContentInfo.eContentType})`);
  }
  const eContent = signedData.encapContentInfo.eContent;
  if (!eContent) throw new Error("token has no eContent");
  const tstInfo = pkijs.TSTInfo.fromBER(octetStringBytes(eContent));
  return { signedData, tstInfo };
}

/** OCTET STRING contents (exact-sized copy), concatenating constructed segments if any. */
function octetStringBytes(o: asn1js.OctetString): Uint8Array<ArrayBuffer> {
  if (o.valueBlock.isConstructed) {
    return new Uint8Array(
      Buffer.concat(
        o.valueBlock.value.map((s) => (s as asn1js.OctetString).valueBlock.valueHexView),
      ),
    );
  }
  return new Uint8Array(o.valueBlock.valueHexView);
}

/** The signer's certificate from a CMS, matched by IssuerAndSerialNumber (also used by upload verify). */
export function findSignerCert(signedData: pkijs.SignedData): pkijs.Certificate | undefined {
  const sid = signedData.signerInfos[0]?.sid;
  if (!(sid instanceof pkijs.IssuerAndSerialNumber)) return undefined;
  const certs = (signedData.certificates ?? []).filter(
    (c): c is pkijs.Certificate => c instanceof pkijs.Certificate,
  );
  return certs.find(
    (c) =>
      c.issuer.isEqual(sid.issuer) &&
      Buffer.from(c.serialNumber.valueBlock.valueHexView).equals(
        Buffer.from(sid.serialNumber.valueBlock.valueHexView),
      ),
  );
}

/**
 * base64(SHA-256(SubjectPublicKeyInfo DER)) — the HPKP-style pin. The public
 * key rather than the whole certificate, so a TSA reissuing the same key with
 * new validity dates (routine) does not break pinning, while a different key
 * (the attack) does.
 */
export function spkiPin(cert: pkijs.Certificate): string {
  const der = Buffer.from(cert.subjectPublicKeyInfo.toSchema().toBER(false));
  return createHash("sha256").update(der).digest("base64");
}

/**
 * Trust-anchor pin: SOME certificate in the token must have a pinned key.
 *
 * The whole chain, not just the signer, because a TSA is free to reissue its
 * leaf whenever it likes — pinning the issuer that outlives those reissues is
 * the configuration an operator can actually maintain. Either works; whichever
 * one is pinned has to be in the token.
 *
 * This closes the gap the EKU and ESSCertID checks cannot: both are satisfied
 * by a certificate an attacker minted themselves, so on an http TSA they prove
 * the token is well-formed, not that the authority issued it.
 */
function checkSpkiPin(
  signedData: pkijs.SignedData,
  signer: pkijs.Certificate,
  pins: string[],
  failures: string[],
): void {
  const chain = (signedData.certificates ?? []).filter(
    (c): c is pkijs.Certificate => c instanceof pkijs.Certificate,
  );
  const present = new Set([signer, ...chain].map(spkiPin));
  if (!pins.some((p) => present.has(p))) {
    failures.push(
      `tsa-pin: no certificate in the token matches a pinned TSA key (saw ${[...present].join(", ")})`,
    );
  }
}

/** §12.2 check: EKU id-kp-timeStamping, critical (RFC 3161 §2.3). */
function checkEku(cert: pkijs.Certificate, failures: string[]): void {
  const ext = cert.extensions?.find((e) => e.extnID === OID_EXT_KEY_USAGE);
  if (!ext) {
    failures.push("tsa-eku: certificate has no ExtendedKeyUsage extension");
    return;
  }
  const parsed = asn1js.fromBER(ext.extnValue.valueBlock.valueHexView);
  if (parsed.offset === -1) {
    failures.push("tsa-eku: malformed ExtendedKeyUsage extension");
    return;
  }
  const eku = new pkijs.ExtKeyUsage({ schema: parsed.result });
  if (!eku.keyPurposes.includes(OID_ID_KP_TIMESTAMPING)) {
    failures.push("tsa-eku: id-kp-timeStamping missing from ExtendedKeyUsage");
  } else if (!ext.critical) {
    failures.push("tsa-eku: ExtendedKeyUsage is not critical (RFC 3161 §2.3)");
  }
}

/** §12.2 check: signing-certificate(-v2) present and certHash matches. */
function checkEssCertId(
  signedData: pkijs.SignedData,
  cert: pkijs.Certificate,
  failures: string[],
): void {
  const attrs = signedData.signerInfos[0]?.signedAttrs?.attributes ?? [];
  const attr =
    attrs.find((a) => a.type === OID_SIGNING_CERTIFICATE_V2) ??
    attrs.find((a) => a.type === OID_SIGNING_CERTIFICATE);
  if (!attr) {
    failures.push("ess-cert-id: no signing-certificate attribute (RFC 5816)");
    return;
  }
  try {
    // SigningCertificate(V2) → certs SEQUENCE OF ESSCertID(v2) → first.
    const signingCert = attr.values[0] as asn1js.Sequence;
    const certsSeq = signingCert.valueBlock.value[0] as asn1js.Sequence;
    const essCertId = certsSeq.valueBlock.value[0] as asn1js.Sequence;
    const elements = essCertId.valueBlock.value;
    // ESSCertIDv2 may open with an explicit AlgorithmIdentifier; ESSCertID
    // (v1) is always SHA-1; the v2 default (omitted) is SHA-256.
    let hashName = attr.type === OID_SIGNING_CERTIFICATE ? "sha1" : "sha256";
    let certHashElement = elements[0];
    if (elements[0] instanceof asn1js.Sequence) {
      const oid = (elements[0].valueBlock.value[0] as asn1js.ObjectIdentifier).valueBlock.toString();
      const mapped = HASH_OID_TO_NODE[oid];
      if (!mapped) {
        failures.push(`ess-cert-id: unsupported hash algorithm ${oid}`);
        return;
      }
      hashName = mapped;
      certHashElement = elements[1];
    }
    if (!(certHashElement instanceof asn1js.OctetString)) {
      failures.push("ess-cert-id: malformed ESSCertID (no certHash)");
      return;
    }
    const certDer = Buffer.from(cert.toSchema().toBER(false));
    const expected = createHash(hashName).update(certDer).digest();
    if (!Buffer.from(certHashElement.valueBlock.valueHexView).equals(expected)) {
      failures.push("ess-cert-id: certHash does not match the signer certificate");
    }
  } catch (e) {
    failures.push(`ess-cert-id: ${errorMessage(e)}`);
  }
}

/**
 * Run the §12.2 token checks: TST signature, messageImprint equals
 * `expectedDigest` (SHA-256), TSA cert EKU id-kp-timeStamping, ESSCertID.
 * Never throws — malformed tokens come back as `ok: false` with granular
 * `failures` (and genTime pinned to epoch when unreadable).
 *
 * `opts.spkiPins`, when non-empty, additionally requires the token to carry a
 * certificate with a pinned public key. Callers verifying FOREIGN documents
 * must not pass it — see the note at the top of this file.
 */
export async function verifyTimestampToken(
  tst: Buffer,
  expectedDigest: Buffer,
  opts: { spkiPins?: string[] } = {},
): Promise<{ ok: boolean; genTime: Date; failures: string[] }> {
  const failures: string[] = [];
  let genTime = new Date(0);
  try {
    const { signedData, tstInfo } = parseToken(tst);
    genTime = tstInfo.genTime;

    try {
      // pkijs's TSTInfo-aware verify insists on the timestamped PREIMAGE
      // (it rehashes it against messageImprint) — this verifier holds only
      // the digest, and the imprint comparison is done below. Pointing our
      // parsed copy's eContentType at id-data routes pkijs onto its plain
      // CMS path — exactly the RFC 3161 signature checks: message-digest
      // attr over the TSTInfo eContent, signature over the signed attrs.
      // (parseToken already asserted the real eContentType.)
      signedData.encapContentInfo.eContentType = OID_ID_DATA;
      const sigOk = await signedData.verify({ signer: 0 });
      if (!sigOk) failures.push("tst-signature: invalid");
    } catch (e) {
      failures.push(`tst-signature: ${errorMessage(e)}`);
    }

    const imprintAlg = tstInfo.messageImprint.hashAlgorithm.algorithmId;
    if (imprintAlg !== OID_SHA256) {
      failures.push(`message-imprint: hash algorithm is not SHA-256 (${imprintAlg})`);
    } else if (
      !Buffer.from(tstInfo.messageImprint.hashedMessage.valueBlock.valueHexView).equals(
        expectedDigest,
      )
    ) {
      failures.push("message-imprint: digest does not match the timestamped bytes");
    }

    const cert = findSignerCert(signedData);
    if (!cert) {
      failures.push("tsa-eku: signer certificate not present in the token");
    } else {
      checkEku(cert, failures);
      checkEssCertId(signedData, cert, failures);
      // Trust anchor. Unpinned (the default) this is exactly the old
      // behaviour, and the old caveat holds: EKU + ESSCertID are satisfied by
      // an attacker-minted certificate, so on a MITM'd http TSA they prove the
      // token is well-formed, not that the authority issued it, and the
      // independent CAdES validation is the only backstop. With pins
      // configured that hole is closed for our own outbound requests.
      if (opts.spkiPins?.length) checkSpkiPin(signedData, cert, opts.spkiPins, failures);
      // The stamped genTime must fall inside the signer cert's validity window
      // — a token dated outside the cert that signed it is not trustworthy.
      const notBefore = cert.notBefore.value;
      const notAfter = cert.notAfter.value;
      if (genTime < notBefore || genTime > notAfter) {
        failures.push("tsa-cert: genTime is outside the signer certificate's validity window");
      }
    }
  } catch (e) {
    failures.push(`parse: ${errorMessage(e)}`);
  }
  return { ok: failures.length === 0, genTime, failures };
}

/** DER INTEGER contents compare, ignoring leading-zero padding. */
function integerEquals(a: Uint8Array, b: Uint8Array): boolean {
  const strip = (v: Uint8Array) => {
    let i = 0;
    while (i < v.length - 1 && v[i] === 0) i++;
    return Buffer.from(v.subarray(i));
  };
  return strip(a).equals(strip(b));
}

/** A timestamp response is a few KB (the token and its chain); anything near this is hostile. */
const TSA_RESPONSE_MAX_BYTES = 1024 * 1024;

/**
 * POST the query to a TSA, dialing only an address the shared SSRF guard vetted. A TSA URL is whatever a Corsac
 * admin typed, so bare fetch() would let it reach the box's own network (its second DNS lookup also reopens
 * rebinding). A redirect is never followed: a 3xx comes back as a non-2xx status and fails the attempt, so no
 * hop can land anywhere the guard did not see. The body is binary, which the shared pinnedPost (utf-8 string)
 * cannot carry, so the request is made here against the vetted address.
 */
async function postToTsa(
  url: string,
  body: Buffer,
  timeoutMs: number,
  net: TsaNetOptions | undefined,
): Promise<{ status: number; body: Buffer }> {
  const addrs = await resolveOutboundAddresses(url, {
    subject: "TSA",
    // Plain http stays allowed: DigiCert's own default endpoint is http (the token is signed, so the
    // transport adds nothing a MITM could forge), but only to a publicly routable address.
    allowPrivate: net?.allowPrivate ?? process.env.NODE_ENV === "test",
    lookup: net?.lookup,
  });
  const target = new URL(url);
  const https = target.protocol === "https:";
  const hostname = target.hostname.replace(/^\[|\]$/g, "");
  return new Promise((resolve, reject) => {
    const req = (https ? httpsRequest : httpRequest)(
      {
        host: addrs[0]!.address,
        port: target.port ? Number(target.port) : https ? 443 : 80,
        path: `${target.pathname}${target.search}`,
        method: "POST",
        headers: { "Content-Type": "application/timestamp-query", "Content-Length": body.length, host: target.host },
        ...(https && isIP(hostname) === 0 ? { servername: hostname } : {}),
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("data", (c: Buffer) => {
          size += c.length;
          if (size > TSA_RESPONSE_MAX_BYTES) {
            req.destroy(new Error("TSA response too large"));
            return;
          }
          chunks.push(c);
        });
        res.on("error", reject);
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks) }));
      },
    );
    req.setTimeout(timeoutMs, () => req.destroy(new Error(`TSA request timed out after ${timeoutMs} ms`)));
    req.on("error", reject);
    req.end(body);
  });
}

/** Test seams for the outbound guard; production passes nothing. */
export interface TsaNetOptions {
  allowPrivate?: boolean;
  lookup?: LookupFn;
}

async function requestFromOne(
  digestSha256: Buffer,
  url: string,
  timeoutMs: number,
  spkiPins: string[],
  net?: TsaNetOptions,
): Promise<{ tst: Buffer; genTime: Date }> {
  const nonce = randomBytes(16);
  nonce[0] = (nonce[0]! & 0x7f) || 0x01; // positive, no leading-zero DER ambiguity
  const req = new pkijs.TimeStampReq({
    version: 1,
    messageImprint: new pkijs.MessageImprint({
      hashAlgorithm: new pkijs.AlgorithmIdentifier({ algorithmId: OID_SHA256 }),
      hashedMessage: new asn1js.OctetString({ valueHex: toArrayBuffer(digestSha256) }),
    }),
    certReq: true,
    nonce: new asn1js.Integer({ valueHex: toArrayBuffer(nonce) }),
  });

  await throttleGate();
  const res = await postToTsa(url, Buffer.from(req.toSchema().toBER(false)), timeoutMs, net);
  if (res.status < 200 || res.status >= 300) throw new Error(`http ${res.status}`);

  const respBytes = toArrayBuffer(res.body);
  const asn1 = asn1js.fromBER(respBytes);
  if (asn1.offset === -1) throw new Error("malformed TimeStampResp");
  const resp = new pkijs.TimeStampResp({ schema: asn1.result });

  const status = resp.status.status;
  if (status !== pkijs.PKIStatus.granted && status !== pkijs.PKIStatus.grantedWithMods) {
    const info = resp.status.statusStrings?.map((s) => s.valueBlock.value).join("; ");
    throw new Error(`TSA refused: status ${status}${info ? ` (${info})` : ""}`);
  }
  if (!resp.timeStampToken) throw new Error("granted response carries no timeStampToken");

  // Take the token's exact wire bytes — never re-encode what the TSA signed.
  const tokenBlock = (asn1.result as asn1js.Sequence).valueBlock.value[1];
  if (!tokenBlock) throw new Error("granted response carries no timeStampToken");
  const tst = Buffer.from(tokenBlock.valueBeforeDecodeView);

  const verdict = await verifyTimestampToken(tst, digestSha256, { spkiPins });
  if (!verdict.ok) {
    throw new Error(`token failed verification: ${verdict.failures.join("; ")}`);
  }
  const { tstInfo } = parseToken(tst);
  if (!tstInfo.nonce || !integerEquals(tstInfo.nonce.valueBlock.valueHexView, nonce)) {
    throw new Error("nonce echo mismatch");
  }
  return { tst, genTime: verdict.genTime };
}

/**
 * Request an RFC 3161 timestamp for `digestSha256`, trying `urls` in
 * order; the first TSA whose response VERIFIES wins. Throws `TsaError`
 * when every TSA fails (network, refusal, or verification).
 *
 * A pin failure joins the same `failures[]` as a refusal or a bad signature,
 * so a TSA that stops matching its pin is simply skipped and the next one is
 * tried — pinning degrades to failover rather than to an outage.
 *
 * `spkiPins` is supplied by the caller and defaults to none. It is NOT read
 * from the environment here: this module is verification logic that a unit
 * test can exercise without a configured instance, and the production pins
 * belong to the two outbound call sites in lib/seal/pipeline.ts — which is
 * also the precise scoping the pinning needs.
 */
export async function requestTimestamp(
  digestSha256: Buffer,
  urls: string[],
  opts?: { timeoutMs?: number; spkiPins?: string[]; net?: TsaNetOptions },
): Promise<{ tst: Buffer; tsaUrl: string; genTime: Date }> {
  if (urls.length === 0) throw new TsaError("no TSA urls configured", "");
  const timeoutMs = opts?.timeoutMs ?? 10_000;
  const spkiPins = opts?.spkiPins ?? [];
  const failures: string[] = [];
  for (const url of urls) {
    try {
      const { tst, genTime } = await requestFromOne(digestSha256, url, timeoutMs, spkiPins, opts?.net);
      return { tst, tsaUrl: url, genTime };
    } catch (e) {
      failures.push(`${url}: ${errorMessage(e)}`);
    }
  }
  throw new TsaError(`all TSAs failed: ${failures.join(" | ")}`, urls[urls.length - 1]!);
}
