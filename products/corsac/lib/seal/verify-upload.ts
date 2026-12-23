import "./pkijs-engine";
import * as pkijs from "pkijs";
import { eq } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { artifactRevisions } from "@/lib/db/schema";
import { listRevisions } from "@/lib/documents/queries";
import { getDocument } from "@/lib/documents/service";
import type { DocumentStatus } from "@/lib/lifecycle";
import { listSealCertificates } from "./certs";
import { sha256hex } from "./pipeline";
import { findSignerCert } from "./tsa";

/**
 * The bytes are untrusted. Never answer a plain "valid": every verdict carries the document's terminal status
 * and whether it was superseded, where known. A parse failure is a verdict (`unknown`, or
 * `sealed_then_modified` once our seal verified), never an exception.
 */

const OID_ID_DATA = "1.2.840.113549.1.7.1";
const OID_ID_SIGNED_DATA = "1.2.840.113549.1.7.2";

export type UploadVerdict =
  | { kind: "revision_match"; documentId: string; revision: number; revisionKind: string;
      status: DocumentStatus; testMode: boolean; supersededByRevision: number | null }
  // documentId and status resolve only when the signed prefix matches a recorded revision. A valid seal by our
  // key over unrecorded bytes reports null, never a match we cannot prove.
  | { kind: "valid_augmented"; documentId: string | null; status: DocumentStatus | null;
      testMode: boolean | null; sealFingerprint: string;
      appendedKinds: string[] } // benign appends only (our DocTimeStamp / DSS)
  | { kind: "sealed_then_modified"; documentId: string | null; status: DocumentStatus | null;
      sealFingerprint: string } // valid CMS prefix, content-bearing tail
  | { kind: "unknown" }; // no revision match, no known signer

export async function verifyUpload(dbx: DbOrTx, bytes: Buffer): Promise<UploadVerdict> {
  // Step 1: exact bytes of a recorded revision.
  const exact = await revisionBySha(dbx, sha256hex(bytes));
  if (exact) {
    const doc = await getDocument(dbx, exact.documentId);
    if (doc) {
      const higher = (await listRevisions(dbx, exact.documentId))
        .filter((r) => r.revision > exact.revision)
        .map((r) => r.revision);
      return {
        kind: "revision_match",
        documentId: exact.documentId,
        revision: exact.revision,
        revisionKind: exact.kind,
        status: doc.status,
        testMode: doc.testMode,
        supersededByRevision: higher.length > 0 ? Math.max(...higher) : null,
      };
    }
  }

  // Step 2: the earliest CAdES signature must verify over its ByteRange and be by one of this instance's seal
  // certificates.
  const seal = await verifyInstanceSeal(dbx, bytes);
  if (!seal) return { kind: "unknown" };

  // Step 4: the CMS carries no document id, so resolve it by hashing the signed prefix. A miss stays null.
  const [, , o2, l2] = seal.byteRange;
  const prefixEnd = o2 + l2;
  const prefixRev = await revisionBySha(dbx, sha256hex(bytes.subarray(0, prefixEnd)));
  const doc = prefixRev ? await getDocument(dbx, prefixRev.documentId) : null;

  // Step 3: walk the updates after the sealed prefix. Unrecognized tail content means modified.
  let walk: Walk;
  try {
    walk = walkTail(bytes, prefixEnd);
  } catch {
    walk = { benign: false, appendedKinds: [] };
  }
  if (walk.benign) {
    return {
      kind: "valid_augmented",
      documentId: doc?.id ?? null,
      status: doc?.status ?? null,
      testMode: doc?.testMode ?? null,
      sealFingerprint: seal.fingerprint,
      appendedKinds: walk.appendedKinds,
    };
  }
  return {
    kind: "sealed_then_modified",
    documentId: doc?.id ?? null,
    status: doc?.status ?? null,
    sealFingerprint: seal.fingerprint,
  };
}

async function revisionBySha(dbx: DbOrTx, sha: string) {
  const [row] = await dbx
    .select()
    .from(artifactRevisions)
    .where(eq(artifactRevisions.sha256, sha))
    .limit(1);
  return row ?? null;
}

type ByteRange = [number, number, number, number];

