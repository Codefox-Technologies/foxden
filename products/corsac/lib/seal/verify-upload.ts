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
 * Public upload verification (spec §6/§10): given UNTRUSTED bytes, say
 * what this instance can attest about them — an exact recorded revision,
 * a file our seal signed that gained benign appendage (DocTimeStamp/DSS),
 * a file our seal signed whose tail carries content (shadow attack), or
 * nothing. Never a plain "valid": every verdict carries the document's
 * terminal status and revision-supersession where known.
 *
 * Everything here parses attacker-controlled bytes: parse failures are
 * verdicts (`unknown`, or `sealed_then_modified` once our seal verified),
 * never exceptions.
 */

const OID_ID_DATA = "1.2.840.113549.1.7.1";
const OID_ID_SIGNED_DATA = "1.2.840.113549.1.7.2";

export type UploadVerdict =
  | { kind: "revision_match"; documentId: string; revision: number; revisionKind: string;
      status: DocumentStatus; testMode: boolean; supersededByRevision: number | null }
  // For the two CMS verdicts, documentId/status resolve when the signed prefix
  // hash-matches a recorded revision; a valid seal by our key over unrecorded
  // bytes reports null — "sealed by this instance, identity of the document
  // unrecorded" — never upgraded to a match we cannot prove.
  | { kind: "valid_augmented"; documentId: string | null; status: DocumentStatus | null;
      testMode: boolean | null; sealFingerprint: string;
      appendedKinds: string[] } // benign appends only (our DocTimeStamp / DSS)
  | { kind: "sealed_then_modified"; documentId: string | null; status: DocumentStatus | null;
      sealFingerprint: string } // valid CMS prefix, content-bearing tail
  | { kind: "unknown" }; // no revision match, no known signer

export async function verifyUpload(dbx: DbOrTx, bytes: Buffer): Promise<UploadVerdict> {
  // Step 1 — exact bytes of a recorded revision. The sha256 column is
  // unindexed; a seq scan over artifact_revisions is fine at v1 scale.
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

  // Step 2 — the first (earliest) CAdES signature: CMS valid over its
  // ByteRange AND signed by one of this instance's seal certificates.
  const seal = await verifyInstanceSeal(dbx, bytes);
  if (!seal) return { kind: "unknown" };

  // Step 4 — the CMS carries no document id; resolve by hashing the
  // signed prefix against recorded revisions. A miss stays null.
  const [, , o2, l2] = seal.byteRange;
  const prefixEnd = o2 + l2;
  const prefixRev = await revisionBySha(dbx, sha256hex(bytes.subarray(0, prefixEnd)));
  const doc = prefixRev ? await getDocument(dbx, prefixRev.documentId) : null;

  // Step 3 — walk the incremental updates after the sealed prefix.
  // Conservative by construction: unrecognized tail content → modified.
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
 * Every plausible signature ByteRange in the file, earliest first. The
 * four numbers define their own /Contents hole ([o1+l1, o2), an <hex>
 * string), so no dictionary parsing is needed to pair them.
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

/** The /Contents hole parsed as a DETACHED CMS (a CAdES-style document seal), or null. */
function parseDetachedCms(bytes: Buffer, [o1, l1, o2]: ByteRange): pkijs.SignedData | null {
  try {
    const hex = bytes.subarray(o1 + l1 + 1, o2 - 1).toString("latin1").replace(/\s+/g, "");
    if (hex.length === 0 || hex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hex)) return null;
    const contentInfo = pkijs.ContentInfo.fromBER(new Uint8Array(Buffer.from(hex, "hex")));
    if (contentInfo.contentType !== OID_ID_SIGNED_DATA) return null;
    const signedData = new pkijs.SignedData({ schema: contentInfo.content });
    // Detached over id-data = a document signature. RFC 3161 tokens
    // (id-ct-TSTInfo) and other encapsulating CMS are not seals.
    if (signedData.encapContentInfo.eContentType !== OID_ID_DATA) return null;
    if (signedData.encapContentInfo.eContent) return null;
    return signedData;
  } catch {
    return null;
  }
}

