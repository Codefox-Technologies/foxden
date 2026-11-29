import { createHash } from "node:crypto";
import { reader } from "@/modules/client-record/content";
import { DECISION_TOPICS, DOCUMENT_KINDS } from "@/modules/client-record/vocabulary";
import { READ_TOOLS, type FennecTools } from "./fennec";

/**
 * A faked Fennec for the importer's tests: the tools the
 * importer calls, kept in memory the way the real ones describe them, so a
 * second apply sees what the first one wrote. Not a test file itself, so the
 * suites that share it do not run each other.
 */

// The client record's lists as Fennec ships them, taken from its vocabulary rather than typed again here.
const KINDS: string[] = [...DOCUMENT_KINDS];
const TOPICS: string[] = [...DECISION_TOPICS];
export const sha = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");

interface FakeDoc {
  id: string;
  companyId: string;
  dealId: string | null;
  title: string;
  kind: string;
  audience: string;
  confidential: boolean;
  status: string;
  source: string | null;
  versions: Array<{ id: string; version: number; sha256: string; text?: string }>;
}

export class FakeFennec implements FennecTools {
  readonly against = "a fake Fennec";
  calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  docs: FakeDoc[] = [];
  /** Documents list_documents leaves out, as a listing this key may not see, or one read before a run alongside wrote. */
  unlisted = new Set<string>();
  decisions: Array<Record<string, unknown>> = [];
  milestones: Array<{ dealId: string; step: string; happenedAt: string; voided: boolean }> = [];
  private n = 0;
  companies = [
    { id: "cmp_acme", name: "Acme Holdings (Pty) Ltd", website: "https://acme.example" },
    { id: "cmp_ibm", name: "International Business Machines", aliases: ["Big Blue"] },
    { id: "cmp_globex", name: "Globex Corporation Worldwide", website: "globex.co.za" },
    { id: "cmp_apexf", name: "Apex Foods" },
    { id: "cmp_apexc", name: "Apex Rigging" },
  ];
  deals = [{ id: "dl_acme", title: "Acme rollout", companyId: "cmp_acme" }];

