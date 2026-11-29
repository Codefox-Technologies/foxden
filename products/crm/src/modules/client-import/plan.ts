import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { describeCredentials } from "@codefox/shared/files/credentials.ts";
import { MAX_DOCUMENT_BYTES, prepareContent } from "@/modules/client-record/content";
import { inferKind, offeredKind } from "@/modules/client-record/infer-kind";
import {
  dateInName,
  rawDataReason,
  readDecisionsFile,
  securityFindings,
  signedAgreement,
  titleFor,
  topicsFor,
  type ReadDecision,
  type TopicOption,
} from "./content-rules";
import { ndaSignedOn, readInstance, readOnly, recordDocs, type FennecTools, type InstanceView, type RecordDocs } from "./fennec";
import { dominant, indexCompanies, matchName, mentionCandidates, mentions, type Candidate, type CompanyIndex } from "./match";
import { extOf, fileNameVerdict, isImageFile, isMachineData, stemOf, variantKey, type Verdict } from "./rules";
import { scanRoot, type DirNode, type FileNode } from "./scan";
import { PLAN_FORMAT, PLAN_VERSION, type Plan, type PlanCandidate, type PlanDecision, type PlanFile, type PlanGroup, type PlanProposal } from "./types";

/**
 * `plan`: walk the folders, decide every file, and write nothing to Fennec
 * . Fennec is
 * only read, through `readOnly`, for its lists, its companies and what each
 * company already holds. The plan that comes back is what a person reads,
 * corrects and hands to `apply`.
 */

/** Where an imported document came from, as its `source` says: what makes a re-run find it again. */
export function sourceKey(root: string, relFromRoot: string): string {
  return `imported from ${path.basename(root)}/${relFromRoot}`;
}

/** Folder names that say what is in them went to the client (an outbox, a data room, a "sent" folder). */
const SHARED_FOLDERS = new Set(["sent", "shared", "outbox", "delivered", "deliverables", "published", "to-client", "for-client", "client-facing", "data-room"]);
/**
 * The kinds a client is shown, when they were shared; everything else is internal by default. These three keep
 * their names in the client record's generic seeds, as do `agreement` and `other` below: every other
 * kind comes from Fennec's own inference and the instance's list, never from here.
 */
const CLIENT_KINDS = new Set(["deck", "proposal", "scope"]);
const folderKey = (part: string) => part.toLowerCase().replace(/[\s_]+/g, "-");

/** A source a rendered file was made from, by extension: its words are the document's text. */
const SOURCE_TEXT_EXTS = new Set(["md", "markdown", "txt"]);
const SOURCE_PAGE_EXTS = new Set(["html", "htm"]);
const RENDERED_EXTS = new Set(["pdf", "docx"]);
const SIDECAR_EXTS = new Set(["json", "xmp", "yaml", "yml"]);

/** Numbered images sharing a stem ("deck-01.png" to "deck-19.png") are the pages of something rendered. */
const PAGE_RENDER = /^(.*?)[-_ ]?(\d{1,3})$/;
const PAGE_RENDERS_AT = 3;
const PREVIEW_SUFFIXES = ["-sheet", "-preview", "-thumb", "-thumbnail", "-cover", "-contact-sheet", "_sheet", "_preview", "_thumb"];
/** A folder holding this many images is screenshots or renders, not a few brand assets. */
const IMAGE_SET_AT = 12;

interface Analysed {
  node: FileNode;
  root: string;
  verdict: Verdict;
  sha256?: string;
  text?: string;
  contentType?: string;
  decisions?: ReadDecision[];
  title?: string;
  kind?: string;
  confidential?: boolean;
  confidentialReason?: string;
  agreement?: { signed: boolean; evidence: string | null };
  textFrom?: FileNode;
  mtime?: Date;
}

const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const IMPORT: Verdict = { action: "import", rule: "import", reason: "client material" };

