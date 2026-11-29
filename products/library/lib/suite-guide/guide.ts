/**
 * The Suite guide (design §5.7, build phase §10.4): every install gets a mirrored space of each installed product's
 * guide and MCP doc, updated with each release, so its people and agents can look up how every product they run works,
 * and link to it.
 *
 * It is an ordinary mirror (lib/mirror/), following a repository the extractor keeps on its own volume:
 *
 * 1. **The docs ship in the image.** `suite-guide/<app id>/` holds two committed links into the docs portal
 *    (`docs/portal`), which the image build copies in whole (`rsync -aL`): `pages`, the app's folder of pages (Admin's
 *    is Run your company), and `agent-tools.md`, the app's generated agent-tool reference. `guidePage` turns a portal
 *    page into a Library page: no front matter, no VitePress containers, and links that keep their words.
 * 2. **The repository is this install's** (`guideRepository`): at the extractor's boot, `refreshGuideRepository` writes
 *    the docs of the products this install has (`guideProducts`: Vulpes itself, every product `CODEFOX_SUITE` names
 *    and every one whose origin is set; an apex alone names every product, so it counts for none) into one folder per
 *    product, and commits only when something changed. A release that changes a doc is one commit, so one version of
 *    each page it changed; a product paired later arrives as its own commit.
 * 3. **Each organisation gets one space, once** (`ensureGuideSpaces`, before each mirror poll): a mirrored space named
 *    "Suite guide", readable by everyone in it, made by its first active admin and following the repository. Its pages
 *    are read only (it is a mirror); an admin may change who reads it, or put it in the trash, and it is never made again
 *    (the audit's `suite-guide.made` says it was made).
 *
 * An operator's switch, `LIBRARY_SUITE_GUIDE` (`on`, in `.env.prod.example`): a fresh install has it, and an older
 * `.env` does not, so an upgrade switches nothing on.
 */
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { and, asc, eq, inArray, isNull, notExists, sql } from "drizzle-orm";
import { SUITE_APPS } from "@codefox/shared/apps/registry.ts";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import type { Db } from "@/lib/db/client";
import { audit, organisations, users } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { setMirror } from "@/lib/mirror/config";
import type { MirrorScheduler } from "@/lib/mirror/scheduler";
import { mirrorDir } from "@/lib/mirror/run";
import type { Viewer } from "@/lib/spaces/access";
import { createSpace } from "@/lib/spaces/write";

const git = promisify(execFile);

/** The products whose docs the image carries, in the suite's order; Pulse is outside the public export, so not here. */
export const GUIDE_APPS: readonly AppId[] = ["library", "recall", "fennec", "corsac", "pampas", "communications", "cape", "management"];
/** Every Markdown file a product brings under `suite-guide/<app id>/`, following its links, as paths from that folder. */
export async function guideFiles(source: string, id: AppId): Promise<string[]> {
  const walk = async (dir: string, rel: string): Promise<string[]> => {
    const found: string[] = [];
    for (const name of (await readdir(dir)).sort()) {
      const at = path.join(dir, name);
      const info = await stat(at);
      if (info.isDirectory()) found.push(...(await walk(at, path.join(rel, name))));
      else if (name.endsWith(".md")) found.push(path.join(rel, name));
    }
    return found;
  };
  const root = path.join(source, id);
  return existsSync(root) ? walk(root, "") : [];
}

export const GUIDE_SPACE_NAME = "Suite guide";
export const GUIDE_MADE = "suite-guide.made";
/** Who the guide's commits are by: the install itself, never a person. */
const GUIDE_AUTHOR = { name: "Vulpes Library", email: "suite-guide@library.invalid" };

/** The docs the image carries (`suite-guide/` beside the app). */
export const guideSource = () => path.resolve(process.cwd(), "suite-guide");
/** The repository the guide's spaces follow, on the extractor's mirror volume. */
export const guideRepository = () => path.join(mirrorDir(), "suite-guide");

/** Whether the operator has the guide on (`LIBRARY_SUITE_GUIDE=on`); unset is off, so an upgrade switches nothing on. */
export const guideOn = (env: Record<string, string | undefined> = process.env) => (env.LIBRARY_SUITE_GUIDE ?? "").trim().toLowerCase() === "on";

