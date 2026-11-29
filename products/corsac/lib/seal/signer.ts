import { createHash } from "node:crypto";
import { Signer } from "@signpdf/utils";
import * as asn1js from "asn1js";
import * as pkijs from "pkijs";
import "./pkijs-engine";

/**
 * Custom CAdES signer (spec §6): a PAdES B-B baseline CMS built with
 * pkijs. The non-negotiable profile — the EU DSS conformance fixture
 * validates it:
 *
 * - detached SignedData (id-data eContentType, no eContent);
 * - signed attrs: content-type, message-digest, signing-certificate-v2
 *   (RFC 5035, ESSCertIDv2 SHA-256) — and nothing else;
 * - NO CMS signingTime attribute — time lives only in the sig dict /M;
 * - RSASSA-PKCS1-v1_5 SHA-256; signer cert included in `certificates`.
 */

const OID_ID_DATA = "1.2.840.113549.1.7.1";
const OID_ID_SIGNED_DATA = "1.2.840.113549.1.7.2";
const OID_CONTENT_TYPE = "1.2.840.113549.1.9.3";
const OID_MESSAGE_DIGEST = "1.2.840.113549.1.9.4";
const OID_SIGNING_CERTIFICATE_V2 = "1.2.840.113549.1.9.16.2.47";

/**
 * The pluggable signing seam (spec §6.6): `sealPdf` takes any SealSigner,
 * so a KMS/cloud signer later implements this same one-method interface.
 * `data` is the ByteRange-covered bytes; the returned Buffer is CMS DER.
 */
export interface SealSigner {
  sign(data: Buffer, signingTime?: Date): Promise<Buffer>;
}

/** Exact-sized Uint8Array<ArrayBuffer> — what pkijs/WebCrypto accept. */
function pemToDer(pem: string): Uint8Array<ArrayBuffer> {
  return new Uint8Array(Buffer.from(pem.replace(/-----(?:BEGIN|END)[^-]+-----|\s/g, ""), "base64"));
}

/** Copy into an exactly-sized ArrayBuffer (asn1js wants ArrayBuffer). */
function toArrayBuffer(bytes: Buffer): ArrayBuffer {
  return new Uint8Array(bytes).buffer;
}

export class CadesSigner extends Signer implements SealSigner {
  constructor(private readonly cert: { certificatePem: string; privateKeyPem: string }) {
    super();
  }

  /** The library's signingTime is deliberately ignored: CMS carries none. */
  override async sign(data: Buffer, _signingTime?: Date): Promise<Buffer> {
    const certDer = pemToDer(this.cert.certificatePem);
    const certificate = pkijs.Certificate.fromBER(certDer);
    const privateKey = await crypto.subtle.importKey(
      "pkcs8",
      pemToDer(this.cert.privateKeyPem),
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["sign"],
    );

    // SigningCertificateV2 ::= SEQUENCE { certs SEQUENCE OF ESSCertIDv2 }
    // ESSCertIDv2 with hashAlgorithm omitted (RFC 5035 DEFAULT sha256)
    // and issuerSerial omitted (OPTIONAL): certHash is the only element.
    const certHash = createHash("sha256").update(certDer).digest();
    const essCertIdV2 = new asn1js.Sequence({
      value: [new asn1js.OctetString({ valueHex: toArrayBuffer(certHash) })],
    });
    const signingCertV2 = new asn1js.Sequence({
      value: [new asn1js.Sequence({ value: [essCertIdV2] })],
    });

    const messageDigest = createHash("sha256").update(data).digest();

    const signedData = new pkijs.SignedData({
      version: 1,
      encapContentInfo: new pkijs.EncapsulatedContentInfo({ eContentType: OID_ID_DATA }),
      certificates: [certificate],
      signerInfos: [
        new pkijs.SignerInfo({
          version: 1,
          sid: new pkijs.IssuerAndSerialNumber({
            issuer: certificate.issuer,
            serialNumber: certificate.serialNumber,
          }),
          signedAttrs: new pkijs.SignedAndUnsignedAttributes({
            type: 0, // [0] IMPLICIT — signed attributes
            attributes: [
              new pkijs.Attribute({
                type: OID_CONTENT_TYPE,
                values: [new asn1js.ObjectIdentifier({ value: OID_ID_DATA })],
              }),
              new pkijs.Attribute({
                type: OID_MESSAGE_DIGEST,
                values: [new asn1js.OctetString({ valueHex: toArrayBuffer(messageDigest) })],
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

    // With signedAttrs present pkijs signs their DER SET-OF encoding; the
    // document itself is bound through the message-digest attribute above.
    await signedData.sign(privateKey, 0, "SHA-256", new Uint8Array(data));

    const contentInfo = new pkijs.ContentInfo({
      contentType: OID_ID_SIGNED_DATA,
      content: signedData.toSchema(true),
    });
    return Buffer.from(contentInfo.toSchema().toBER(false));
  }
}