/**
 * Earliest first. The four numbers define their own /Contents hole ([o1+l1, o2), an <hex> string), so no
 * dictionary parsing is needed.
 */
function byteRangeCandidates(bytes: Buffer): ByteRange[] {
  const text = bytes.toString("latin1");
  const out: ByteRange[] = [];
  const seen = new Set<string>();
  for (const m of text.matchAll(/\/ByteRange\s*\[\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s*\]/g)) {
    const range: ByteRange = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
    const key = range.join(",");
    if (seen.has(key)) continue;
    seen.add(key);
    const [o1, l1, o2, l2] = range;
    if (o1 !== 0) continue; // PDF signatures cover from byte 0
    if (!(l1 < o2 && o2 + l2 <= bytes.length)) continue;
    if (bytes[o1 + l1] !== 0x3c || bytes[o2 - 1] !== 0x3e) continue; // the <hex> hole
    out.push(range);
  }
  return out.sort((a, b) => a[1] - b[1]); // earliest hole = earliest signature
}

/** Null when it is not one. */
function parseDetachedCms(bytes: Buffer, [o1, l1, o2]: ByteRange): pkijs.SignedData | null {
  try {
    const hex = bytes.subarray(o1 + l1 + 1, o2 - 1).toString("latin1").replace(/\s+/g, "");
    if (hex.length === 0 || hex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hex)) return null;
    const contentInfo = pkijs.ContentInfo.fromBER(new Uint8Array(Buffer.from(hex, "hex")));
    if (contentInfo.contentType !== OID_ID_SIGNED_DATA) return null;
    const signedData = new pkijs.SignedData({ schema: contentInfo.content });
    // Detached over id-data is a document signature. RFC 3161 tokens and other encapsulating CMS are not seals.
    if (signedData.encapContentInfo.eContentType !== OID_ID_DATA) return null;
    if (signedData.encapContentInfo.eContent) return null;
    return signedData;
  } catch {
    return null;
  }
}

/**
 * Only if its CMS verifies and its signer certificate is one of this instance's, historical ones included.
 * Anything less is null, so `unknown`.
 */
async function verifyInstanceSeal(
  dbx: DbOrTx,
  bytes: Buffer,
): Promise<{ byteRange: ByteRange; fingerprint: string } | null> {
  let candidate: { byteRange: ByteRange; signedData: pkijs.SignedData } | null = null;
  for (const byteRange of byteRangeCandidates(bytes)) {
    const signedData = parseDetachedCms(bytes, byteRange);
    if (signedData) {
      candidate = { byteRange, signedData };
      break; // only the FIRST CAdES seal is judged
    }
  }
  if (!candidate) return null;

  const [o1, l1, o2, l2] = candidate.byteRange;
  let ok = false;
  try {
    const covered = Buffer.concat([bytes.subarray(o1, o1 + l1), bytes.subarray(o2, o2 + l2)]);
    ok = await candidate.signedData.verify({ signer: 0, data: new Uint8Array(covered).buffer });
  } catch {
    ok = false;
  }
  if (!ok) return null;

  let fingerprint: string | undefined;
  try {
    const cert = findSignerCert(candidate.signedData);
    if (cert) fingerprint = sha256hex(Buffer.from(cert.toSchema().toBER(false)));
  } catch {
    fingerprint = undefined;
  }
  if (!fingerprint) return null;

  const rows = await listSealCertificates(dbx);
  if (!rows.some((r) => r.fingerprintSha256 === fingerprint)) return null;
  return { byteRange: candidate.byteRange, fingerprint };
}

type Walk = { benign: boolean; appendedKinds: string[] };

const hasStream = (body: string) => body.includes("stream");

/**
 * The shadow-attack rule. An appended object is benign only when it is a NEW object of a recognized
 * non-rendering shape (our DocTimeStamp dict, its invisible widget, a DSS container and its payloads), or an
 * UPDATE of a sealed object equal to the sealed version except for the one entry an append may touch (/Annots
 * on a page, /Fields and /SigFlags on the AcroForm, /DSS on the catalog), adding references only to that new
 * machinery. An xref entry must land on the object header it claims. Anything else is modified: unrecognized
 * means modified.
 */
