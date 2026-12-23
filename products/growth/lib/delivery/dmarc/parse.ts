import { gunzipSync } from "node:zlib";
import PostalMime from "postal-mime";
import type { DmarcPolicy, DmarcVerdict } from "@/lib/db/schema";
import { isZip, ZipRefused, zipEntries } from "@/lib/audience/zip";

/**
 * DMARC aggregate reports (RFC 7489 7.2) come from outside, so every step is held to a limit: the XML is inflated
 * with a hard output cap. A small strict reader, not a general parser: a document type or entity declaration is
 * refused before anything is read, and no entity is expanded but XML's five and numeric character references.
 */

export const DMARC_MAX_PACKED_BYTES = 5 * 1024 * 1024;
export const DMARC_MAX_XML_BYTES = 5 * 1024 * 1024;
export const DMARC_MAX_ROWS = 10_000;
/**
 * A packed report at its cap, base64 encoded, with room for the headers. A larger one is left to the bounce
 * classifier.
 */
export const DMARC_MAX_MESSAGE_BYTES = Math.ceil((DMARC_MAX_PACKED_BYTES * 4) / 3) + 256 * 1024;
const MAX_DEPTH = 32;
const MAX_INT = 2_147_483_647;

export type DmarcRefusal = "too_large" | "doctype" | "broken" | "not_aggregate" | "zip";

export class DmarcRefused extends Error {
  readonly reason: DmarcRefusal;
  constructor(reason: DmarcRefusal, message: string) {
    super(message);
    this.reason = reason;
  }
}

export interface DmarcFile {
  kind: "zip" | "gzip" | "xml";
  name: string | null;
  bytes: Uint8Array;
}

export interface DmarcRow {
  sourceIp: string;
  messages: number;
  disposition: DmarcPolicy | null;
  dkim: DmarcVerdict | null;
  spf: DmarcVerdict | null;
  /** Aligned DKIM or aligned SPF (`policy_evaluated`). */
  passed: boolean;
  headerFrom: string | null;
  dkimDomain: string | null;
  spfDomain: string | null;
}

export interface DmarcAggregate {
  orgName: string;
  orgEmail: string | null;
  reportId: string;
  begins: Date;
  ends: Date;
  /** Lower case, no trailing dot. */
  domain: string;
  policy: DmarcPolicy | null;
  rows: DmarcRow[];
}

const ZIP_TYPES = new Set(["application/zip", "application/x-zip-compressed", "application/x-zip"]);
const GZIP_TYPES = new Set(["application/gzip", "application/x-gzip", "application/gzip-compressed"]);
const XML_TYPES = new Set(["text/xml", "application/xml"]);

function kindOf(type: string, name: string): DmarcFile["kind"] | null {
  const t = type.toLowerCase();
  const n = name.toLowerCase();
  if (ZIP_TYPES.has(t) || n.endsWith(".zip")) return "zip";
  if (GZIP_TYPES.has(t) || n.endsWith(".gz")) return "gzip";
  if (XML_TYPES.has(t) || n.endsWith(".xml")) return "xml";
  return null;
}

/**
 * A message inside the message (a bounce quoting one) stays one part, so its attachments are never taken for the
 * message's own.
 */
export async function findDmarcReport(source: Uint8Array | string): Promise<DmarcFile | null> {
  if (source.length > DMARC_MAX_MESSAGE_BYTES) return null;
  const email = await PostalMime.parse(source, { forceRfc822Attachments: true });
  for (const a of email.attachments) {
    const kind = kindOf(a.mimeType ?? "", a.filename ?? "");
    if (!kind) continue;
    const content = a.content as ArrayBuffer | string;
    const bytes = typeof content === "string" ? new TextEncoder().encode(content) : new Uint8Array(content);
    return { kind, name: a.filename ?? null, bytes };
  }
  return null;
}

export function unpackReport(file: DmarcFile, maxXml: number = DMARC_MAX_XML_BYTES): string {
  if (file.bytes.length > DMARC_MAX_PACKED_BYTES) throw new DmarcRefused("too_large", "The report is larger than a DMARC report can be.");
  const bytes = Buffer.from(file.bytes.buffer, file.bytes.byteOffset, file.bytes.byteLength);
  let xml: Buffer;
  if (file.kind === "zip" || (file.kind !== "gzip" && isZip(bytes))) {
    let entries;
    try {
      entries = zipEntries(bytes, maxXml, { want: (base) => /\.xml$/i.test(base), what: "the XML file", limit: 1 });
    } catch (err) {
      if (err instanceof ZipRefused && err.tooLarge) throw new DmarcRefused("too_large", "The report unzips to more than a DMARC report can be.");
      throw new DmarcRefused("zip", err instanceof Error ? err.message : "The zip could not be read.");
    }
    if (!entries[0]) throw new DmarcRefused("not_aggregate", "The zip holds no XML file.");
    xml = entries[0].bytes;
  } else if (file.kind === "gzip") {
    try {
      xml = gunzipSync(bytes, { maxOutputLength: maxXml });
    } catch (err) {
      if (err instanceof RangeError) throw new DmarcRefused("too_large", "The report unpacks to more than a DMARC report can be.");
      throw new DmarcRefused("zip", "The gzip file could not be read.");
    }
  } else {
    if (bytes.length > maxXml) throw new DmarcRefused("too_large", "The report is larger than a DMARC report can be.");
    xml = bytes;
  }
  return new TextDecoder("utf-8", { fatal: false }).decode(xml);
}