  async call(name: string, args: Record<string, unknown> = {}): Promise<unknown> {
    this.calls.push({ name, args });
    const id = (p: string) => `${p}_${++this.n}`;
    switch (name) {
      case "list_picklists": {
        // The two option lists as list_picklists gives them; this instance calls its price topic Commercials.
        const lists = [
          { list: "document_kind", options: KINDS.map((key, i) => ({ key, label: key, position: i + 1, active: true })) },
          { list: "decision_topic", options: TOPICS.map((key, i) => ({ key, label: key === "price" ? "Commercials" : key, position: i + 1, active: true })) },
        ];
        return args.list ? lists.filter((l) => l.list === args.list) : lists;
      }
      case "list_companies":
        return this.companies.slice(Number(args.offset ?? 0), Number(args.offset ?? 0) + Number(args.limit ?? 200)).map((c) => ({ company: { id: c.id, name: c.name, website: c.website ?? null }, aliases: c.aliases ?? [], contactCount: 0, openDeals: 0 }));
      case "list_deals":
        return { rows: Number(args.offset ?? 0) === 0 ? this.deals.map((d) => ({ ...d, status: "open" })) : [], total: this.deals.length };
      case "list_brands":
        return [{ id: "brd_1", name: "Our Studio" }];
      case "list_documents": {
        const rows = this.docs
          .filter((d) => d.companyId === args.companyId && !this.unlisted.has(d.id))
          .map((d) => ({ id: d.id, title: d.title, source: d.source, latestVersion: d.versions[d.versions.length - 1] }));
        return { rows: rows.slice(Number(args.offset ?? 0), Number(args.offset ?? 0) + Number(args.limit ?? 50)), total: rows.length };
      }
      case "add_document": {
        const bytes = Buffer.from(String(args.fileBase64), "base64");
        // As Fennec does: the same content as a document's latest version, on the same company and deal, writes nothing.
        const same = this.docs.find((d) => d.companyId === args.companyId && d.dealId === ((args.dealId as string) ?? null) && d.versions[d.versions.length - 1]!.sha256 === sha(bytes));
        if (same) return { id: same.id, versionId: same.versions[same.versions.length - 1]!.id, version: same.versions.length, kind: same.kind, confidential: same.confidential, audience: same.audience, unchanged: true };
        const doc: FakeDoc = {
          id: id("dcm"),
          companyId: String(args.companyId),
          dealId: (args.dealId as string) ?? null,
          title: String(args.title),
          kind: (args.kind as string) ?? "guessed-by-fennec",
          audience: String(args.audience ?? "internal"),
          confidential: !!args.confidential,
          status: String(args.status ?? "draft"),
          source: (args.source as string) ?? null,
          versions: [{ id: id("dcv"), version: 1, sha256: sha(bytes), text: args.text as string | undefined }],
        };
        this.docs.push(doc);
        return { id: doc.id, versionId: doc.versions[0]!.id, version: 1, kind: doc.kind, confidential: doc.confidential, audience: doc.audience };
      }
      case "get_document": {
        const doc = this.docs.find((d) => d.id === args.id)!;
        const v = args.version ? doc.versions.find((x) => x.version === args.version)! : doc.versions[doc.versions.length - 1]!;
        return { id: doc.id, title: doc.title, version: v.version, versionId: v.id, sha256: v.sha256, text: "", more: false };
      }
      case "add_document_version": {
        const doc = this.docs.find((d) => d.id === args.documentId)!;
        const digest = sha(Buffer.from(String(args.fileBase64), "base64"));
        const latest = doc.versions[doc.versions.length - 1]!;
        if (latest.sha256 === digest) return { versionId: latest.id, version: latest.version, unchanged: true };
        const v = { id: id("dcv"), version: doc.versions.length + 1, sha256: digest };
        doc.versions.push(v);
        return { versionId: v.id, version: v.version };
      }
      case "list_decisions":
        return { rows: this.decisions.filter((d) => d.companyId === args.companyId || this.deals.some((x) => x.id === d.dealId && x.companyId === args.companyId)) };
      case "record_decision":
        this.decisions.push({ ...args, companyId: args.companyId ?? this.deals.find((d) => d.id === args.dealId)?.companyId, dealId: args.dealId ?? null });
        return { id: id("dcn"), superseded: [] };
      case "list_milestones":
        return this.milestones.filter((m) => m.dealId === args.dealId);
      case "mark_opportunity_milestone":
        this.milestones.push({ dealId: String(args.dealId), step: String(args.step), happenedAt: String(args.happenedAt), voided: false });
        return { id: id("ms") };
      default:
        throw new Error(`the fake has no ${name}`);
    }
  }

  writes() {
    return this.calls.filter((c) => !READ_TOOLS.has(c.name));
  }
}

/**
 * Each distinct document read once, in the real reading worker, and the same
 * read again answered from memory. These suites plan and apply
 * one tree over and over, and every read is a new process: plan-apply.test.ts
 * made 193 reads of 50 distinct documents, and they were nearly all of its
 * time. The reader's answer depends only on what it is given (the bytes, the
 * text and the options, all in the key), so a file a test changes is new
 * bytes and is read for real; an answer about the machine (out of time, out
 * of memory, crashed) is never kept. Returns what puts the real reader back.
 */
export function readEachDocumentOnce(): () => void {
  const real = reader.read;
  const answers = new Map<string, Awaited<ReturnType<typeof real>>>();
  reader.read = async (input, opts) => {
    const key = JSON.stringify({ bytes: input.bytes ? sha(Buffer.from(input.bytes)) : null, text: input.text ?? null, opts });
    const kept = answers.get(key);
    if (kept) return structuredClone(kept);
    const answer = await real(input, opts);
    if (!("error" in answer && answer.error === "unreadable" && answer.reason !== "parse")) answers.set(key, structuredClone(answer));
    return answer;
  };
  return () => {
    reader.read = real;
  };
}


/**
 * A one-page PDF a PDF reader can open, saying `words`: Fennec
 * now refuses a file it cannot read when text is sent with it, so a test of a
 * rendering and its source needs a real rendering. Offsets are counted, so
 * the cross-reference table is exact.
 */
export function minimalPdf(words: string): Buffer {
  const stream = `BT /F1 18 Tf 20 60 Td (${words.replace(/[()\\]/g, "")}) Tj ET`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 144] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}
