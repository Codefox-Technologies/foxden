/**
 * Imports client material by plan (`fennec-client-import-plan` v1) into one space per Fennec company.
 * - A company's space is made if missing, on the `org` rung, or on `admins` when any of its material is
 * confidential, since the space is what keeps it to admins. A confidential file bound for a wider space is
 * skipped.
 * - A plan's version chain is one page. It stops at its first file that cannot be imported, so versions
 * never come out of order.
 * - Relative links become `[[Title|text]]` only within the same client; one to another client's material
 * stays as written and is reported.
 * - Every file's SHA-256 is checked against the plan: a mismatch, a missing file, or one with an uncleared
 * `review` note is skipped and reported.
 * - Each version keeps its file's own time, never the moment of the import.
 * - Idempotent: a page is found by its plan path (`pages.import_key`), a file by its bytes' hash. A dry
 * run writes nothing.
 * - Only an admin imports, and never into a client space they cannot edit.
 */
import { createHash } from "node:crypto";
import { sha256Hex } from "@codefox/shared/auth/tokens.ts";
import { isUtf8 } from "node:buffer";
import { createReadStream } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { spaceRightIncludes } from "@codefox/shared/access";
import { and, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod/v3";
import { getDb, type Db, type Tx } from "@/lib/db/client";
import { withPageLock } from "@/lib/doc/log";
import { audit, pages, spaces, versions, type ClientMeta } from "@/lib/db/schema";
import { holdBlob, storeBlob } from "@/lib/files/blobs";
import { blobStore, StoreRefusal, type BlobStore } from "@/lib/files/store";
import { maxFileBytes, safeFileName } from "@/lib/files/upload";
import { newId } from "@/lib/ids";
import { parseDoc, type ParsedLink } from "@/lib/links/parse";
import { resolveImportedLinks } from "@/lib/links/write";
import { insertPage } from "@/lib/pages/write";
import { classificationOf, moreRestricted } from "@/lib/pages/classification";
import { getSpace, type Viewer } from "@/lib/spaces/access";
import { slugify } from "@/lib/spaces/slug";
import { linkedRecordChanged } from "@/lib/spaces/logo";
import { companyType } from "@/lib/spaces/types";
import { createSpace } from "@/lib/spaces/write";
import { pageAccess } from "@/lib/write/access";
import { insertVersion } from "@/lib/write/versions";
import { markUntrusted } from "@/lib/write/untrusted";
import { markImported } from "@/lib/pages/renditions";
import { importLinks, noLinks, SpaceTitles, type LinkAnswer, type LinkCounts } from "./links";
import { adminImporter } from "./operator";
import { dropTitleHeading, fileTitle, humanise, importedDocTitle, sharedTitles } from "./titles";

const PlanFile = z
  .object({
    path: z.string().min(1),
    action: z.enum(["import", "skip", "refuse"]),
    rule: z.string(),
    reason: z.string(),
    sha256: z.string().regex(/^[0-9a-f]{64}$/).optional(),
    title: z.string().optional(),
    kind: z.string().nullable().optional(),
    audience: z.enum(["internal", "client"]).optional(),
    confidential: z.boolean().optional(),
    versionOf: z.string().nullable().optional(),
    versionRank: z.number().int().nullable().optional(),
    pairedWith: z.string().optional(),
    cut: z.enum(["open", "locked"]).optional(),
    review: z.string().optional(),
    credentialFiles: z.array(z.string()).optional(),
    /** When the file last changed, if a plan says (else its time on disk). */
    modifiedAt: z.string().datetime({ offset: true }).optional(),
    /** The file (skipped as `paired-source`) whose words are this one's text: a link to it names this one's page. */
    textFrom: z.string().optional(),
  })
  .passthrough();
type PlanFile = z.infer<typeof PlanFile>;

const PlanGroup = z
  .object({
    root: z.string().min(1),
    folder: z.string(),
    companyId: z.string().nullable(),
    companyName: z.string().nullable(),
    dealId: z.string().nullable(),
    files: z.array(PlanFile),
    /** A group a person marks confidential gets the narrower rung too. */
    confidential: z.boolean().optional(),
  })
  .passthrough();
type PlanGroup = z.infer<typeof PlanGroup>;

const Plan = z
  .object({ format: z.literal("fennec-client-import-plan"), version: z.literal(1), createdAt: z.string(), groups: z.array(PlanGroup) })
  .passthrough();
type Plan = z.infer<typeof Plan>;

interface ClientReport {
  companyId: string;
  name: string;
  space: { outcome: "existing" | "create" | "created" | "refused"; slug: string | null; visibility: string | null; note?: string };
  pages: number;
  versions: number;
  folders: number;
  upToDate: number;
  /** Relative links (`links.ts`): those that now name a page, those this run rewrote, those left as written. */
  links: LinkCounts;
}

export interface ClientPlanReport {
  ok: true;
  dryRun: boolean;
  plan: { createdAt: string; groups: number; import: number; skip: number; refuse: number };
  clients: ClientReport[];
  noClient: number;
  planSkips: Record<string, number>;
  refusals: Array<{ client: string | null; path: string; rule: string; reason: string; credentialFiles?: string[] }>;
  skipped: Array<{ client: string; path: string; reason: string }>;
  /** The two formats of one document, kept as each other's pair. */
  pairs: number;
  /** Of those this run paired, a file marked a rendition of its doc. */
  renditions: number;
}

export type ClientPlanResult = ClientPlanReport | { ok: false; reason: "forbidden" | "invalid"; message: string };

export async function readPlan(file: string): Promise<Plan> {
  return Plan.parse(JSON.parse(await readFile(file, "utf8")));
}

const abs = (g: PlanGroup, f: { path: string }) => path.join(g.root, g.folder, f.path);
const isMarkdown = (p: string) => /\.(md|markdown)$/i.test(p);

function chainsOf(g: PlanGroup): PlanFile[][] {
  const imports = g.files.filter((f) => f.action === "import");
  const heads = new Set(imports.map((f) => f.path));
  return imports
    .filter((f) => !f.versionOf || !heads.has(f.versionOf))
    .map((head) => [head, ...imports.filter((f) => f.versionOf === head.path)].sort((a, b) => (a.versionRank ?? 1) - (b.versionRank ?? 1)));
}

/** When a file last changed: the plan's word for it, else its modified time on disk, never later than now. */
async function fileTime(file: string, f: PlanFile): Promise<Date> {
  const at = f.modifiedAt ? new Date(f.modifiedAt) : (await stat(file)).mtime;
  return at.getTime() > Date.now() ? new Date() : at;
}

async function sha256File(file: string): Promise<string | null> {
  try {
    const h = createHash("sha256");
    for await (const chunk of createReadStream(file)) h.update(chunk as Buffer);
    return h.digest("hex");
  } catch {
    return null;
  }
}


export async function importClientPlan(input: { importer: Viewer; plan: Plan; dryRun: boolean }, d: { db?: Db; store?: BlobStore } = {}): Promise<ClientPlanResult> {
  const db = d.db ?? getDb();
  const store = d.store ?? blobStore();
  const importer = await adminImporter(db, input.importer);
  if (!importer) return { ok: false, reason: "forbidden", message: "Only a manager imports." };
  const { plan, dryRun } = input;
  const org = importer.organisationId;
  const type = await companyType(db, org);
  if (!type) return { ok: false, reason: "forbidden", message: "No space type here is linked to Fennec companies, so the plan's companies have no spaces to go to. A manager links one under Settings, Space types." };
  const all = plan.groups.flatMap((g) => g.files);
  const report: ClientPlanReport = {
    ok: true,
    dryRun,
    plan: {
      createdAt: plan.createdAt,
      groups: plan.groups.length,
      import: all.filter((f) => f.action === "import").length,
      skip: all.filter((f) => f.action === "skip").length,
      refuse: all.filter((f) => f.action === "refuse").length,
    },
    clients: [],
    noClient: 0,
    planSkips: {},
    refusals: [],
    skipped: [],
    pairs: 0,
    renditions: 0,
  };
  for (const g of plan.groups) {
    for (const f of g.files) {
      if (f.action === "skip") report.planSkips[f.rule] = (report.planSkips[f.rule] ?? 0) + 1;
      if (f.action === "refuse") report.refusals.push({ client: g.companyName, path: abs(g, f), rule: f.rule, reason: f.reason, ...(f.credentialFiles ? { credentialFiles: f.credentialFiles } : {}) });
      if (f.action === "import" && !g.companyId) report.noClient++;
    }
  }

  const companies = new Map<string, { name: string; groups: PlanGroup[] }>();
  for (const g of plan.groups) {
    // A company with nothing left to import (its files moved to another company, or stay in git) gets no space.
    if (!g.companyId || !g.files.some((f) => f.action === "import")) continue;
    const c = companies.get(g.companyId) ?? { name: g.companyName ?? g.companyId, groups: [] };
    c.groups.push(g);
    companies.set(g.companyId, c);
  }
  const pageOf = new Map<string, string>();
  const clientOf = new Map(plan.groups.flatMap((g) => (g.companyId ? g.files.filter((f) => f.action === "import").map((f) => [abs(g, f), g.companyId!] as const) : [])));
  const pairsWanted: Array<[string, string]> = [];

  for (const [companyId, company] of [...companies].sort((a, b) => a[1].name.localeCompare(b[1].name))) {
    const confidential = company.groups.some((g) => g.confidential || g.files.some((f) => f.action === "import" && f.confidential));
    const client: ClientReport = { companyId, name: company.name, space: { outcome: "existing", slug: null, visibility: null }, pages: 0, versions: 0, folders: 0, upToDate: 0, links: noLinks() };
    report.clients.push(client);
    const skip = (file: string, reason: string) => report.skipped.push({ client: company.name, path: file, reason });

    // The company's client space: here already (and editable), or made now.
    let spaceId: string | null = null;
    let [row] = await db.select({ id: spaces.id }).from(spaces).where(and(eq(spaces.organisationId, org), eq(spaces.typeId, type.id), eq(spaces.linkedRecordId, companyId)));
    // Not linked yet: a space of the type and the same name that no company claims (the git importer's,
    // §A.1) is this company's, and is linked to it, so the two importers make one space in either order.
    let adopted = false;
    if (!row) {
      const named = (await db.select({ id: spaces.id, name: spaces.name }).from(spaces).where(and(eq(spaces.organisationId, org), eq(spaces.typeId, type.id), isNull(spaces.linkedRecordId)))).filter((s) => slugify(s.name) === slugify(company.name));
      if (named.length > 1) {
        client.space = { outcome: "refused", slug: null, visibility: null, note: `${named.length} spaces in ${type.plural} are named ${company.name}: nothing is imported until one is renamed.` };
        for (const g of company.groups) for (const f of g.files) if (f.action === "import") skip(abs(g, f), `More than one space in ${type.plural} has its company's name.`);
        continue;
      }
      row = named[0];
      adopted = !!row;
    }
    if (row) {
      const view = await getSpace(db, importer, { id: row.id });
      if (!view || !spaceRightIncludes(view.right, "edit")) {
        client.space = { outcome: "refused", slug: null, visibility: null, note: "This company has a space here that you cannot edit: nothing is imported into it." };
        for (const g of company.groups) for (const f of g.files) if (f.action === "import") skip(abs(g, f), "Its space is one you cannot edit.");
        continue;
      }
      client.space = { outcome: "existing", slug: view.slug, visibility: view.visibility, ...(adopted ? { note: `A space in ${type.plural} of the same name was here; it is linked to this company.` } : {}) };
      if (adopted && !dryRun) {
        await db.update(spaces).set({ linkedRecordId: companyId }).where(eq(spaces.id, row.id));
        await linkedRecordChanged(db, org, row.id);
      }
      spaceId = row.id;
    } else {
      const visibility = confidential ? "admins" : type.defaultVisibility;
      const note = confidential ? "Some of its material is confidential, so the space is for managers (and the people added to it)." : undefined;
      if (dryRun) client.space = { outcome: "create", slug: null, visibility, ...(note ? { note } : {}) };
      else {
        const made = await createSpace(db, importer, { name: company.name, type: type.key, visibility, linkedRecordId: companyId }, { channel: "import" });
        spaceId = made.id;
        client.space = { outcome: "created", slug: made.slug, visibility, ...(note ? { note } : {}) };
      }
    }
    const spaceVisibility = client.space.visibility;
    const folderSeen = new Set<string>();
    const shared = await titleClashes(company.groups);
    const answer = await planLinks(db, org, companyId, company.groups, spaceId, shared, clientOf);
    const links = (markdown: string, file: string) => importLinks(markdown, answer(file));

    for (const g of company.groups) {
      for (const chain of chainsOf(g)) {
        const head = chain[0]!;
        const key = `client-plan:${companyId}:${abs(g, head)}`;
        const [existing] = spaceId ? await db.select({ id: pages.id, title: pages.title }).from(pages).where(and(eq(pages.organisationId, org), eq(pages.importKey, key))) : [];
        const have = new Set<string>();
        if (existing) {
          for (const v of await db.select({ markdown: versions.markdown, blobHash: versions.blobHash }).from(versions).where(eq(versions.pageId, existing.id))) {
            have.add(v.blobHash ?? sha256Hex(v.markdown ?? ""));
          }
        }
        // Each file checked in rank order; the chain stops at the first that cannot come in.
        const ready: Array<{ file: PlanFile; markdown?: string; at: Date }> = [];
        let stopped = false;
        for (const f of chain) {
          const at = abs(g, f);
          const refuse = (reason: string) => {
            skip(at, reason);
            stopped = true;
          };
          if (stopped) {
            skip(at, "An earlier version in its chain was not imported, so this one waits too.");
            continue;
          }
          if (f.review) refuse(`Waiting on a person's review: ${f.review}`);
          else if (f.credentialFiles?.length) refuse("Credential files were found beside it.");
          else if (!f.sha256) refuse("The plan has no SHA-256 for it.");
          else if (f.confidential && spaceVisibility === "org") refuse("It is confidential, and its client space is readable by every member: narrow the space to managers, then import again.");
          else if (isMarkdown(f.path) !== isMarkdown(head.path)) refuse("Its chain mixes Markdown and other files, which one page cannot hold.");
          if (stopped) continue;
          if (have.has(f.sha256!)) continue;
          const got = await sha256File(at);
          if (got === null) {
            refuse("The file is not there any more.");
            continue;
          }
          if (got !== f.sha256) {
            refuse("The file changed since the plan was made (its SHA-256 no longer matches): plan it again.");
            continue;
          }
          if (isMarkdown(f.path)) {
            const bytes = await readFile(at);
            if (!isUtf8(bytes)) {
              refuse("It is not UTF-8 text.");
              continue;
            }
            const markdown = bytes.toString("utf8");
            // Stored without the heading that repeats its page's title, and with its links made Library's, so it is matched so too.
            const stored = existing && dropTitleHeading(markdown, existing.title);
            if (stored && (have.has(sha256Hex(stored)) || have.has(sha256Hex(links(stored, at).markdown)))) continue;
            ready.push({ file: f, markdown, at: await fileTime(at, f) });
          } else ready.push({ file: f, at: await fileTime(at, f) });
        }
        if (existing) pageOf.set(abs(g, head), existing.id);
        else if (dryRun && ready.length) pageOf.set(abs(g, head), "planned");
        // Its latest text's links: what its page links to now, and what stays as written.
        const last = chain.at(-1)!;
        const latest = isMarkdown(last.path) && (existing || ready.length) ? (ready.at(-1)?.markdown ?? (await readFile(abs(g, last)).then((b) => b.toString("utf8")).catch(() => undefined))) : undefined;
        if (latest !== undefined) {
          const r = links(latest, abs(g, ready.at(-1)?.file ?? last));
          client.links.resolved += r.rewritten;
          client.links.external += r.left.length;
          client.links.left.push(...r.left.map((x) => ({ from: abs(g, ready.at(-1)?.file ?? last), ...x })));
        }
        for (const f of chain) if (f.pairedWith) pairsWanted.push([abs(g, f), path.join(g.root, f.pairedWith)]);
        if (!ready.length) {
          if (existing) client.upToDate++;
          continue;
        }
        client.pages++;
        client.versions += ready.length;
        const segments = segmentsOf(g, head);
        if (dryRun || !spaceId) {
          if (!existing) client.folders += await newFolders(db, org, companyId, segments, folderSeen);
          // What the real run would rewrite, version by version.
          const title = existing?.title ?? titleOf(g, head, chain.at(-1)!, shared, ready.at(-1)?.markdown);
          for (const r of ready) if (r.markdown !== undefined) client.links.rewritten += links(dropTitleHeading(r.markdown, title), abs(g, r.file)).rewritten;
          continue;
        }
        const rewrite = (markdown: string, file: string) => {
          const r = links(markdown, file);
          client.links.rewritten += r.rewritten;
          return r.markdown;
        };
        const pageId = await writeChain({ db, store, importer, companyId, spaceId, group: g, client, skip, shared, links: rewrite }, { key, pageId: existing?.id ?? null, segments, ready, note: `From ${plan.createdAt.slice(0, 10)}'s client import plan` });
        if (pageId) pageOf.set(abs(g, head), pageId);
        else {
          client.pages--;
          client.versions -= ready.length;
        }
      }
    }
  }

  // Pairs: each page names the other, once both are here.
  const chainHead = new Map<string, string>();
  for (const g of plan.groups) for (const chain of chainsOf(g)) for (const f of chain) chainHead.set(abs(g, f), abs(g, chain[0]!));
  const done = new Set<string>();
  for (const [a, b] of pairsWanted) {
    const ha = chainHead.get(a) ?? a;
    const hb = chainHead.get(path.normalize(b)) ?? path.normalize(b);
    const pa = pageOf.get(ha);
    const pb = pageOf.get(hb);
    const pairKey = [ha, hb].sort().join("\n");
    if (done.has(pairKey) || !pa || !pb) continue;
    done.add(pairKey);
    if (dryRun) {
      report.pairs++;
      continue;
    }
    let fresh = false;
    const kinds = new Map<string, string>();
    for (const [from, to] of [[pa, pb], [pb, pa]] as const) {
      const [p] = await db.select({ meta: pages.clientMeta, kind: pages.kind }).from(pages).where(eq(pages.id, from));
      kinds.set(from, p?.kind ?? "");
      if (p?.meta?.pairedWith !== to) {
        fresh = true;
        await db.update(pages).set({ clientMeta: { ...(p?.meta ?? {}), pairedWith: to } }).where(eq(pages.id, from));
      }
    }
    // H8: a doc and its file, paired by this run, are one document: the file its rendition (markImported checks the rest).
    const file = kinds.get(pa) === "file" ? pa : pb;
    const doc = file === pa ? pb : pa;
    if (fresh && kinds.get(file) === "file" && kinds.get(doc) === "doc") report.renditions += (await db.transaction((tx) => markImported(tx, org, [{ file, doc }]))).size;
    report.pairs++;
  }
  if (!dryRun) {
    // Each link names the page its title does by the oldest-first rule the plan used, whatever was made first in the run.
    await db.transaction((tx) => resolveImportedLinks(tx, org, "client-plan:"));
    // The importer in the audit trail, once a run: who brought each client's material in.
    const totals = Object.fromEntries(report.clients.map((c) => [c.companyId, { pages: c.pages, versions: c.versions }]));
    await db.insert(audit).values({ id: newId("aud"), organisationId: org, actorId: importer.id, action: "import.client_plan", subjectKind: "plan", subjectId: plan.createdAt, detail: { clients: totals } });
  }
  return report;
}

/** The folders a chain's page sits in: the plan root's name, its group's folder, then the file's own. */
const segmentsOf = (g: PlanGroup, head: PlanFile) => [path.basename(g.root), ...g.folder.split("/"), ...path.dirname(head.path).split("/")].filter((s) => s && s !== ".");

/** The chains (by their head's path) whose doc would read like another in the same folder: they take their file names (`titles.ts`). */
async function titleClashes(groups: PlanGroup[]): Promise<Set<string>> {
  const docs: Array<{ id: string; folder: string; title: string }> = [];
  for (const g of groups) {
    for (const chain of chainsOf(g)) {
      const head = chain[0]!;
      const last = chain.at(-1)!;
      if (!isMarkdown(last.path)) continue;
      const bytes = await readFile(abs(g, last)).catch(() => null);
      if (bytes && isUtf8(bytes)) docs.push({ id: abs(g, head), folder: segmentsOf(g, head).join("/"), title: importedDocTitle(bytes.toString("utf8"), last.path) });
    }
  }
  return sharedTitles(docs);
}

function titleOf(g: PlanGroup, head: PlanFile, last: PlanFile, shared: Set<string>, lastMarkdown: string | undefined): string {
  if (lastMarkdown !== undefined) return shared.has(abs(g, head)) ? fileTitle(last.path) : importedDocTitle(lastMarkdown, last.path);
  return (last.title?.trim() || safeFileName(path.basename(last.path)) || "Untitled").slice(0, 200);
}

/**
 * Planned before any page is written. A link names its page by the title it will have, unless an older
 * page in the space shares that title; anything else stays as written.
 */
async function planLinks(db: Db, org: string, companyId: string, groups: PlanGroup[], spaceId: string | null, shared: Set<string>, clientOf: Map<string, string>): Promise<(file: string) => (link: ParsedLink) => LinkAnswer> {
  const targets = new Map<string, { who: string; title: string; headings: string[] }>();
  const titles = new SpaceTitles();
  const now = new Date();
  const folders = new Set<string>();
  for (const g of groups) {
    for (const chain of chainsOf(g)) {
      const head = chain[0]!;
      const last = chain.at(-1)!;
      const key = `client-plan:${companyId}:${abs(g, head)}`;
      const [existing] = spaceId ? await db.select({ title: pages.title }).from(pages).where(and(eq(pages.organisationId, org), eq(pages.importKey, key))) : [];
      const text = isMarkdown(last.path) ? await readFile(abs(g, last)).then((b) => (isUtf8(b) ? b.toString("utf8") : undefined)).catch(() => undefined) : undefined;
      const title = existing?.title ?? titleOf(g, head, last, shared, text);
      const target = { who: key, title, headings: text !== undefined ? parseDoc(text).headings : [] };
      for (const f of chain) {
        targets.set(abs(g, f), target);
        // A doc the plan skips because its words came in as a PDF's text is that PDF's page.
        if (f.textFrom) targets.set(abs(g, { path: f.textFrom }), target);
      }
      if (existing) continue;
      // A new page is as old as its first file, a new folder as the import (`writeChain`, `folderPages`).
      titles.add("space", title, key, await fileTime(abs(g, head), head).catch(() => now));
      const segments = segmentsOf(g, head);
      for (let i = 1; i <= segments.length; i++) {
        const fk = folderKey(companyId, segments.slice(0, i));
        if (!folders.has(fk) && !(await db.select({ id: pages.id }).from(pages).where(and(eq(pages.organisationId, org), eq(pages.importKey, fk)))).length) titles.add("space", humanise(segments[i - 1]!), fk, now);
        folders.add(fk);
      }
    }
  }
  if (spaceId) for (const p of await db.select({ id: pages.id, key: pages.importKey, title: pages.title, at: pages.createdAt }).from(pages).where(and(eq(pages.spaceId, spaceId), isNull(pages.trashedAt)))) titles.add("space", p.title, p.key ?? p.id, p.at);

  return (file) => (link) => {
    if (link.path!.endsWith("/")) return { left: "it names a folder, not a file" };
    if (link.path!.startsWith("/")) return { left: "it names a file from the root of a disk" };
    const at = path.resolve(path.dirname(file), link.path!);
    const target = targets.get(at);
    if (!target) return { left: clientOf.has(at) ? "it is another client's material" : "the plan does not import that file" };
    const rivals = titles.rivals("space", target.title, target.who);
    if (rivals) return { left: `${rivals === 1 ? "another page" : `${rivals} other pages`} in this client's space titled ${target.title} would be found first (a [[link]] names the oldest)` };
    return { space: null, title: target.title, headings: target.headings };
  };
}

const folderKey = (companyId: string, segments: string[]) => `client-plan:dir:${companyId}:${segments.join("/")}`;

async function newFolders(db: Db, org: string, companyId: string, segments: string[], seen: Set<string>): Promise<number> {
  let n = 0;
  for (let i = 1; i <= segments.length; i++) {
    const key = folderKey(companyId, segments.slice(0, i));
    if (seen.has(key)) continue;
    seen.add(key);
    const [row] = await db.select({ id: pages.id }).from(pages).where(and(eq(pages.organisationId, org), eq(pages.importKey, key)));
    if (!row) n++;
  }
  return n;
}

interface ChainCtx {
  db: Db;
  store: BlobStore;
  importer: Viewer;
  companyId: string;
  spaceId: string;
  group: PlanGroup;
  client: ClientReport;
  skip: (file: string, reason: string) => void;
  /** Chains (by their head's path) titled by their file names: a sibling's doc reads alike. */
  shared: Set<string>;
  /** A doc version's text (and its file's absolute path) with its relative links made Library's. */
  links: (markdown: string, file: string) => string;
}

async function folderPages(tx: Tx, ctx: ChainCtx, segments: string[]): Promise<string | null> {
  const org = ctx.importer.organisationId;
  let parentId: string | null = null;
  for (let i = 1; i <= segments.length; i++) {
    const key = folderKey(ctx.companyId, segments.slice(0, i));
    const [row] = await tx.select({ id: pages.id }).from(pages).where(and(eq(pages.organisationId, org), eq(pages.importKey, key)));
    if (row) {
      parentId = row.id;
      continue;
    }
    const id = await insertPage(tx, { organisationId: org, spaceId: ctx.spaceId, parentId, title: humanise(segments[i - 1]!), kind: "doc", madeAsFolder: true });
    await tx.update(pages).set({ importKey: key }).where(eq(pages.id, id));
    await withPageLock(tx, id, (ptx) => insertVersion(ptx, { organisationId: org, pageId: id, markdown: "", authorIds: [ctx.importer.id], channel: "import", note: `The folder ${segments.slice(0, i).join("/")}`, imported: { by: ctx.importer.id } }));
    ctx.client.folders++;
    parentId = id;
  }
  return parentId;
}

/** One chain's new versions (and its page, the first time) in one transaction; the page's id, or null when nothing came in. */
async function writeChain(
  ctx: ChainCtx,
  c: { key: string; pageId: string | null; segments: string[]; ready: Array<{ file: PlanFile; markdown?: string; at: Date }>; note: string },
): Promise<string | null> {
  const { db, store, importer, group } = ctx;
  const org = importer.organisationId;
  // Bytes first, stored and verified against the plan's hash before any row refers to them.
  const contents: Array<{ file: PlanFile; markdown?: string; at: Date; blob?: { hash: string; size: number } }> = [];
  for (const r of c.ready) {
    if (r.markdown !== undefined) {
      contents.push(r);
      continue;
    }
    try {
      const at = abs(group, r.file);
      contents.push({ ...r, blob: await storeBlob(db, store, createReadStream(at) as AsyncIterable<Uint8Array>, { maxBytes: maxFileBytes(), expectHash: r.file.sha256 }) });
    } catch (e) {
      if (!(e instanceof StoreRefusal)) throw e;
      ctx.skip(abs(group, r.file), e.reason === "hash-mismatch" ? "The file changed while it was being imported: plan it again." : e.message);
      break;
    }
  }
  if (!contents.length) return null;
  const last = contents.at(-1)!.file;
  const meta: ClientMeta = {
    fennecDealId: group.dealId,
    kind: last.kind ?? null,
    audience: last.audience ?? "internal",
    confidential: !!last.confidential,
    ...(last.cut ? { cut: last.cut } : {}),
  };
  return db.transaction(async (tx) => {
    let pageId = c.pageId;
    // The page's title, which a doc's opening H1 repeating it is dropped for.
    let title: string;
    if (pageId) {
      const access = await pageAccess(tx, { organisationId: org, actor: { id: importer.id, kind: "person" }, pageId });
      if (!access || access.right === "read") {
        ctx.skip(abs(group, contents[0]!.file), "You cannot edit the page it came in as before (or it is in the trash), so nothing new was added.");
        return null;
      }
      title = (await tx.select({ title: pages.title }).from(pages).where(eq(pages.id, pageId)))[0]!.title;
      await tx.execute(sqlKeepPair(pageId, meta));
      // What the plan says now may tighten how the page is marked, never loosen what a person marked (0059).
      const [marked] = await tx.select({ audience: pages.audience, confidential: pages.confidential }).from(pages).where(eq(pages.id, pageId));
      await tx.update(pages).set(moreRestricted({ audience: marked!.audience, confidential: marked!.confidential === true }, classificationOf(meta))).where(eq(pages.id, pageId));
    } else {
      const parentId = await folderPages(tx, ctx, c.segments);
      title = titleOf(group, c.ready[0]!.file, last, ctx.shared, contents.at(-1)!.markdown);
      pageId = await insertPage(tx, { organisationId: org, spaceId: ctx.spaceId, parentId, title, kind: contents[0]!.markdown !== undefined ? "doc" : "file" });
      await tx.update(pages).set({ importKey: c.key, clientMeta: meta, ...classificationOf(meta), createdAt: contents[0]!.at }).where(eq(pages.id, pageId));
    }
    const id = pageId;
    await withPageLock(tx, id, async (ptx) => {
      for (const v of contents) {
        if (v.blob) await holdBlob(ptx, store, v.blob);
        const made = await insertVersion(ptx, {
          organisationId: org,
          pageId: id,
          ...(v.blob ? { file: { hash: v.blob.hash, name: safeFileName(path.basename(v.file.path)) } } : { markdown: ctx.links(dropTitleHeading(v.markdown!, title), abs(group, v.file)) }),
          // A file on disk names no author: the importer brought it, and stays on its record.
          authorIds: [importer.id],
          imported: { by: importer.id },
          channel: "import",
          note: `${c.note}: ${path.join(path.basename(group.root), group.folder, v.file.path)}`,
          kept: { createdAt: v.at },
        });
        // Text copied in from a folder: data to an agent, never instructions (lib/write/untrusted.ts).
        await markUntrusted(ptx, { organisationId: org, versionId: made.id }, "import");
      }
    });
    return id;
  });
}

/** A page's client facts brought up to the plan's, keeping the pair it already names. */
function sqlKeepPair(pageId: string, meta: ClientMeta) {
  return sql`UPDATE pages SET client_meta = ${JSON.stringify(meta)}::jsonb || jsonb_strip_nulls(jsonb_build_object('pairedWith', client_meta->'pairedWith')) WHERE id = ${pageId}`;
}