// Attributes are read past (the schema has none that matter), comments and processing instructions skipped, CDATA
// kept as text.

interface Node {
  name: string;
  /** Prefix and all: what its closing tag must repeat. */
  qname: string;
  children: Node[];
  text: string;
}

const broken = (why: string) => new DmarcRefused("broken", `The report is not well formed XML: ${why}.`);

const PREDEFINED: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };

function decodeText(raw: string): string {
  return raw.replace(/&([^;&\s]{0,12});?/g, (whole, ref: string) => {
    if (!whole.endsWith(";")) throw broken("a bare ampersand");
    if (ref in PREDEFINED) return PREDEFINED[ref]!;
    const m = /^#(?:x([0-9a-fA-F]{1,6})|([0-9]{1,7}))$/.exec(ref);
    if (!m) throw broken(`an entity it does not know (&${ref};)`);
    const code = m[1] !== undefined ? parseInt(m[1], 16) : parseInt(m[2]!, 10);
    if (code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) throw broken("a character reference out of range");
    return String.fromCodePoint(code);
  });
}

const localName = (qname: string) => qname.slice(qname.indexOf(":") + 1);
const NAME = /^[A-Za-z_][\w.:-]*$/;

function readXml(xml: string): Node {
  if (/<!DOCTYPE/i.test(xml) || /<!ENTITY/i.test(xml)) throw new DmarcRefused("doctype", "The report declares a document type or an entity, which a DMARC report never does.");
  const stack: Node[] = [];
  let root: Node | null = null;
  let i = 0;
  const text = (raw: string) => {
    const top = stack[stack.length - 1];
    if (!top) {
      if (raw.trim()) throw broken("text outside the root element");
      return;
    }
    top.text += raw;
  };
  while (i < xml.length) {
    const lt = xml.indexOf("<", i);
    if (lt < 0) {
      text(decodeText(xml.slice(i)));
      break;
    }
    if (lt > i) text(decodeText(xml.slice(i, lt)));
    if (xml.startsWith("<!--", lt)) {
      const end = xml.indexOf("-->", lt + 4);
      if (end < 0) throw broken("an unclosed comment");
      i = end + 3;
    } else if (xml.startsWith("<![CDATA[", lt)) {
      const end = xml.indexOf("]]>", lt + 9);
      if (end < 0) throw broken("an unclosed CDATA section");
      text(xml.slice(lt + 9, end));
      i = end + 3;
    } else if (xml.startsWith("<?", lt)) {
      const end = xml.indexOf("?>", lt + 2);
      if (end < 0) throw broken("an unclosed declaration");
      i = end + 2;
    } else if (xml.startsWith("<!", lt)) {
      throw broken("a declaration a report never has");
    } else {
      const gt = xml.indexOf(">", lt + 1);
      if (gt < 0) throw broken("an unclosed tag");
      const inner = xml.slice(lt + 1, gt);
      i = gt + 1;
      if (inner.startsWith("/")) {
        const name = inner.slice(1).trim();
        const open = stack.pop();
        if (!open || open.qname !== name) throw broken(`a closing tag </${name.slice(0, 40)}> that does not match`);
        if (!stack.length) root = open;
        continue;
      }
      const selfClosing = inner.endsWith("/");
      const body = selfClosing ? inner.slice(0, -1) : inner;
      const name = /^[^\s/]+/.exec(body)?.[0] ?? "";
      if (!NAME.test(name)) throw broken("a tag without a proper name");
      const parent = stack[stack.length - 1];
      if (!parent && root) throw broken("more than one root element");
      const node: Node = { name: localName(name), qname: name, children: [], text: "" };
      if (parent) parent.children.push(node);
      if (selfClosing) {
        if (!parent) root = node;
      } else {
        if (stack.length >= MAX_DEPTH) throw broken("elements nested too deeply");
        stack.push(node);
      }
    }
  }
  if (stack.length) throw broken(`an element <${stack[stack.length - 1]!.name}> left open`);
  if (!root) throw broken("no root element");
  return root;
}

const child = (n: Node | undefined, name: string): Node | undefined => n?.children.find((c) => c.name === name);
const all = (n: Node | undefined, name: string): Node[] => n?.children.filter((c) => c.name === name) ?? [];
const textOf = (n: Node | undefined): string | null => {
  const t = n?.text.trim();
  return t ? t : null;
};