/** Read one file the name rules let through, and decide it from its bytes and text. */
async function analyse(node: FileNode, root: string, siblings: readonly string[], kinds: readonly string[]): Promise<Analysed> {
  const base: Analysed = { node, root, verdict: IMPORT };
  if (node.symlink) return { ...base, verdict: { action: "skip", rule: "link", reason: "a symbolic link: point the importer at what it links to" } };
  const byName = fileNameVerdict(node.name);
  if (byName) return { ...base, verdict: byName };
  if (node.size === 0) return { ...base, verdict: { action: "skip", rule: "empty", reason: "an empty file" } };
  if (node.size > MAX_DOCUMENT_BYTES) {
    return { ...base, verdict: { action: "skip", rule: "too-large", reason: `${(node.size / 1024 / 1024).toFixed(1)} MB, over the ${MAX_DOCUMENT_BYTES / 1024 / 1024} MB one document version holds` } };
  }
  const ext = extOf(node.name);
  // A data file named like a file beside it is that file's sidecar: its generation settings, its metadata.
  if (SIDECAR_EXTS.has(ext)) {
    const stem = stemOf(node.name).toLowerCase();
    const of = siblings.find((s) => s !== node.name && stemOf(s).toLowerCase() === stem && !SIDECAR_EXTS.has(extOf(s)));
    if (of) return { ...base, verdict: { action: "skip", rule: "sidecar", reason: `the data that goes with ${of}, not a document of its own` } };
  }

  const bytes = await readFile(node.abs);
  const mtime = (await stat(node.abs).catch(() => null))?.mtime;
  // Fennec's own arrival step: the same type sniffing, text extraction, checksum and credential scan add_document runs.
  const prepared = await prepareContent({ bytes, fileName: node.name });
  const text = prepared.text;
  const read: Analysed = { ...base, sha256: sha(bytes), text, contentType: prepared.contentType, mtime };

  let parsed: unknown;
  if (ext === "json") {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = undefined;
    }
    const decisions = readDecisionsFile(parsed);
    if (decisions) {
      return { ...read, decisions, verdict: { action: "skip", rule: "decisions-file", reason: `holds ${decisions.length} decision${decisions.length === 1 ? "" : "s"}, recorded as decisions (below) rather than stored as a document` } };
    }
  }
  const dump = rawDataReason(ext, node.size, text, parsed);
  if (dump) return { ...read, verdict: { action: "refuse", rule: "raw-data", reason: dump } };
  if (isMachineData(node.name)) {
    return { ...read, verdict: { action: "skip", rule: "machine-data", reason: `data a program reads (.${ext}), not a document; set action to import to keep it` } };
  }
  if (prepared.findings.length > 0) {
    return {
      ...read,
      verdict: {
        action: "refuse",
        rule: "credential-content",
        reason: `something shaped like a credential in its text: ${describeCredentials(prepared.findings)}. Kept out; set action to import to store it anyway, confidential and internal, with each credential removed from its text`,
      },
    };
  }
  return { ...read, ...judged(node.name, text, prepared.contentType, kinds) };
}

/** Kind, title, confidential and agreement, from the name, the type and the text, as add_document will see them. */
function judged(fileName: string, text: string, contentType: string, kinds: readonly string[], givenTitle?: string): Partial<Analysed> {
  const title = givenTitle ?? titleFor(fileName, /\.(md|markdown)$/i.test(fileName) ? text : null);
  const kind = offeredKind(inferKind({ title, fileName, contentType, text }), kinds);
  const findings = securityFindings(text);
  const agreement = kind === "agreement" ? signedAgreement(fileName, text) : null;
  return {
    title,
    kind,
    confidential: findings.confidential,
    ...(findings.reason ? { confidentialReason: findings.reason } : {}),
    ...(agreement?.nda ? { agreement: { signed: agreement.signed, evidence: agreement.evidence } } : {}),
  };
}