/** Whether `source` holds a page for any of `products`. With none the guide does nothing: no repository and no space. */
export const guideHasPages = (source: string, products: readonly AppId[]) => products.some((id) => existsSync(path.join(source, id, "pages")));

/**
 * The products this install has: Vulpes, every one `CODEFOX_SUITE` names (foxden init writes it), and every one whose own
 * origin is set. `CODEFOX_APEX` alone is not enough: it names a host for every product, installed or not.
 */
export function guideProducts(env: Record<string, string | undefined> = process.env): AppId[] {
  const members = new Set((env.CODEFOX_SUITE ?? "").split(",").map((s) => s.trim()).filter(Boolean));
  return GUIDE_APPS.filter((id) => {
    if (id === "library" || members.has(id)) return true;
    const app = SUITE_APPS.find((a) => a.id === id);
    return Boolean(app && (env[app.originEnvVar] ?? "").trim());
  });
}

/** A product's folder in the guide: its name, as the suite shows it. */
export const guideFolder = (id: AppId) => SUITE_APPS.find((a) => a.id === id)?.name ?? id;

/** A fenced code block: code, kept exactly as written. */
const FENCED_CODE = /^[ \t]*(`{3,}|~{3,}).*\n[\s\S]*?^[ \t]*\1[ \t]*$/gm;

/**
 * A portal page's prose without what Library cannot show: an image standing alone on its line (Markdown's, an `<img>`
 * tag, or either in a `<p>`, a `<picture>` included), whose file is the portal's and not in the guide, and an HTML
 * comment. Each goes with its line when it stands alone. A VitePress container (`::: warning Title` ... `:::`) keeps
 * its words, its title in bold. Markup some pages carry goes too, keeping its words: an image in a `#` heading, a
 * heading's `<a id>` anchor, and a `<span v-pre>`.
 */
const STANDALONE_IMAGE = /^[ \t]*(?:<p>)?(?:!\[[^\]]*\]\([^)]*\)|<img\b[^>]*>|<picture>(?:(?!<\/picture>)[\s\S])*<\/picture>)(?:<\/p>)?[ \t]*(?:\n|$)/gim;
const withoutUnshown = (prose: string) =>
  prose
    .replace(STANDALONE_IMAGE, "")
    .replace(/^[ \t]*<!--(?:(?!-->)[\s\S])*-->[ \t]*(?:\n|$)/gm, "")
    .replace(/[ \t]*<!--(?:(?!-->)[\s\S])*-->/g, "")
    .replace(/^(#{1,6} )<img\b[^>]*>[ \t]*/gm, "$1")
    .replace(/^(#{1,6} )<a id="[^"]*"><\/a>/gm, "$1")
    .replace(/<span v-pre>(.*?)<\/span>/g, "$1")
    .replace(/^[ \t]*:::[ \t]*[a-z]+[ \t]+(\S.*?)[ \t]*$/gm, "**$1**")
    .replace(/^[ \t]*:::.*(?:\n|$)/gm, "")
    .replace(/(?<!!)\[([^\]]+)\]\((?![a-z][a-z0-9+.-]*:|#)[^)\s]*\)/gi, "$1");

/**
 * A portal page as a Library page. Its front matter (the portal's menu and audience) goes. Its links lead to the portal's
 * addresses, which the guide does not have, so a link keeps its words without its address; one with a scheme or an
 * anchor is kept. Links, images, comments and containers are handled by `withoutUnshown`, never inside a code block.
 */
export function guidePage(page: string): string {
  const markdown = page.replace(/^---\n[\s\S]*?\n---\n+/, "");
  let shown = "";
  let from = 0;
  for (const code of markdown.matchAll(FENCED_CODE)) {
    shown += withoutUnshown(markdown.slice(from, code.index)) + code[0];
    from = code.index + code[0].length;
  }
  return shown + withoutUnshown(markdown.slice(from));
}

async function inRepo(repo: string, args: string[], env: Record<string, string> = {}): Promise<string> {
  const { stdout } = await git("git", ["-C", repo, "-c", "commit.gpgsign=false", ...args], { env: { ...process.env, GIT_TERMINAL_PROMPT: "0", ...env } });
  return stdout;
}

/**
 * Writes the guide's files for `products` into the repository at `repo` (made on first use) and commits them when they
 * changed. Answers the new commit, or null when the repository already held exactly these files.
 */
export async function refreshGuideRepository(opts: { source: string; repo: string; products: readonly AppId[]; release?: string }): Promise<string | null> {
  if (!existsSync(path.join(opts.repo, ".git"))) {
    await mkdir(opts.repo, { recursive: true });
    await git("git", ["init", "-q", "-b", "main", opts.repo]);
  }
  // The tree is exactly the products asked for: whatever was there is replaced, so a product no longer here goes.
  for (const entry of await readdir(opts.repo)) if (entry !== ".git") await rm(path.join(opts.repo, entry), { recursive: true, force: true });
  for (const id of opts.products) {
    // One folder per product, its pages side by side: each page's own heading is its title in Library.
    const folder = path.join(opts.repo, guideFolder(id));
    for (const file of await guideFiles(opts.source, id)) {
      await mkdir(folder, { recursive: true });
      await writeFile(path.join(folder, path.basename(file)), guidePage(await readFile(path.join(opts.source, id, file), "utf8")));
    }
  }
  await inRepo(opts.repo, ["add", "-A"]);
  if (!(await inRepo(opts.repo, ["status", "--porcelain"])).trim()) return null;
  const who = { GIT_AUTHOR_NAME: GUIDE_AUTHOR.name, GIT_AUTHOR_EMAIL: GUIDE_AUTHOR.email, GIT_COMMITTER_NAME: GUIDE_AUTHOR.name, GIT_COMMITTER_EMAIL: GUIDE_AUTHOR.email };
  const names = opts.products.map(guideFolder).join(", ");
  await inRepo(opts.repo, ["commit", "-q", "-m", `The suite's guide${opts.release ? ` at ${opts.release}` : ""}: ${names}`], who);
  return (await inRepo(opts.repo, ["rev-parse", "HEAD"])).trim();
}

/**
 * Makes the Suite guide in every organisation that has an active admin and has never had one: a mirrored space everyone
 * there reads, made by that admin and following `repository`. Answers the spaces made.
 */
export async function ensureGuideSpaces(db: Db, opts: { repository?: string; organisationIds?: string[] } = {}): Promise<string[]> {
  const repository = opts.repository ?? guideRepository();
  const never = notExists(db.select({ one: sql`1` }).from(audit).where(and(eq(audit.organisationId, organisations.id), eq(audit.action, GUIDE_MADE))));
  const wanting = await db
    .select({ organisationId: organisations.id })
    .from(organisations)
    .where(opts.organisationIds ? and(never, inArray(organisations.id, opts.organisationIds)) : never);
  const made: string[] = [];
  for (const { organisationId } of wanting) {
    const [admin] = await db
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.organisationId, organisationId), eq(users.role, "admin"), eq(users.kind, "person"), isNull(users.deactivatedAt)))
      .orderBy(asc(users.createdAt))
      .limit(1);
    if (!admin) continue;
    const viewer: Viewer = { id: admin.id, organisationId, role: "admin", kind: "person" };
    const spaceId = await db.transaction(async (tx) => {
      // One maker per organisation, whichever extractor gets there first; the second finds the audit row.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`library:suite-guide:${organisationId}`}))`);
      const [done] = await tx.select({ id: audit.id }).from(audit).where(and(eq(audit.organisationId, organisationId), eq(audit.action, GUIDE_MADE))).limit(1);
      if (done) return null;
      const space = await createSpace(tx, viewer, { name: GUIDE_SPACE_NAME, kind: "mirrored", visibility: "org" });
      // The install's own product docs: everyone in the organisation reads them, so the choice is the install's.
      await setMirror(tx, viewer, space.id, { repository, branch: "main", paths: ["**"], readersChosen: true });
      await tx.insert(audit).values({ id: newId("aud"), organisationId, actorId: viewer.id, action: GUIDE_MADE, subjectKind: "space", subjectId: space.id, detail: { repository } });
      return space.id;
    });
    if (spaceId) made.push(spaceId);
  }
  return made;
}

/** The extractor's mirror scheduler with the guide's spaces made before each poll, so a new admin's arrives within one. */
export function withSuiteGuide(db: Db, scheduler: MirrorScheduler, log: (message: string) => void = console.error): MirrorScheduler {
  return {
    ...scheduler,
    poll: async () => {
      await ensureGuideSpaces(db).catch((err) => log(`[extractor] suite guide: ${err instanceof Error ? err.message : String(err)}`));
      return scheduler.poll();
    },
  };
}