/**
 * The first CAdES seal in the file, IF its CMS verifies over its
 * ByteRange and its signer certificate is one of this instance's seal
 * certificates (all historical rows). Anything less → null → unknown.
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
 * Classify everything after the sealed prefix (spec §6 shadow-attack
 * rule). Benign ⇔ every appended object is either a NEW object of a
 * recognized non-rendering shape — the /ETSI.RFC3161 DocTimeStamp sig
 * dict (reference-free), its invisible appearance-free widget, a DSS
 * container and its payloads — or an UPDATE of a sealed object that is
 * byte-equivalent to the sealed version except for the one entry the
 * append is allowed to touch (/Annots on a page, /Fields + /SigFlags on
 * the AcroForm, /DSS on the catalog), with additions referencing only
 * the new sig machinery. Classic xref/trailer bookkeeping is benign only
 * when every entry lands on the object header it claims. Anything else —
 * content streams, page-tree or /MediaBox changes, redefined sealed
 * objects, repointed xref entries, unaccounted bytes — is modified.
 * Conservative by construction: unrecognized → modified.
 *
 * %%EOF section boundaries are erased rather than split on: the rules
 * are per-object and cross-section references resolve identically.
 */
const MAX_TAIL_OBJECTS = 64; // legit augmentation tails carry a handful
const MAX_TAIL_BYTES = 2 * 1024 * 1024; // ours run ~40 KB; DSS with CRLs stays far below

// Exported for the DB-free conformance pin (lib/seal/conformance.test.ts)
// only — the verify API surface remains verifyUpload.
export function walkTail(bytes: Buffer, prefixEnd: number): Walk {
  const tail = bytes.subarray(prefixEnd);
  if (tail.length === 0) return { benign: true, appendedKinds: [] };
  // Size gate BEFORE any scanning: the walk is synchronous CPU that the
  // route's Promise.race time-box cannot preempt, so its cost must be
  // bounded here. An oversize tail on a sealed prefix is conservatively
  // modified, never walked.
  if (tail.length > MAX_TAIL_BYTES) return { benign: false, appendedKinds: [] };
  const text = tail.toString("latin1");

  // Collect object bodies with a LINEAR indexOf-driven scan — a lazy
  // regex here was O(N²) on adversarial `N G obj` spam — blanking them
  // out of an accounting copy: whatever remains must be recognized
  // bookkeeping or whitespace. Bodies are whitespace-normalized once so
  // every later pattern can assume single spaces (bounded backtracking).
  const collected = collectObjects(text);
  if (!collected) return { benign: false, appendedKinds: [] }; // unterminated object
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

  // The last sealed definition of each object number, from ONE linear
  // scan of the prefix (built lazily — only tails touching sealed
  // objects need it). The prefix passed CMS verification, but its
  // streams may embed sender-supplied bytes, so it gets the same
  // no-backtracking treatment as the tail.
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

  // Pass 1: NEW objects of self-classifying, non-rendering shapes.
  // Redefining a sealed object never qualifies — that's the hide-by-
  // redefinition shadow-attack shape.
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
      // The DSS container dict itself (not a catalog carrying a /DSS ref).
      !/\/Type ?\/Catalog\b/.test(body) &&
      !/\/DSS\b/.test(body) &&
      /\/(Certs|OCSPs|CRLs|VRI)\b/.test(body)
    ) {
      dssDicts.add(num);
      addKind("DSS");
      for (const ref of refsIn(body)) dssReferenced.add(ref); // cert/OCSP/CRL payloads
    }
  }

  // Pass 2: everything else must be an update of a sealed object equal
  // to the sealed version except its one allowed entry.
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