/** The rules that need a file's neighbours: a rendering and its source, page renders, a folder of screenshots. */
async function siblingRules(files: Analysed[], kinds: readonly string[]): Promise<void> {
  const candidates = () => files.filter((f) => f.verdict.action === "import");
  // A rendering and the page or Markdown it was made from carry the same words: a credential in one keeps both out.
  // A walkthrough script's PDF held a password column its HTML page held too, unseen in the markup.
  const PAIRABLE = new Set([...RENDERED_EXTS, ...SOURCE_TEXT_EXTS, ...SOURCE_PAGE_EXTS]);
  for (const held of files.filter((f) => f.verdict.rule === "credential-content" && PAIRABLE.has(extOf(f.node.name)))) {
    const stem = stemOf(held.node.name).toLowerCase();
    for (const twin of candidates().filter((f) => PAIRABLE.has(extOf(f.node.name)) && stemOf(f.node.name).toLowerCase() === stem)) {
      twin.verdict = { action: "refuse", rule: "credential-content", reason: `the same words as ${held.node.name}, which holds something shaped like a credential: kept out with it` };
    }
  }
  for (const rendered of candidates().filter((f) => RENDERED_EXTS.has(extOf(f.node.name)))) {
    const stem = stemOf(rendered.node.name).toLowerCase();
    const source = candidates().find((f) => f !== rendered && stemOf(f.node.name).toLowerCase() === stem && (SOURCE_TEXT_EXTS.has(extOf(f.node.name)) || SOURCE_PAGE_EXTS.has(extOf(f.node.name))));
    if (!source) continue;
    if (SOURCE_TEXT_EXTS.has(extOf(source.node.name))) {
      // The PDF is what was made and sent; the Markdown is its words. One document, as add_document keeps both:
      // the file, with the given text as the version's text. Both already passed the credential scan on their own.
      // Fennec refuses a file it cannot read when text comes with it: then the two stay two documents.
      const prepared = await prepareContent({ bytes: await readFile(rendered.node.abs), text: source.text ?? "", fileName: rendered.node.name }).catch(() => null);
      if (!prepared) {
        rendered.verdict = { ...IMPORT, reason: `its text could not be read, so ${source.node.name} is imported beside it as a document of its own` };
        continue;
      }
      const title = titleFor(source.node.name, source.text ?? null);
      Object.assign(rendered, judged(rendered.node.name, prepared.text, prepared.contentType, kinds, title), { textFrom: source.node });
      source.verdict = { action: "skip", rule: "paired-source", reason: `the words of ${rendered.node.name}, imported with it as its text` };
    } else {
      source.verdict = { action: "skip", rule: "paired-source", reason: `the page ${rendered.node.name} was printed from; the PDF is imported` };
    }
  }

  // An image of a PDF beside it ("deck.png", "deck-sheet.png", "deck-preview.png") is its preview, not a document of its own.
  const pdfStems = files.filter((f) => extOf(f.node.name) === "pdf").map((f) => stemOf(f.node.name).toLowerCase());
  for (const img of candidates().filter((f) => isImageFile(f.node.name))) {
    const stem = stemOf(img.node.name).toLowerCase();
    const of = pdfStems.find((p) => stem === p || PREVIEW_SUFFIXES.some((s) => stem === `${p}${s}`));
    if (of) img.verdict = { action: "skip", rule: "preview", reason: `a picture of ${of}.pdf (its preview or contact sheet): the PDF is the document` };
  }

  const images = candidates().filter((f) => isImageFile(f.node.name));
  const byStem = new Map<string, Analysed[]>();
  for (const img of images) {
    const m = stemOf(img.node.name).match(PAGE_RENDER);
    if (!m) continue;
    const key = m[1]!.toLowerCase();
    byStem.set(key, [...(byStem.get(key) ?? []), img]);
  }
  for (const [stem, run] of byStem) {
    if (run.length < PAGE_RENDERS_AT) continue;
    const names = run.map((r) => r.node.name).sort();
    for (const img of run) {
      img.verdict = { action: "skip", rule: "page-renders", reason: `one of ${run.length} numbered page images${stem ? ` of "${stem}"` : ""} (${names[0]} to ${names[names.length - 1]}): import the document they show instead` };
    }
  }
  const left = candidates().filter((f) => isImageFile(f.node.name));
  if (left.length >= IMAGE_SET_AT) {
    for (const img of left) {
      img.verdict = { action: "skip", rule: "image-set", reason: `one of ${left.length} images in this folder (screenshots or renders): set action to import on the few worth keeping` };
    }
  }
}