const MAX_TAIL_OBJECTS = 64; // a real one carries a handful
const MAX_TAIL_BYTES = 2 * 1024 * 1024; // ours run ~40 KB; DSS with CRLs stays far below

// Exported for a conformance test only: the API is verifyUpload.
export function walkTail(bytes: Buffer, prefixEnd: number): Walk {
  const tail = bytes.subarray(prefixEnd);
  if (tail.length === 0) return { benign: true, appendedKinds: [] };
  // Before any scanning: the walk is synchronous, so the route's time-box cannot stop it. An oversize tail
  // counts as modified and is never walked.
  if (tail.length > MAX_TAIL_BYTES) return { benign: false, appendedKinds: [] };
  const text = tail.toString("latin1");

  // A linear indexOf scan: a lazy regex here is O(N²) on adversarial `N G obj` spam. Object bodies are blanked
  // out of a copy, and whatever remains must be recognized bookkeeping or whitespace.
  const collected = collectObjects(text);
  if (!collected) return { benign: false, appendedKinds: [] };
  const { objects } = collected;
  let rest = collected.rest;

  let xrefOk = true;
  rest = rest.replace(
    /xref[ \t]*\r?\n((?:\d+[ \t]+\d+[ \t]*\r?\n(?:\d{10} \d{5} [nf][ \t]*\r?\n?)+)+)/g,
    (_m, section: string) => {
      if (!xrefEntriesLandOnObjects(section, bytes)) xrefOk = false;
      return " ";
    },
  );
  rest = rest
    .replace(/trailer[ \t\r\n]*<<(?:[^<>]|<[0-9A-Fa-f \t\r\n]*>)*>>/g, " ")
    .replace(/startxref[ \t\r\n]+\d+/g, " ")
    .replace(/%%EOF/g, " ")
    .replace(/%[^\r\n]*/g, " "); // comments render nothing
  if (!xrefOk || !/^\s*$/.test(rest)) return { benign: false, appendedKinds: [] };

  if (objects.length > MAX_TAIL_OBJECTS) return { benign: false, appendedKinds: [] };

  // Built lazily in one linear scan. The prefix passed CMS verification, but its streams may embed
  // sender-supplied bytes, so it gets the same care as the tail.
  const prefixText = bytes.subarray(0, prefixEnd).toString("latin1");
  let prefixSpans: Map<number, [number, number]> | null = null;
  const oldBodyOf = (num: number): string | null => {
    prefixSpans ??= collectPrefixSpans(prefixText);
    const span = prefixSpans.get(num);
    return span ? prefixText.slice(span[0], span[1]) : null;
  };

  const sigLike = new Set<number>(); // sig dicts + their widgets
  const dssDicts = new Set<number>();
  const dssReferenced = new Set<number>();
  const kinds: string[] = [];
  const addKind = (k: string) => { if (!kinds.includes(k)) kinds.push(k); };

  // Pass 1: new objects of non-rendering shapes. Redefining a sealed object never qualifies: that is the
  // hide-by-redefinition attack.
  for (const { num, body } of objects) {
    if (hasStream(body) || oldBodyOf(num) !== null) continue;
    if (/\/SubFilter ?\/ETSI\.RFC3161\b/.test(body) && !hasRef(body)) {
      sigLike.add(num);
      addKind("DocTimeStamp");
    } else if (
      /\/Subtype ?\/Widget\b/.test(body) &&
      /\/FT ?\/Sig\b/.test(body) &&
      !/\/AP\b/.test(body) && // an appearance could paint over the page
      !/\/MK\b/.test(body) && // so could appearance characteristics
      zeroAreaRect(body)
    ) {
      sigLike.add(num);
    } else if (
      // The DSS container itself, not a catalog with a /DSS ref.
      !/\/Type ?\/Catalog\b/.test(body) &&
      !/\/DSS\b/.test(body) &&
      /\/(Certs|OCSPs|CRLs|VRI)\b/.test(body)
    ) {
      dssDicts.add(num);
      addKind("DSS");
      for (const ref of refsIn(body)) dssReferenced.add(ref);
    }
  }

  // Pass 2: everything else must be an update of a sealed object, equal to it except for its one allowed entry.
  let benign = true;
  for (const { num, body } of objects) {
    if (sigLike.has(num) || dssDicts.has(num)) continue;
    const oldBody = oldBodyOf(num);
    if (dssReferenced.has(num) && oldBody === null) continue; // new DSS payloads may be streams
    if (hasStream(body)) {
      benign = false;
    } else if (/\/Type ?\/Page\b/.test(body)) {
      if (!benignUpdate(body, oldBody, "Annots", sigLike)) benign = false;
    } else if (/\/Type ?\/Catalog\b/.test(body) && /\/DSS\b/.test(body)) {
      if (benignDssCatalog(body, oldBody, dssDicts)) addKind("DSS");
      else benign = false;
    } else if (/\/Fields\b/.test(body)) {
      if (!benignUpdate(body, oldBody, "Fields", sigLike)) benign = false;
    } else {
      benign = false;
    }
  }
  return { benign, appendedKinds: kinds };
}

