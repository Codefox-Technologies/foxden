import {
  buildSuiteMaterialAnswer,
  buildSuiteMaterialFindAnswer,
  parseSuiteMaterialRequest,
  SUITE_GRAPH_VERSION,
  SUITE_READ_PATH,
  type SuiteMaterial,
} from "@codefox/shared/contracts/suite-graph.ts";
import { env, type Env } from "@/lib/config/env";

/**
 * The practice Library (`LIBRARY_FAKE_DIR`, the preview and the demo): Library's `find` and `material` answered
 * inside Growth's own process from a folder, with no token minted. A box connected to Admin refuses the switch
 * (`lib/config/env.ts`). Its ids mark every piece, so a practice page is never asked of a real Library.
 */

const fs = () => process.getBuiltinModule("node:fs");
const join = (...parts: string[]) => process.getBuiltinModule("node:path").join(...parts);

export const PRACTICE_LIBRARY_ORIGIN = "https://practice-library.invalid";
export const practiceLibraryDir = (e: Pick<Env, "LIBRARY_FAKE_DIR"> = env()): string | null => e.LIBRARY_FAKE_DIR ?? null;
export const isPracticeLibraryRef = (ref: string): boolean => ref.startsWith("page/pge_practice");

export interface PracticeLibraryPage {
  id: string;
  title: string;
  at: string;
  summary: string[];
  paragraphs: string[];
}

export function writePracticeLibraryPages(dir: string, pages: PracticeLibraryPage[]): void {
  if (pages.some((p) => !/^pge_practice[0-9A-Za-z]+$/.test(p.id))) throw new Error("A practice Library page's id starts pge_practice.");
  fs().mkdirSync(dir, { recursive: true });
  fs().writeFileSync(join(dir, "pages.json"), JSON.stringify(pages));
}

export function readPracticeLibraryPages(dir: string): PracticeLibraryPage[] {
  const file = join(dir, "pages.json");
  return fs().existsSync(file) ? (JSON.parse(fs().readFileSync(file, "utf8")) as PracticeLibraryPage[]) : [];
}

const url = (id: string) => `${PRACTICE_LIBRARY_ORIGIN}/p/${id}`;
const DETAIL = "A page in the practice Library of this demo";

function material(p: PracticeLibraryPage): SuiteMaterial {
  return { ref: `page/${p.id}`, kind: "page", title: p.title, at: p.at, url: url(p.id), summary: p.summary, speakers: [], lines: p.paragraphs.map((text, n) => ({ n, text })), outside_words: false, cut: false };
}

export function practiceLibraryAnswer(dir: string, body: unknown): { status: number; body: unknown } {
  const parsed = parseSuiteMaterialRequest(body, "library");
  if (!parsed.ok) return { status: 400, body: { v: SUITE_GRAPH_VERSION, error: "invalid_body" } };
  const r = parsed.request;
  const pages = readPracticeLibraryPages(dir);
  if (r.op === "material") return { status: 200, body: buildSuiteMaterialAnswer(r, pages.map(material).find((m) => m.ref === r.ref) ?? null) };
  const q = r.q?.toLowerCase();
  const found = pages
    .filter((p) => (!q || p.title.toLowerCase().includes(q)) && (!r.since || p.at >= r.since))
    .sort((a, b) => b.at.localeCompare(a.at))
    .map((p) => ({ ref: `page/${p.id}`, title: p.title, detail: DETAIL, url: url(p.id), at: p.at }));
  return { status: 200, body: buildSuiteMaterialFindAnswer("library", r, found) };
}

export function practiceLibraryFetch(dir: string): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const u = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (u.origin !== PRACTICE_LIBRARY_ORIGIN) throw new Error("The practice Library answers only its own address.");
    if (u.pathname !== SUITE_READ_PATH) return Response.json({ error: "not_found" }, { status: 404 });
    let body: unknown;
    try {
      body = JSON.parse(typeof init?.body === "string" ? init.body : "null");
    } catch {
      return Response.json({ error: "invalid_body" }, { status: 400 });
    }
    const answer = practiceLibraryAnswer(dir, body);
    return Response.json(answer.body, { status: answer.status });
  }) as typeof fetch;
}
