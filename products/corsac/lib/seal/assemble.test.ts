import "reflect-metadata"; // @peculiar/x509 (tsyringe) needs a Reflect polyfill loaded first
import { createHash, randomBytes } from "node:crypto";
import * as x509 from "@peculiar/x509";
import * as asn1js from "asn1js";
import * as pkijs from "pkijs";
import { PDFDocument } from "@cantoo/pdf-lib";
import { beforeAll, describe, expect, it } from "vitest";
import { CadesSigner } from "./signer";
import { sealPdf } from "./assemble";

/**
 * Seal round-trip (spec §12.2, seal half): seal a real pdf-lib document
 * with a throwaway RSA-3072 cert, reopen the bytes, and verify the CMS
 * with pkijs — assertions run against the real DER, no mocks. The §6
 * crypto profile is non-negotiable (PAdES B-B): ETSI.CAdES.detached,
 * signing-certificate-v2, NO CMS signingTime (time lives only in /M).
 */

const OID_CONTENT_TYPE = "1.2.840.113549.1.9.3";
const OID_MESSAGE_DIGEST = "1.2.840.113549.1.9.4";
const OID_SIGNING_TIME = "1.2.840.113549.1.9.5";
const OID_SIGNING_CERTIFICATE_V2 = "1.2.840.113549.1.9.16.2.47";
const OID_ID_DATA = "1.2.840.113549.1.7.1";
const OID_ID_SIGNED_DATA = "1.2.840.113549.1.7.2";

const SIGNING_TIME = new Date("2026-08-17T12:34:56Z");

let certDer: Buffer;
let sealed: Buffer;