interface Assignment {
  company: Candidate;
  /** The folder the company was decided at, from the root. */
  folderRel: string;
  how: string;
}

/** The plan's view of a folder: its company (decided here or above), and why not when it has none. */
interface DirView {
  node: DirNode;
  root: string;
  assignment: Assignment | null;
  candidates: Candidate[];
  house: string | null;
  /** Companies this folder's name, or a parent's, holds only in part: never chosen by what its files say. */
  partly: ReadonlySet<string>;
}

/**
 * The company a folder's own files are about, when nearly all of them say so:
 * a file votes for each company it names at least twice (ten letters to one
 * client are ten votes, not one long one), and a company wins with three
 * votes, three quarters of the files with text, and three times the votes of
 * any other. Only the folder's own files vote: a folder of clients' folders
 * must never be claimed whole by its busiest client.
 */
function folderVote(files: Analysed[], index: CompanyIndex): { winner: Candidate | null; votes: Map<string, number> } {
  const votes = new Map<string, number>();
  const readable = files.filter((f) => f.verdict.action === "import" && f.text);
  for (const f of readable) {
    for (const [id, n] of mentions(index, f.text!)) if (n >= 2) votes.set(id, (votes.get(id) ?? 0) + 1);
  }
  const top = dominant(votes, index, 3);
  const [, count] = [...votes].sort((a, b) => b[1] - a[1])[0] ?? [];
  const winner = top && count !== undefined && count >= readable.length * 0.75 ? { ...top, how: `${count} of its ${readable.length} files with text name ${top.name}` } : null;
  return { winner, votes };
}

function assignDirs(
  node: DirNode,
  root: string,
  inherited: Assignment | null,
  index: CompanyIndex,
  analysed: Map<string, Analysed>,
  out: DirView[],
  held: ReadonlySet<string> = new Set(),
): void {
  const named = matchName(index, node.name);
  // A company the folder's name holds only in part stays a candidate, here and below: its files may be about a longer name.
  const partly = new Set([...held, ...named.candidates.map((c) => c.id)]);
  let assignment = inherited;
  // A folder's own name decides it; inside a client's folder only a folder that names another client whole moves.
  if (named.company && (!inherited || named.company.id !== inherited.company.id)) {
    assignment = { company: named.company, folderRel: node.rel, how: named.company.how };
  }
  let candidates = named.candidates;
  if (!assignment && !named.house) {
    const own = node.files.map((f) => analysed.get(f.abs)).filter((a): a is Analysed => !!a);
    const { winner, votes } = folderVote(own, index);
    // A name holding the instance's own brand is never voted to a client: its candidates are listed instead.
    if (winner && !named.brand && !partly.has(winner.id)) {
      assignment = { company: winner, folderRel: node.rel, how: winner.how };
    } else {
      candidates = [...candidates, ...mentionCandidates(votes, index).map((c) => ({ ...c, how: c.how.replace(/named (\d+) times? in the text/, "named twice or more in $1 of its files") }))];
    }
  }
  out.push({ node, root, assignment, candidates, house: named.house, partly });
  for (const d of node.dirs) if (!d.verdict) assignDirs(d, root, assignment, index, analysed, out, partly);
}

interface PlanOptions {
  /** Called with a line of progress, for a long walk. */
  progress?: (line: string) => void;
  now?: Date;
}

const toCandidate = (c: Candidate): PlanCandidate => ({ id: c.id, name: c.name, how: c.how });
const relTo = (from: string, to: string) => (from ? path.posix.relative(from, to) : to);