// Ref patterns run on normalized (single-space) bodies only. The digit
// bounds and the lookbehind keep backtracking O(1) per position — every
// pattern in this walk must stay linear on adversarial input.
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
 * Linear `N G obj … endobj` scan (no regex backtracking): each `obj`
 * keyword is validated by walking BACK over generation and object
 * number — a walk bounded by the token's own length, so the total is
 * O(text). The body runs to the next `endobj`; `null` reports an object
 * with no terminator (its bytes could hide anything).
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
    if (n === 0) continue; // no separator — also skips the obj in "endobj"
    n = 0;
    while (i >= 0 && isDigit(text.charCodeAt(i))) { i--; n++; }
    if (n === 0 || n > 10) continue; // no / implausible generation number
    n = 0;
    while (i >= 0 && isWs(text.charCodeAt(i))) { i--; n++; }
    if (n === 0) continue;
    n = 0;
    while (i >= 0 && isDigit(text.charCodeAt(i))) { i--; n++; }
    if (n === 0 || n > 10) continue; // no / implausible object number
    const headerStart = i + 1;
    if (headerStart > 0 && isWord(text.charCodeAt(headerStart - 1))) continue; // "x123 0 obj"
    const bodyStart = at + 3;
    const bodyEnd = text.indexOf("endobj", bodyStart);
    if (bodyEnd === -1) return false; // unterminated
    onObject({ num: Number(text.slice(headerStart, headerStart + n)), headerStart, bodyStart, bodyEnd });
    cursor = bodyEnd + 6;
  }
}

/**
 * Tail objects (bodies normalized once for the single-space patterns)
 * plus the accounting copy with each object span blanked, or null when
 * an object has no `endobj`.
 */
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

/** Every object's LAST definition span in the sealed prefix, one linear pass. */
function collectPrefixSpans(prefixText: string): Map<number, [number, number]> {
  const spans = new Map<number, [number, number]>();
  scanObjects(prefixText, 0, ({ num, bodyStart, bodyEnd }) => {
    spans.set(num, [bodyStart, bodyEnd]);
  });
  return spans;
}

/** A /Rect that cannot paint: present, numeric, zero area (normalized body). */
function zeroAreaRect(body: string): boolean {
  const m = body.match(/\/Rect ?\[([^\]]*)\]/);
  if (!m) return false;
  const nums = m[1]!.split(" ").filter((t) => t.length > 0).map(Number);
  if (nums.length !== 4 || nums.some((n) => !Number.isFinite(n))) return false;
  return nums[0] === nums[2] || nums[1] === nums[3];
}

/**
 * Refs inside the direct `/key [ ... ]` array of a normalized body: []
 * when the entry is absent, null when the array holds ANYTHING but
 * `N G R` references — an unparseable token there must reject the
 * update, never slip past the addition check.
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
 * A page/AcroForm update is benign ⇔ it updates a SEALED object, the
 * dict is byte-equivalent to the sealed version outside its `key` array
 * (+ /SigFlags for the AcroForm), nothing was removed from that array,
 * and every addition references the new sig machinery. A /MediaBox
 * crop, a /Contents repoint, a page addition — all fail here.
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

/** A catalog update equal to the sealed catalog except an added /DSS ref to a new DSS dict. */
function benignDssCatalog(body: string, oldBody: string | null, dssDicts: Set<number>): boolean {
  if (!oldBody) return false;
  const stripDss = (b: string) => normalizeBody(b.replace(/\/DSS \d{1,10} \d{1,10} R\b/, " "));
  if (stripDss(body) !== stripDss(normalizeBody(oldBody))) return false;
  const m = /\/DSS (\d{1,10}) \d{1,10} R\b/.exec(body);
  return m !== null && dssDicts.has(Number(m[1]));
}

/**
 * Classic-xref anti-repoint check: every in-use entry must point at the
 * `N G obj` header it claims — an xref update that redirects an object
 * number elsewhere (the "hide" shadow-attack shape) fails here.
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