/** [offset1, length1, offset2, length2] of the one signature's ByteRange. */
function byteRangeOf(pdf: Buffer): [number, number, number, number] {
  const m = /\/ByteRange \[(\d+) (\d+) (\d+) (\d+)\]/.exec(pdf.toString("latin1"));
  if (!m) throw new Error("no computed /ByteRange in sealed output");
  return [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
}

/** The bytes the signature covers: both ByteRange segments, concatenated. */
function coveredBytes(pdf: Buffer): Buffer {
  const [o1, l1, o2, l2] = byteRangeOf(pdf);
  return Buffer.concat([pdf.subarray(o1, o1 + l1), pdf.subarray(o2, o2 + l2)]);
}

/** Parse the /Contents hex (zero-padded; BER parsing ignores the tail). */
function signedDataOf(pdf: Buffer): pkijs.SignedData {
  const [o1, l1, o2] = byteRangeOf(pdf);
  const hex = pdf.subarray(o1 + l1 + 1, o2 - 1).toString("latin1");
  const contentInfo = pkijs.ContentInfo.fromBER(Buffer.from(hex, "hex"));
  expect(contentInfo.contentType).toBe(OID_ID_SIGNED_DATA);
  return new pkijs.SignedData({ schema: contentInfo.content });
}

/** pkijs throws on tampered content; the round-trip only asks yes/no. */
async function verifies(pdf: Buffer): Promise<boolean> {
  try {
    const data = new Uint8Array(coveredBytes(pdf)).buffer;
    return await signedDataOf(pdf).verify({ signer: 0, data });
  } catch {
    return false;
  }
}

function signedAttrsOf(pdf: Buffer): pkijs.SignedAndUnsignedAttributes {
  const attrs = signedDataOf(pdf).signerInfos[0]?.signedAttrs;
  if (!attrs) throw new Error("no signed attributes in CMS");
  return attrs;
}

beforeAll(async () => {
  // Throwaway self-signed RSA-3072 seal cert — same keygen shape as
  // lib/seal/certs.ts, minus the env()/DB wiring.
  const alg = {
    name: "RSASSA-PKCS1-v1_5",
    hash: "SHA-256",
    publicExponent: new Uint8Array([1, 0, 1]),
    modulusLength: 3072,
  };
  const keys = (await crypto.subtle.generateKey(alg, true, ["sign", "verify"])) as CryptoKeyPair;
  const serial = randomBytes(16);
  serial[0]! &= 0x7f;
  const notBefore = new Date();
  const notAfter = new Date(notBefore);
  notAfter.setFullYear(notAfter.getFullYear() + 1);
  const cert = await x509.X509CertificateGenerator.createSelfSigned({
    serialNumber: serial.toString("hex"),
    name: [{ CN: ["Test Org via Corsac Sign"] }],
    notBefore,
    notAfter,
    signingAlgorithm: alg,
    keys,
    extensions: [
      new x509.KeyUsagesExtension(
        x509.KeyUsageFlags.digitalSignature | x509.KeyUsageFlags.nonRepudiation,
        true,
      ),
    ],
  });
  certDer = Buffer.from(cert.rawData);
  const pkcs8 = await crypto.subtle.exportKey("pkcs8", keys.privateKey);
  const signer = new CadesSigner({
    certificatePem: cert.toString("pem"),
    privateKeyPem: x509.PemConverter.encode(pkcs8, "PRIVATE KEY"),
  });

  const doc = await PDFDocument.create();
  doc.addPage([612, 792]).drawText("Stamped document body", { x: 50, y: 700, size: 14 });
  const input = Buffer.from(await doc.save({ useObjectStreams: false }));

  sealed = await sealPdf(input, signer, { signingTime: SIGNING_TIME });
}, 60_000);

describe("sealPdf round-trip", () => {
  it("produces a CMS that verifies over the ByteRange bytes", async () => {
    expect(await verifies(sealed)).toBe(true);
  });

  it("fails verification after flipping one byte inside the ByteRange", async () => {
    const tampered = Buffer.from(sealed);
    tampered[100]! ^= 0xff; // inside the first ByteRange segment
    expect(await verifies(tampered)).toBe(false);
  });

  it("is a detached SignedData over id-data (no eContent)", () => {
    const signedData = signedDataOf(sealed);
    expect(signedData.encapContentInfo.eContentType).toBe(OID_ID_DATA);
    expect(signedData.encapContentInfo.eContent).toBeUndefined();
  });

  it("carries signing-certificate-v2 whose certHash is SHA-256 of the signer cert", () => {
    const attr = signedAttrsOf(sealed).attributes.find(
      (a) => a.type === OID_SIGNING_CERTIFICATE_V2,
    );
    expect(attr).toBeDefined();
    // SigningCertificateV2 → certs SEQUENCE OF ESSCertIDv2 → ESSCertIDv2
    const signingCertV2 = attr!.values[0] as asn1js.Sequence;
    const certs = signingCertV2.valueBlock.value[0] as asn1js.Sequence;
    const essCertIdV2 = certs.valueBlock.value[0] as asn1js.Sequence;
    // hashAlgorithm omitted (RFC 5035 DEFAULT sha256) and issuerSerial
    // omitted (OPTIONAL): certHash is the only element.
    expect(essCertIdV2.valueBlock.value).toHaveLength(1);
    const certHash = essCertIdV2.valueBlock.value[0] as asn1js.OctetString;
    expect(Buffer.from(certHash.valueBlock.valueHexView)).toEqual(
      createHash("sha256").update(certDer).digest(),
    );
  });

  it("carries NO CMS signingTime attribute — exactly the three §6 signed attrs", () => {
    const types = signedAttrsOf(sealed).attributes.map((a) => a.type);
    expect(types).not.toContain(OID_SIGNING_TIME);
    expect([...types].sort()).toEqual([
      OID_SIGNING_CERTIFICATE_V2,
      OID_CONTENT_TYPE,
      OID_MESSAGE_DIGEST,
    ]);
  });

  it("writes /SubFilter /ETSI.CAdES.detached in the signature dictionary", () => {
    expect(sealed.toString("latin1")).toContain("/SubFilter /ETSI.CAdES.detached");
  });

  it("writes /M equal to opts.signingTime (to the minute)", () => {
    const p = (n: number, w = 2) => String(n).padStart(w, "0");
    const t = SIGNING_TIME;
    const toTheMinute = `/M (D:${p(t.getUTCFullYear(), 4)}${p(t.getUTCMonth() + 1)}${p(
      t.getUTCDate(),
    )}${p(t.getUTCHours())}${p(t.getUTCMinutes())}`;
    expect(sealed.toString("latin1")).toContain(toTheMinute);
  });
});