/** Read the folders and the instance, and decide everything. Writes nothing anywhere. */
export async function buildPlan(roots: readonly string[], fennec: FennecTools, opts: PlanOptions = {}): Promise<Plan> {
  const tools = readOnly(fennec);
  const instance: InstanceView = await readInstance(tools);
  const index = indexCompanies(instance.companies, instance.brands);
  const progress = opts.progress ?? (() => {});

  const trees: Array<{ root: string; tree: DirNode }> = [];
  for (const raw of roots) {
    const root = path.resolve(raw);
    progress(`walking ${root}`);
    trees.push({ root, tree: await scanRoot(root) });
  }

  // Read every file the name rules let through, folder by folder, then the rules that need neighbours.
  const analysed = new Map<string, Analysed>();
  const walkDirs = function* (node: DirNode): Generator<DirNode> {
    yield node;
    for (const d of node.dirs) if (!d.verdict) yield* walkDirs(d);
  };
  for (const { root, tree } of trees) {
    for (const dir of walkDirs(tree)) {
      const names = dir.files.map((f) => f.name);
      const here: Analysed[] = [];
      for (const f of dir.files) {
        const a = await analyse(f, root, names, instance.documentKinds).catch(
          (err): Analysed => ({ node: f, root, verdict: { action: "skip", rule: "unreadable", reason: `could not be read: ${(err as Error).message}` } }),
        );
        here.push(a);
        analysed.set(f.abs, a);
      }
      await siblingRules(here, instance.documentKinds);
    }
    progress(`read ${analysed.size} files`);
  }

  const views: DirView[] = [];
  for (const { root, tree } of trees) assignDirs(tree, root, null, index, analysed, views);

  // Exact duplicates: one copy is imported, the one in a client's folder before one nobody claimed.
  const groupsByKey = new Map<string, PlanGroup>();
  const fileEntries: Array<{ group: PlanGroup; entry: PlanFile; analysed?: Analysed }> = [];
  const groupFor = (root: string, folderRel: string, company: Candidate | null, view: DirView, how: string): PlanGroup => {
    const key = `${root}\u0000${folderRel}\u0000${company?.id ?? ""}`;
    let g = groupsByKey.get(key);
    if (!g) {
      g = {
        root,
        folder: folderRel,
        companyId: company?.id ?? null,
        companyName: company?.name ?? null,
        match: company ? how : view.house ? `names the instance's own brand (${view.house}): house material, not one client's` : view.candidates.length ? "no clear company: choose one of the candidates, or leave it" : "no company in this instance matches it",
        candidates: company ? [] : view.candidates.map(toCandidate),
        dealId: null,
        dealTitle: null,
        dealMatch: "",
        files: [],
        decisions: [],
        proposals: [],
      };
      groupsByKey.set(key, g);
    }
    return g;
  };

  for (const view of views) {
    const { node, root, assignment } = view;
    for (const d of node.dirs.filter((x) => x.verdict)) {
      const group = groupFor(root, assignment?.folderRel ?? node.rel, assignment?.company ?? null, view, assignment?.how ?? "");
      fileEntries.push({
        group,
        entry: {
          path: `${relTo(group.folder, d.rel)}/`,
          action: d.verdict!.action,
          rule: d.verdict!.rule,
          reason: d.verdict!.reason,
          fileCount: d.fileCount,
          ...(d.credentialFiles.length ? { credentialFiles: d.credentialFiles } : {}),
        },
      });
    }
    for (const f of node.files) {
      const a = analysed.get(f.abs)!;
      let company = assignment?.company ?? null;
      let matchedBy: string | undefined;
      let fileCandidates: Candidate[] = [];
      if (!company) {
        const byName = matchName(index, f.name, true);
        const byText = a.text && a.verdict.action === "import" ? dominant(mentions(index, a.text), index) : null;
        if (byName.company) {
          company = byName.company;
          matchedBy = `its name: ${byName.company.how}`;
        } else if (byText && !byName.brand && !view.partly.has(byText.id) && !byName.candidates.some((c) => c.id === byText.id)) {
          company = byText;
          matchedBy = `its text: ${byText.how}`;
        } else {
          fileCandidates = [...byName.candidates, ...(a.text ? mentionCandidates(mentions(index, a.text), index) : [])];
          if (byName.house) matchedBy = `names the instance's own brand (${byName.house}): house material`;
        }
      }
      const folderRel = assignment?.folderRel ?? node.rel;
      const group = groupFor(root, folderRel, company, view, assignment?.how ?? (company ? `matched file by file` : ""));
      const entry: PlanFile = {
        path: relTo(group.folder, f.rel),
        action: a.verdict.action,
        rule: a.verdict.rule,
        reason: a.verdict.reason,
        ...(f.symlink ? {} : { sizeBytes: f.size }),
        ...(a.sha256 ? { sha256: a.sha256 } : {}),
        ...(matchedBy ? { matchedBy } : {}),
      };
      if (!company && a.verdict.action === "import") {
        entry.reason = fileCandidates.length
          ? `would import once a company is chosen (candidates: ${fileCandidates.slice(0, 3).map((c) => `${c.name}, ${c.how}`).join("; ")})`
          : "would import once a company is chosen";
      }
      fileEntries.push({ group, entry, analysed: a });
    }
  }

  const bySha = new Map<string, Array<{ group: PlanGroup; entry: PlanFile; analysed?: Analysed }>>();
  for (const fe of fileEntries) {
    if (fe.entry.action !== "import" || !fe.entry.sha256) continue;
    bySha.set(fe.entry.sha256, [...(bySha.get(fe.entry.sha256) ?? []), fe]);
  }
  for (const copies of bySha.values()) {
    if (copies.length < 2) continue;
    // The copy in a client's folder, then one that carries its Markdown's words, then the oldest:
    // "deck (1).pdf" is the copy of "deck.pdf", not the other way round.
    const age = (fe: (typeof copies)[number]) => fe.analysed?.mtime?.getTime() ?? 0;
    const worded = (fe: (typeof copies)[number]) => Number(!fe.analysed?.textFrom);
    const keeper = [...copies].sort((a, b) => Number(!a.group.companyId) - Number(!b.group.companyId) || worded(a) - worded(b) || age(a) - age(b))[0]!;
    const where = `${path.basename(keeper.group.root)}/${path.posix.join(keeper.group.folder, keeper.entry.path)}`;
    for (const fe of copies) {
      if (fe === keeper) continue;
      fe.entry.action = "skip";
      fe.entry.rule = "duplicate";
      fe.entry.reason = `the same file as ${where}, which is imported`;
      // Its Markdown was to be its text; say what happened to it instead.
      const source = fe.analysed?.textFrom && fileEntries.find((x) => x.analysed?.node === fe.analysed!.textFrom);
      if (source) source.entry.reason = `the words of ${fe.analysed!.node.name}, which is skipped as the same file as ${where}`;
    }
  }

  // What each matched company already holds, and its deal.
  const docsOf = new Map<string, RecordDocs>();
  for (const group of groupsByKey.values()) {
    if (!group.companyId) continue;
    if (!docsOf.has(group.companyId)) docsOf.set(group.companyId, await recordDocs(tools, group.companyId));
    const deals = instance.openDeals.get(group.companyId) ?? [];
    if (deals.length === 1) {
      group.dealId = deals[0]!.id;
      group.dealTitle = deals[0]!.title;
      group.dealMatch = "the company's one open deal";
    } else if (deals.length > 1) {
      group.dealMatch = `${deals.length} open deals: set dealId to the one these files are about, or leave them on the company`;
      group.dealCandidates = deals;
    } else {
      group.dealMatch = "no open deal: the files go on the company";
    }
  }

  const ndaChecked = new Map<string, string | null>();
  for (const { group, entry, analysed: a } of fileEntries) {
    group.files.push(entry);
    if (!a) continue;
    const relFromRoot = path.posix.join(group.folder, entry.path);
    if (entry.action === "import") {
      const docs = group.companyId ? docsOf.get(group.companyId) : undefined;
      const onRecord = entry.sha256 ? docs?.bySha.get(entry.sha256) : undefined;
      const sameSource = docs?.bySource.get(sourceKey(group.root, relFromRoot));
      if (onRecord) {
        entry.action = "skip";
        entry.rule = "on-record";
        entry.reason = `already on the record as “${onRecord.title}”${onRecord.version > 1 ? `, version ${onRecord.version}` : ""} (${onRecord.id})`;
        entry.existingDocumentId = onRecord.id;
        continue;
      }
      const shared = path.resolve(group.root, relFromRoot).split(path.sep).some((part) => SHARED_FOLDERS.has(folderKey(part)));
      // A picture named "deck-sheet.png" is a picture of a deck: only the document itself is shown to a client.
      const audience = shared && CLIENT_KINDS.has(a.kind ?? "") && !a.confidential && !isImageFile(a.node.name) ? "client" : "internal";
      const sent = audience === "client" && path.resolve(group.root, relFromRoot).split(path.sep).some((part) => folderKey(part) === "sent");
      Object.assign(entry, {
        title: a.title,
        kind: a.kind,
        guessedKind: a.kind,
        audience,
        confidential: !!a.confidential,
        ...(a.confidentialReason ? { confidentialReason: a.confidentialReason } : {}),
        ...(sent ? { status: "sent" } : {}),
        ...(a.textFrom ? { textFrom: relTo(group.folder, a.textFrom.rel) } : {}),
        ...(sameSource ? { existingDocumentId: sameSource.id } : {}),
      });
      entry.reason = sameSource
        ? `changed since it was imported: becomes version ${sameSource.version + 1} of “${sameSource.title}” (${sameSource.id})`
        : audience === "client"
          ? `a ${a.kind} in a folder that went to the client, so the client may see it`
          : entry.reason;

      if (a.agreement?.signed && group.companyId) {
        let already: string | null = null;
        if (group.dealId) {
          if (!ndaChecked.has(group.dealId)) ndaChecked.set(group.dealId, await ndaSignedOn(tools, group.dealId).catch(() => null));
          already = ndaChecked.get(group.dealId) ?? null;
        }
        const proposal: PlanProposal = {
          type: "nda_signed",
          file: entry.path,
          dealId: group.dealId,
          happenedAt: dateInName(path.posix.basename(entry.path)) ?? (a.mtime ?? opts.now ?? new Date()).toISOString().slice(0, 10),
          evidence: `a signed NDA (${a.agreement.evidence})`,
          accept: false,
          ...(already
            ? { note: `the deal's NDA is already marked signed (${already}): nothing to do` }
            : group.dealId
              ? { note: "set accept to true to mark the deal's NDA signed with this agreement" }
              : { note: "the company has no single open deal: set dealId to the deal it was signed for, then accept" }),
        };
        group.proposals.push(proposal);
      }
    }
    if (a.decisions) {
      a.decisions.forEach((d, i) => group.decisions.push(planDecision(d, i, entry.path, sourceKey(group.root, relFromRoot), group, instance.decisionTopics, instance.currencies)));
    }
  }

  groupVariants(fileEntries);

  const groups = [...groupsByKey.values()]
    .map((g) => ({ ...g, files: g.files.sort((a, b) => a.path.localeCompare(b.path)) }))
    .sort((a, b) => Number(!a.companyId) - Number(!b.companyId) || (a.companyName ?? "").localeCompare(b.companyName ?? "") || a.root.localeCompare(b.root) || a.folder.localeCompare(b.folder));

  return {
    format: PLAN_FORMAT,
    version: PLAN_VERSION,
    createdAt: (opts.now ?? new Date()).toISOString(),
    against: fennec.against,
    instance: { maxBytes: MAX_DOCUMENT_BYTES, documentKinds: instance.documentKinds, decisionTopics: instance.decisionTopics.map((t) => ({ value: t.value, label: t.label ?? null })) },
    roots: trees.map((t) => t.root),
    groups,
  };
}

