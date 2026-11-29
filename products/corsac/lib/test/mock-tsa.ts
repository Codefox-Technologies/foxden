import "reflect-metadata"; // @peculiar/x509 (tsyringe) needs a Reflect polyfill loaded first
import { createHash, randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import * as x509 from "@peculiar/x509";
import * as asn1js from "asn1js";
import * as pkijs from "pkijs";
import "../seal/pkijs-engine";

/**
 * In-process mock RFC 3161 TSA (test only) — the ONLY TST source in any
 * test; no external network ever. It mirrors the real TSA contract
 * closely enough for the §12.2 verification list: TimeStampReq in,
 * TimeStampResp out, TSTInfo signed as CMS SignedData (eContent
 * id-ct-TSTInfo) by a self-signed cert with EKU id-kp-timeStamping
 * (critical) and an ESSCertIDv2 signing-certificate-v2 signed attribute
 * (RFC 5816).
 */

const OID_ID_SIGNED_DATA = "1.2.840.113549.1.7.2";
const OID_ID_CT_TSTINFO = "1.2.840.113549.1.9.16.1.4";
const OID_CONTENT_TYPE = "1.2.840.113549.1.9.3";
const OID_MESSAGE_DIGEST = "1.2.840.113549.1.9.4";
const OID_SIGNING_CERTIFICATE_V2 = "1.2.840.113549.1.9.16.2.47";
const OID_ID_KP_TIMESTAMPING = "1.3.6.1.5.5.7.3.8";

/** Fixed mock policy OID (any TSAPolicyId works; tests never assert it). */
const MOCK_POLICY_OID = "1.3.6.1.4.1.99999.3161.1";

type TsaIdentity = {
  certificatePem: string;
  certDer: Buffer;
  certificate: pkijs.Certificate;
  privateKey: CryptoKey;
};

/** base64(SHA-256(SPKI DER)) — the pin format lib/seal/tsa.ts compares against. */
function spkiPinOf(cert: pkijs.Certificate): string {
  return createHash("sha256")
    .update(Buffer.from(cert.subjectPublicKeyInfo.toSchema().toBER(false)))
    .digest("base64");
}

/** Lazily generated once per process — keygen is the only slow part. */
let identityPromise: Promise<TsaIdentity> | undefined;

function ensureTsaIdentity(): Promise<TsaIdentity> {
  identityPromise ??= generateTsaIdentity();
  return identityPromise;
}

async function generateTsaIdentity(): Promise<TsaIdentity> {
  const alg = {
    name: "RSASSA-PKCS1-v1_5",
    hash: "SHA-256",
    publicExponent: new Uint8Array([1, 0, 1]),
    modulusLength: 2048, // mock-only identity; small keeps tests fast
  };
  const keys = (await crypto.subtle.generateKey(alg, true, ["sign", "verify"])) as CryptoKeyPair;
  const serial = randomBytes(16);
  serial[0]! &= 0x7f; // keep the serial positive
  const notBefore = new Date();
  const notAfter = new Date(notBefore);
  notAfter.setFullYear(notAfter.getFullYear() + 1);
  const cert = await x509.X509CertificateGenerator.createSelfSigned({
    serialNumber: serial.toString("hex"),
    name: [{ CN: ["Corsac Mock TSA"] }],
    notBefore,
    notAfter,
    signingAlgorithm: alg,
    keys,
    extensions: [
      // RFC 3161 §2.3: exactly one EKU, id-kp-timeStamping, critical.
      new x509.ExtendedKeyUsageExtension([OID_ID_KP_TIMESTAMPING], true),
      new x509.KeyUsagesExtension(x509.KeyUsageFlags.digitalSignature, true),
    ],
  });
  const certDer = Buffer.from(cert.rawData);
  return {
    certificatePem: cert.toString("pem"),
    certDer,
    certificate: pkijs.Certificate.fromBER(new Uint8Array(certDer)),
    privateKey: keys.privateKey,
  };
}

/** Copy into an exactly-sized ArrayBuffer (asn1js wants ArrayBuffer). */
function toArrayBuffer(bytes: Buffer): ArrayBuffer {
  return new Uint8Array(bytes).buffer;
}

let serialCounter = 1;

async function buildResponse(
  body: Buffer,
  identity: TsaIdentity,
  opts: { breakImprint?: boolean; status?: number },
): Promise<Buffer> {
  const asn1 = asn1js.fromBER(toArrayBuffer(body));
  if (asn1.offset === -1) throw new Error("malformed TimeStampReq");
  const req = new pkijs.TimeStampReq({ schema: asn1.result });

  const status = new pkijs.PKIStatusInfo({ status: opts.status ?? pkijs.PKIStatus.granted });
  if (
    status.status !== pkijs.PKIStatus.granted &&
    status.status !== pkijs.PKIStatus.grantedWithMods
  ) {
    // Non-granted responses carry no token (RFC 3161 §2.4.2).
    const resp = new pkijs.TimeStampResp({ status });
    return Buffer.from(resp.toSchema().toBER(false));
  }

  // Echo the imprint — or corrupt its first digest byte under breakImprint.
  const digest = Buffer.from(req.messageImprint.hashedMessage.valueBlock.valueHexView);
  if (opts.breakImprint) digest[0]! ^= 0xff;
  const messageImprint = new pkijs.MessageImprint({
    hashAlgorithm: req.messageImprint.hashAlgorithm,
    hashedMessage: new asn1js.OctetString({ valueHex: toArrayBuffer(digest) }),
  });

  const tstInfo = new pkijs.TSTInfo({
    version: 1,
    policy: MOCK_POLICY_OID,
    messageImprint,
    serialNumber: new asn1js.Integer({ value: serialCounter++ }),
    genTime: new Date(),
    ...(req.nonce ? { nonce: req.nonce } : {}),
  });
  const tstInfoDer = Buffer.from(tstInfo.toSchema().toBER(false));

  // SigningCertificateV2 ::= SEQUENCE { certs SEQUENCE OF ESSCertIDv2 };
  // ESSCertIDv2 with hashAlgorithm omitted (RFC 5035 DEFAULT sha256) and
  // issuerSerial omitted — certHash is the only element (as signer.ts).
  const certHash = createHash("sha256").update(identity.certDer).digest();
  const essCertIdV2 = new asn1js.Sequence({
    value: [new asn1js.OctetString({ valueHex: toArrayBuffer(certHash) })],
  });
  const signingCertV2 = new asn1js.Sequence({
    value: [new asn1js.Sequence({ value: [essCertIdV2] })],
  });

  // eContent assigned AFTER construction: the constructor re-chunks a
  // primitive OCTET STRING into a constructed one, which DER forbids and
  // pkijs's own SignedData.verify cannot read back (empty valueHexView).
  const encapContentInfo = new pkijs.EncapsulatedContentInfo({
    eContentType: OID_ID_CT_TSTINFO,
  });
  encapContentInfo.eContent = new asn1js.OctetString({ valueHex: toArrayBuffer(tstInfoDer) });

  const signedData = new pkijs.SignedData({
    version: 3,
    encapContentInfo,
    ...(req.certReq ? { certificates: [identity.certificate] } : {}),
    signerInfos: [
      new pkijs.SignerInfo({
        version: 1,
        sid: new pkijs.IssuerAndSerialNumber({
          issuer: identity.certificate.issuer,
          serialNumber: identity.certificate.serialNumber,
        }),
        signedAttrs: new pkijs.SignedAndUnsignedAttributes({
          type: 0, // [0] IMPLICIT — signed attributes
          attributes: [
            new pkijs.Attribute({
              type: OID_CONTENT_TYPE,
              values: [new asn1js.ObjectIdentifier({ value: OID_ID_CT_TSTINFO })],
            }),
            new pkijs.Attribute({
              type: OID_MESSAGE_DIGEST,
              values: [
                new asn1js.OctetString({
                  valueHex: toArrayBuffer(createHash("sha256").update(tstInfoDer).digest()),
                }),
              ],
            }),
            new pkijs.Attribute({
              type: OID_SIGNING_CERTIFICATE_V2,
              values: [signingCertV2],
            }),
          ],
        }),
      }),
    ],
  });
  await signedData.sign(identity.privateKey, 0, "SHA-256");

  const token = new pkijs.ContentInfo({
    contentType: OID_ID_SIGNED_DATA,
    content: signedData.toSchema(true),
  });
  const resp = new pkijs.TimeStampResp({
    status,
    timeStampToken: new pkijs.ContentInfo({ schema: token.toSchema() }),
  });
  return Buffer.from(resp.toSchema().toBER(false));
}

function readBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

/**
 * Start the mock TSA on an ephemeral localhost port. `breakImprint`
 * corrupts the echoed messageImprint (the TST still signs cleanly — only
 * the imprint check fails); `status` overrides the PKIStatus (default
 * granted; non-granted responses omit the token).
 */
export async function startMockTsa(opts?: {
  breakImprint?: boolean;
  status?: number;
}): Promise<{
  url: string;
  close(): Promise<void>;
  /** `spkiPin` is what a test feeds to TSA_SPKI_PINS / `requestTimestamp`'s opts. */
  cert: { certificatePem: string; spkiPin: string };
}> {
  const identity = await ensureTsaIdentity();

  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    if (req.method !== "POST" || req.headers["content-type"] !== "application/timestamp-query") {
      res.writeHead(400).end("expected POST application/timestamp-query");
      return;
    }
    const body = await readBody(req);
    const reply = await buildResponse(body, identity, opts ?? {});
    res.writeHead(200, { "Content-Type": "application/timestamp-reply" }).end(reply);
  };

  const server = createServer((req, res) => {
    handle(req, res).catch((e: unknown) => {
      res.writeHead(500).end(e instanceof Error ? e.message : String(e));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${port}/`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
    cert: {
      certificatePem: identity.certificatePem,
      spkiPin: spkiPinOf(identity.certificate),
    },
  };
}
