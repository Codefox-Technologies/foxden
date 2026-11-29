import "reflect-metadata"; // @peculiar/x509 (tsyringe) needs a Reflect polyfill loaded first
import { createHash, randomBytes } from "node:crypto";
import * as x509 from "@peculiar/x509";
import * as pkijs from "pkijs";
import { PDFDocument } from "@cantoo/pdf-lib";
import { beforeAll, afterAll, describe, expect, it } from "vitest";
import { startMockTsa } from "../test/mock-tsa";
import { CadesSigner } from "./signer";
import { sealPdf } from "./assemble";
import { TsaError, requestTimestamp, verifyTimestampToken } from "./tsa";
import { appendDocTimeStamp } from "./doctimestamp";

/**
 * DocTimeStamp incremental appender (spec §6 step 8, §12.2): seal a real
 * document, append one RFC 3161 DocTimeStamp via the mock TSA, and
 * assert on the output BYTES — the revision-1 prefix must be untouched,
 * the new revision must be a well-formed incremental update, and both
 * the original CMS and the new TST must verify.
 */

const OID_ID_SIGNED_DATA = "1.2.840.113549.1.7.2";
const CONTENTS_HEX_CHARS = 32768;

let sealed: Buffer;
let out: Buffer;
let mock: Awaited<ReturnType<typeof startMockTsa>>;
let tsaUrl: string;
let genTime: Date;

/** First /ByteRange in `pdf` at/after `from`, with its own offset. */
function byteRangeAfter(
  pdf: Buffer,
  from: number,
): { range: [number, number, number, number]; index: number } {
  const m = /\/ByteRange \[(\d+) (\d+) (\d+) (\d+)\]/.exec(pdf.subarray(from).toString("latin1"));
  if (!m) throw new Error(`no /ByteRange found after offset ${from}`);
  return {
    range: [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])],
    index: from + m.index!,
  };
}

/** The bytes a ByteRange covers: both segments, concatenated. */
function coveredBytes(pdf: Buffer, [o1, l1, o2, l2]: [number, number, number, number]): Buffer {
  return Buffer.concat([pdf.subarray(o1, o1 + l1), pdf.subarray(o2, o2 + l2)]);
}

/** /Contents hex between the two ByteRange segments, as raw bytes. */
function contentsBytes(pdf: Buffer, [o1, l1, o2]: [number, number, number, number]): Buffer {
  const hex = pdf.subarray(o1 + l1 + 1, o2 - 1).toString("latin1");
  return Buffer.from(hex, "hex");
}

/** startxref value from the tail of `pdf`. */
function startxrefOf(pdf: Buffer): number {
  const m = /startxref\s+(\d+)\s+%%EOF\s*$/.exec(pdf.subarray(-256).toString("latin1"));
  if (!m) throw new Error("no trailing startxref");
  return Number(m[1]);
}

beforeAll(async () => {
  // Throwaway self-signed RSA-3072 seal cert — same keygen shape as
  // lib/seal/assemble.test.ts.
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
  const pkcs8 = await crypto.subtle.exportKey("pkcs8", keys.privateKey);
  const signer = new CadesSigner({
    certificatePem: cert.toString("pem"),
    privateKeyPem: x509.PemConverter.encode(pkcs8, "PRIVATE KEY"),
  });

  const doc = await PDFDocument.create();
  doc.addPage([612, 792]).drawText("Stamped document body", { x: 50, y: 700, size: 14 });
  const input = Buffer.from(await doc.save({ useObjectStreams: false }));
  sealed = await sealPdf(input, signer, { signingTime: new Date() });

  mock = await startMockTsa();
  const appended = await appendDocTimeStamp(sealed, (digest) =>
    requestTimestamp(digest, [mock.url]),
  );
  out = appended.bytes;
  tsaUrl = appended.tsaUrl;
  genTime = appended.genTime;
}, 90_000);

afterAll(async () => {
  await mock.close();
});