/**
 * Variants as versions: files in one folder whose names differ
 * only by a version or export suffix (`deck.pdf`, `deck-v2.pdf`,
 * `deck-final.pdf`) are one document, oldest first by modification time. Run
 * after duplicates and the record are checked, so an exact copy is still a
 * duplicate and a version already on the record anchors the chain: a new
 * `deck-v4.pdf` is the next version of the document the first three made.
 * Each later file names its first in `versionOf`; deleting that splits it off.
 */
function groupVariants(entries: ReadonlyArray<{ group: PlanGroup; entry: PlanFile; analysed?: Analysed }>): void {
  const chains = new Map<PlanGroup, Map<string, Array<{ entry: PlanFile; mtime: number }>>>();
  for (const { group, entry, analysed: a } of entries) {
    if (!a || entry.path.endsWith("/")) continue;
    const anchor = entry.rule === "on-record" && !!entry.existingDocumentId;
    if (entry.action !== "import" && !anchor) continue;
    const key = `${path.posix.dirname(entry.path)}/${variantKey(path.posix.basename(entry.path))}`;
    const byKey = chains.get(group) ?? new Map<string, Array<{ entry: PlanFile; mtime: number }>>();
    byKey.set(key, [...(byKey.get(key) ?? []), { entry, mtime: a.mtime?.getTime() ?? 0 }]);
    chains.set(group, byKey);
  }
  for (const byKey of chains.values()) {
    for (const members of byKey.values()) {
      if (members.length < 2 || !members.some((m) => m.entry.action === "import")) continue;
      members.sort((a, b) => a.mtime - b.mtime || a.entry.path.localeCompare(b.entry.path));
      const head = members[0]!.entry;
      const names = members.map((m) => path.posix.basename(m.entry.path));
      head.versionRank = 1;
      if (head.action === "import") head.reason = `the first of ${members.length} versions of one document (${names.join(", ")}), oldest first by date modified; ${head.reason}`;
      members.slice(1).forEach(({ entry }, i) => {
        entry.versionOf = head.path;
        entry.versionRank = i + 2;
        if (entry.action === "import") {
          entry.reason = `version ${i + 2} of the document ${head.path} starts (the same name but for its suffix, and newer); delete versionOf to keep it as a document of its own`;
        }
      });
    }
  }
}