// Runs on normalized (single-space) bodies only. The digit bounds and the lookbehind keep backtracking O(1):
// every pattern in this walk must stay linear on adversarial input.
const hasRef = (s: string) => /(?<!\d)\d{1,10} \d{1,10} R\b/.test(s);
const refsIn = (s: string) =>
  [...s.matchAll(/(?<!\d)(\d{1,10}) \d{1,10} R\b/g)].map((m) => Number(m[1]));
const normalizeBody = (s: string) => s.replace(/\s+/g, " ").trim();
const stripArrayEntry = (body: string, key: string) =>
  body.replace(new RegExp(`/${key} ?\\[[^\\]]*\\]`), " ");

type ObjectSpan = { num: number; headerStart: number; bodyStart: number; bodyEnd: number };

const isDigit = (c: number) => c >= 0x30 && c <= 0x39;
const isWs = (c: number) => c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d;
const isWord = (c: number) =>
  isDigit(c) || (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a) || c === 0x5f;

/**
 * Each `obj` keyword is checked by walking back over its numbers, so the total is O(text). `null` reports an
 * object with no terminator: its bytes could hide anything.
 */
function scanObjects(text: string, from: number, onObject: (span: ObjectSpan) => void): boolean {
  let cursor = from;
  while (true) {
    const at = text.indexOf("obj", cursor);
    if (at === -1) return true;
    cursor = at + 3;
    if (at + 3 < text.length && isWord(text.charCodeAt(at + 3))) continue; // a longer token
    let i = at - 1;
    let n = 0;
    while (i >= 0 && isWs(text.charCodeAt(i))) { i--; n++; }
    if (n === 0) continue; // no separator: also skips the obj in "endobj"
    n = 0;
    while (i >= 0 && isDigit(text.charCodeAt(i))) { i--; n++; }
    if (n === 0 || n > 10) continue; // no plausible generation number
    n = 0;
    while (i >= 0 && isWs(text.charCodeAt(i))) { i--; n++; }
    if (n === 0) continue;
    n = 0;
    while (i >= 0 && isDigit(text.charCodeAt(i))) { i--; n++; }
    if (n === 0 || n > 10) continue; // no plausible object number
    const headerStart = i + 1;
    if (headerStart > 0 && isWord(text.charCodeAt(headerStart - 1))) continue; // "x123 0 obj"
    const bodyStart = at + 3;
    const bodyEnd = text.indexOf("endobj", bodyStart);
    if (bodyEnd === -1) return false;
    onObject({ num: Number(text.slice(headerStart, headerStart + n)), headerStart, bodyStart, bodyEnd });
    cursor = bodyEnd + 6;
  }
}

/** Null when an object has no `endobj`. */
function collectObjects(text: string): { objects: { num: number; body: string }[]; rest: string } | null {
  const objects: { num: number; body: string }[] = [];
  const restParts: string[] = [];
  let consumed = 0;
  const ok = scanObjects(text, 0, ({ num, headerStart, bodyStart, bodyEnd }) => {
    objects.push({ num, body: normalizeBody(text.slice(bodyStart, bodyEnd)) });
    restParts.push(text.slice(consumed, headerStart), " ");
    consumed = bodyEnd + 6;
  });
  if (!ok) return null;
  restParts.push(text.slice(consumed));
  return { objects, rest: restParts.join("") };
}