describe("appendDocTimeStamp", () => {
  it("leaves the revision-1 prefix byte-identical (incremental update)", () => {
    expect(out.length).toBeGreaterThan(sealed.length);
    expect(out.subarray(0, sealed.length).equals(sealed)).toBe(true);
  });

  it("writes a DocTimeStamp dict with /SubFilter /ETSI.RFC3161 after revision 1", () => {
    const tail = out.subarray(sealed.length).toString("latin1");
    expect(tail).toContain("/Type /DocTimeStamp");
    expect(tail).toContain("/SubFilter /ETSI.RFC3161");
    expect(() => byteRangeAfter(out, sealed.length)).not.toThrow();
  });

  it("covers the whole file minus only its own /Contents hole", () => {
    const { range } = byteRangeAfter(out, sealed.length);
    const [o1, l1, o2, l2] = range;
    expect(o1).toBe(0);
    expect(o2 + l2).toBe(out.length);
    // The hole is exactly the <...> hex string, delimiters included.
    expect(String.fromCharCode(out[l1]!)).toBe("<");
    expect(String.fromCharCode(out[o2 - 1]!)).toBe(">");
    expect(o2 - l1).toBe(CONTENTS_HEX_CHARS + 2);
    expect(/^[0-9a-fA-F]+$/.test(out.subarray(l1 + 1, o2 - 1).toString("latin1"))).toBe(true);
  });

  it("embeds a TST that verifies over the ByteRange digest", async () => {
    const { range } = byteRangeAfter(out, sealed.length);
    const tst = contentsBytes(out, range);
    const digest = createHash("sha256").update(coveredBytes(out, range)).digest();
    const verdict = await verifyTimestampToken(tst, digest);
    expect(verdict.failures).toEqual([]);
    expect(verdict.ok).toBe(true);
    expect(verdict.genTime.getTime()).toBe(genTime.getTime());
    expect(tsaUrl).toBe(mock.url);
  });

  it("keeps the ORIGINAL CMS verifying over its original ByteRange", async () => {
    const { range } = byteRangeAfter(out, 0); // first ByteRange = revision 1's
    expect(range[1]).toBeLessThan(sealed.length);
    const contentInfo = pkijs.ContentInfo.fromBER(new Uint8Array(contentsBytes(out, range)));
    expect(contentInfo.contentType).toBe(OID_ID_SIGNED_DATA);
    const signedData = new pkijs.SignedData({ schema: contentInfo.content });
    const data = new Uint8Array(coveredBytes(out, range)).buffer;
    expect(await signedData.verify({ signer: 0, data })).toBe(true);
  });

  it("reopens with PDFDocument.load and chains /Prev to revision 1's xref", async () => {
    const reopened = await PDFDocument.load(out, { updateMetadata: false });
    expect(reopened.getPageCount()).toBe(1);

    const rev1StartXref = startxrefOf(sealed);
    const rev2StartXref = startxrefOf(out);
    expect(rev2StartXref).toBeGreaterThan(sealed.length);
    expect(out.subarray(rev2StartXref, rev2StartXref + 4).toString("latin1")).toBe("xref");

    const newTrailer = out.subarray(rev2StartXref).toString("latin1");
    const prev = /\/Prev (\d+)/.exec(newTrailer);
    expect(prev).not.toBeNull();
    expect(Number(prev![1])).toBe(rev1StartXref);
    // ... and revision 1's startxref really is its xref section.
    expect(out.subarray(rev1StartXref, rev1StartXref + 4).toString("latin1")).toBe("xref");
  });

  it("emits xref entries whose offsets land on the objects they claim", () => {
    const rev2StartXref = startxrefOf(out);
    const section = out.subarray(rev2StartXref).toString("latin1");
    const lines = section.split("\n");
    expect(lines[0]).toBe("xref");
    let i = 1;
    let entries = 0;
    while (i < lines.length && /^\d+ \d+$/.test(lines[i]!)) {
      const [start, count] = lines[i]!.split(" ").map(Number) as [number, number];
      i++;
      for (let n = 0; n < count; n++, i++) {
        const entry = /^(\d{10}) (\d{5}) n ?$/.exec(lines[i]!);
        expect(entry).not.toBeNull();
        const offset = Number(entry![1]);
        expect(
          out.subarray(offset, offset + 32).toString("latin1").startsWith(`${start + n} 0 obj`),
        ).toBe(true);
        entries++;
      }
    }
    expect(entries).toBe(4); // sig dict + widget + updated AcroForm + updated page
    expect(lines[i]).toBe("trailer");
  });

  it("throws TsaError when the TST exceeds the /Contents hole — never truncates", async () => {
    const oversized = Buffer.alloc(CONTENTS_HEX_CHARS / 2 + 1);
    await expect(
      appendDocTimeStamp(sealed, async () => ({
        tst: oversized,
        tsaUrl: "https://tsa.example",
        genTime: new Date(),
      })),
    ).rejects.toThrow(TsaError);
  });
});