/** A calendar date or an instant, as record_decision takes it: a date alone is noon UTC, so it stays that day wherever the reader is. */
function decidedAtOf(date: string | null): string | null {
  if (!date) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(date)) return `${date}T12:00:00Z`;
  const t = new Date(date);
  return Number.isNaN(t.getTime()) ? null : t.toISOString();
}

function planDecision(d: ReadDecision, index: number, from: string, source: string, group: PlanGroup, offered: readonly TopicOption[], currencies: readonly string[]): PlanDecision {
  const { topics, guessed, mapping } = topicsFor(d, offered, currencies);
  const unmapped = mapping.filter((m) => m.how === "no topic here matches it").map((m) => m.from);
  const decidedAt = decidedAtOf(d.date);
  const notes: string[] = [];
  if (!d.decidedBy) notes.push("says nothing about who decided: set decidedBy to the person, then record");
  if (d.date && !decidedAt) notes.push(`“${d.date}” is not a date, so it is recorded as decided now`);
  if (unmapped.length) notes.push(`${unmapped.join(", ")} ${unmapped.length === 1 ? "is not a topic" : "are not topics"} here; filed as ${topics.join(", ")}`);
  return {
    from,
    index,
    topics,
    topicsGuessed: guessed,
    topicMapping: mapping,
    decision: d.decision,
    decidedBy: d.decidedBy,
    decidedAt,
    reason: d.reason,
    source: d.source ?? `${source} #${index + 1}`,
    scope: d.scope ?? (group.dealId ? "deal" : "company"),
    record: !!d.decidedBy,
    ...(notes.length ? { note: notes.join("; ") } : {}),
  };
}