function collectPrefixSpans(prefixText: string): Map<number, [number, number]> {
  const spans = new Map<number, [number, number]>();
  scanObjects(prefixText, 0, ({ num, bodyStart, bodyEnd }) => {
    spans.set(num, [bodyStart, bodyEnd]);
  });
  return spans;
}

/** It cannot paint: present, numeric and of zero area. Takes a normalized body. */
function zeroAreaRect(body: string): boolean {
  const m = body.match(/\/Rect ?\[([^\]]*)\]/);
  if (!m) return false;
  const nums = m[1]!.split(" ").filter((t) => t.length > 0).map(Number);
  if (nums.length !== 4 || nums.some((n) => !Number.isFinite(n))) return false;
  return nums[0] === nums[2] || nums[1] === nums[3];
}

/**
 * [] when the entry is absent, null when the array holds anything but `N G R` references: an unparseable token
 * must reject the update.
 */
function arrayRefs(body: string, key: string): number[] | null {
  const m = body.match(new RegExp(`/${key} ?\\[([^\\]]*)\\]`));
  if (!m) return [];
  const tokens = m[1]!.split(" ").filter((t) => t.length > 0);
  if (tokens.length % 3 !== 0) return null;
  const out: number[] = [];
  for (let i = 0; i < tokens.length; i += 3) {
    if (!/^\d{1,10}$/.test(tokens[i]!) || !/^\d{1,10}$/.test(tokens[i + 1]!) || tokens[i + 2] !== "R") {
      return null;
    }
    out.push(Number(tokens[i]!));
  }
  return out;
}

/**
 * Benign only when it updates a sealed object, equals it outside its `key` array (and /SigFlags for the
 * AcroForm), removes nothing from that array, and adds only references to the new signature machinery.
 */
function benignUpdate(body: string, oldBody: string | null, key: "Annots" | "Fields", sigLike: Set<number>): boolean {
  if (!oldBody) return false;
  const old = normalizeBody(oldBody); // tail bodies arrive normalized; the sealed one isn't yet
  const strip = (b: string) =>
    normalizeBody(stripArrayEntry(b, key).replace(/\/SigFlags \d{1,10}/, " "));
  if (strip(body) !== strip(old)) return false;
  const oldRefs = arrayRefs(old, key);
  const newRefs = arrayRefs(body, key);
  if (oldRefs === null || newRefs === null) return false;
  const newSet = new Set(newRefs);
  if (!oldRefs.every((r) => newSet.has(r))) return false; // no removals
  const oldSet = new Set(oldRefs);
  return newRefs.every((r) => oldSet.has(r) || sigLike.has(r));
}

/** Equal to the sealed catalog except an added /DSS ref to a new DSS dict. */
function benignDssCatalog(body: string, oldBody: string | null, dssDicts: Set<number>): boolean {
  if (!oldBody) return false;
  const stripDss = (b: string) => normalizeBody(b.replace(/\/DSS \d{1,10} \d{1,10} R\b/, " "));
  if (stripDss(body) !== stripDss(normalizeBody(oldBody))) return false;
  const m = /\/DSS (\d{1,10}) \d{1,10} R\b/.exec(body);
  return m !== null && dssDicts.has(Number(m[1]));
}

/**
 * Every in-use entry must point at the `N G obj` header it claims, or an update could redirect an object
 * number elsewhere.
 */
function xrefEntriesLandOnObjects(section: string, bytes: Buffer): boolean {
  const lines = section.split(/\r?\n/);
  let i = 0;
  while (i < lines.length) {
    const line = (lines[i] ?? "").trim();
    if (line === "") {
      i++;
      continue;
    }
    const sub = /^(\d+)[ \t]+(\d+)$/.exec(line);
    if (!sub) return false;
    let num = Number(sub[1]);
    const count = Number(sub[2]);
    i++;
    for (let k = 0; k < count; k++, i++, num++) {
      const entry = /^(\d{10}) (\d{5}) ([nf])/.exec(lines[i] ?? "");
      if (!entry) return false;
      if (entry[3] === "f") continue;
      const offset = Number(entry[1]);
      const head = bytes.subarray(offset, offset + 32).toString("latin1");
      if (!head.startsWith(`${num} ${Number(entry[2])} obj`)) return false;
    }
  }
  return true;
}