function required(n: Node | undefined, name: string, max: number): string {
  const v = textOf(child(n, name));
  if (!v) throw broken(`no <${name}>`);
  if (v.length > max) throw broken(`a <${name}> longer than ${max} characters`);
  return v;
}

/** A longer one is a reporter's oddity, not a reason to refuse. */
const optional = (n: Node | undefined, name: string, max: number): string | null => textOf(child(n, name))?.slice(0, max) ?? null;

function whole(raw: string | null, what: string, max: number = MAX_INT): number {
  if (!raw || !/^\d{1,10}$/.test(raw)) throw broken(`a <${what}> that is not a whole number`);
  const n = Number(raw);
  if (n > max) throw broken(`a <${what}> too large`);
  return n;
}

/** Ten digits reach the year 2286, past int32's 2038. */
const instant = (n: Node | undefined, what: string) => new Date(whole(textOf(child(n, what)), what, 9_999_999_999) * 1000);

const policyOf = (v: string | null): DmarcPolicy | null => (v === "none" || v === "quarantine" || v === "reject" ? v : null);
const verdictOf = (v: string | null): DmarcVerdict | null => (v === "pass" || v === "fail" ? v : null);
const domainOf = (v: string | null): string | null => (v ? v.toLowerCase().replace(/\.+$/, "").slice(0, 253) || null : null);

/**
 * Only then is a broken or declared document a refused report; anything else goes on to the bounce classifier
 * untouched.
 */
const FEEDBACK = /<(?:[A-Za-z_][\w.-]*:)?feedback[\s>/]/;

/** RFC 7489 appendix C's schema. */
export function parseAggregate(xml: string): DmarcAggregate {
  if (xml.length > DMARC_MAX_XML_BYTES) throw new DmarcRefused("too_large", "The report is larger than a DMARC report can be.");
  if (!FEEDBACK.test(xml)) throw new DmarcRefused("not_aggregate", "This XML is not a DMARC aggregate report.");
  const root = readXml(xml);
  const meta = child(root, "report_metadata");
  const published = child(root, "policy_published");
  if (root.name !== "feedback" || !meta || !published) throw new DmarcRefused("not_aggregate", "This XML is not a DMARC aggregate report.");

  const orgName = required(meta, "org_name", 10_000).slice(0, 255);
  const reportId = required(meta, "report_id", 255);
  const email = textOf(child(meta, "email"));
  const range = child(meta, "date_range");
  const begins = instant(range, "begin");
  const ends = instant(range, "end");
  if (ends < begins) throw broken("a date range that ends before it begins");
  const domain = required(published, "domain", 300).toLowerCase().replace(/\.+$/, "");
  if (!domain || domain.length > 253 || /\s/.test(domain)) throw broken("a <domain> that is no domain");

  const records = all(root, "record");
  if (records.length > DMARC_MAX_ROWS) throw new DmarcRefused("too_large", `The report has more than ${DMARC_MAX_ROWS.toLocaleString("en-GB")} records.`);
  let total = 0;
  const rows = records.map((r): DmarcRow => {
    const row = child(r, "row");
    const evaluated = child(row, "policy_evaluated");
    const ids = child(r, "identifiers");
    const auth = child(r, "auth_results");
    const sourceIp = required(row, "source_ip", 64);
    const messages = whole(textOf(child(row, "count")), "count");
    total += messages;
    if (total > MAX_INT) throw broken("more messages than can be counted");
    const dkim = verdictOf(textOf(child(evaluated, "dkim"))?.toLowerCase() ?? null);
    const spf = verdictOf(textOf(child(evaluated, "spf"))?.toLowerCase() ?? null);
    return {
      sourceIp,
      messages,
      disposition: policyOf(textOf(child(evaluated, "disposition"))?.toLowerCase() ?? null),
      dkim,
      spf,
      passed: dkim === "pass" || spf === "pass",
      headerFrom: domainOf(textOf(child(ids, "header_from"))),
      dkimDomain: domainOf(textOf(child(child(auth, "dkim"), "domain"))),
      spfDomain: domainOf(textOf(child(child(auth, "spf"), "domain"))),
    };
  });

  return {
    orgName,
    orgEmail: email && email.length <= 320 ? email : null,
    reportId,
    begins,
    ends,
    domain,
    policy: policyOf(optional(published, "p", 20)?.toLowerCase() ?? null),
    rows,
  };
}

/** A message's DMARC report, found, unpacked and read; null when it carries no report file (it may be a bounce). */
export async function readDmarcMessage(source: Uint8Array | string): Promise<DmarcAggregate | null> {
  const file = await findDmarcReport(source);
  if (!file) return null;
  return parseAggregate(unpackReport(file));
}
