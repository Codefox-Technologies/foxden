import { lstat, readdir } from "node:fs/promises";
import path from "node:path";
import {
  WORKING_DIRS,
  folderVerdict,
  isCodeFile,
  isCredentialName,
  isDocumentFile,
  projectManifestIn,
  repoMarkerIn,
  type Verdict,
} from "./rules";

/**
 * The folders as a tree, with every folder that is taken whole already
 * decided: version control, build output and hidden folders are
 * skipped, code projects and the working folders around them are refused,
 * and none of them is descended into beyond counting its files by name. A
 * file inside a refused folder is never opened; the count is a `readdir`.
 *
 * The folders a person points at (the roots) are exempt from the repository
 * rule, since a person may well keep their client notes in a git repository,
 * but not from the manifest rule: a root that is a code project is refused.
 */

export interface FileNode {
  name: string;
  /** From the root, `/`-separated. */
  rel: string;
  abs: string;
  size: number;
  symlink: boolean;
}

export interface DirNode {
  name: string;
  rel: string;
  abs: string;
  /** Set when the folder is taken whole: then `dirs` and `files` are empty. */
  verdict: Verdict | null;
  fileCount: number;
  /** Files inside a folder taken whole whose names say they are credentials, named and never opened. */
  credentialFiles: string[];
  dirs: DirNode[];
  files: FileNode[];
}

/** Output folder names that are sometimes a whole project instead. */
const OUTPUT_NAMES = new Set(["build", "dist", "out"]);

/** Counting stops here: a figure past it is reported as "at least". */
const COUNT_CAP = 250_000;
const CREDENTIAL_LIST_CAP = 20;

const rel = (root: string, abs: string) => path.relative(root, abs).split(path.sep).join("/");

/** Count the files under a folder by `readdir` alone, noting credential files by name outside third-party folders. */
async function countFiles(abs: string, prefix: string, found: string[], budget: { left: number }): Promise<number> {
  let entries;
  try {
    entries = await readdir(abs, { withFileTypes: true });
  } catch {
    return 0;
  }
  let n = 0;
  for (const e of entries) {
    if (budget.left <= 0) break;
    if (e.isDirectory()) {
      // Dependencies and history carry other people's fixtures and keys; they are counted, not listed.
      const thirdParty = folderVerdict(e.name)?.rule === "build-output" || folderVerdict(e.name)?.rule === "vcs";
      n += await countFiles(path.join(abs, e.name), thirdParty ? "" : `${prefix}${e.name}/`, thirdParty ? [] : found, budget);
    } else {
      n++;
      budget.left--;
      if (found.length < CREDENTIAL_LIST_CAP && isCredentialName(e.name)) found.push(`${prefix}${e.name}`);
    }
  }
  return n;
}

async function takenWhole(node: DirNode, verdict: Verdict, collectCredentials: boolean): Promise<DirNode> {
  const found: string[] = [];
  node.verdict = verdict;
  node.fileCount = await countFiles(node.abs, "", collectCredentials ? found : [], { left: COUNT_CAP });
  node.credentialFiles = found;
  node.dirs = [];
  node.files = [];
  return node;
}

/** Every file under a node that was not taken whole. */
function* filesOf(node: DirNode): Generator<FileNode> {
  yield* node.files;
  for (const d of node.dirs) if (!d.verdict) yield* filesOf(d);
}

/** Folders taken whole as source code, anywhere below. */
function codeProjectsIn(node: DirNode): DirNode[] {
  return node.dirs.flatMap((d) => (d.verdict?.rule === "source-tree" ? [d] : d.verdict ? [] : codeProjectsIn(d)));
}

function totals(node: DirNode): { files: number; code: number } {
  let files = 0;
  let code = 0;
  for (const f of filesOf(node)) {
    files++;
    if (isCodeFile(f.name)) code++;
  }
  return { files, code };
}

/** Everything inside a node already decided, gathered when the node itself is taken whole after all. */
function collapse(node: DirNode): { count: number; credentials: string[] } {
  let count = node.files.length;
  const credentials = node.files.filter((f) => isCredentialName(f.name)).map((f) => f.name);
  for (const d of node.dirs) {
    const inner = d.verdict ? { count: d.fileCount, credentials: d.credentialFiles } : collapse(d);
    count += inner.count;
    credentials.push(...inner.credentials.map((c) => `${d.name}/${c}`));
  }
  return { count, credentials: credentials.slice(0, CREDENTIAL_LIST_CAP) };
}

function settle(node: DirNode, verdict: Verdict): DirNode {
  const { count, credentials } = collapse(node);
  node.verdict = verdict;
  node.fileCount = count;
  node.credentialFiles = credentials;
  node.dirs = [];
  node.files = [];
  return node;
}

const list = (nodes: DirNode[]) => nodes.slice(0, 3).map((d) => `${d.name}/`).join(", ") + (nodes.length > 3 ? ` and ${nodes.length - 3} more` : "");

async function scanDir(root: string, abs: string, isRoot: boolean): Promise<DirNode> {
  const node: DirNode = { name: path.basename(abs), rel: rel(root, abs), abs, verdict: null, fileCount: 0, credentialFiles: [], dirs: [], files: [] };
  if (!isRoot) {
    const byName = folderVerdict(node.name);
    // "build" and "dist" are output, unless a manifest makes them a project (a scratch copy of a client's repo called build/).
    const mayBeProject = byName?.rule === "build-output" && OUTPUT_NAMES.has(node.name.toLowerCase());
    const manifest = mayBeProject ? projectManifestIn(await readdir(abs).catch(() => [] as string[])) : null;
    if (manifest) return takenWhole(node, { action: "refuse", rule: "source-tree", reason: `a code project (${manifest} in it): source code stays in git or a restricted store, never in the record` }, true);
    if (byName) return takenWhole(node, byName, false);
  }
  let entries;
  try {
    entries = await readdir(abs, { withFileTypes: true });
  } catch (err) {
    node.verdict = { action: "skip", rule: "unreadable", reason: `could not be read (${(err as NodeJS.ErrnoException).code ?? "error"})` };
    return node;
  }
  const names = entries.map((e) => e.name);

  const manifest = projectManifestIn(names);
  if (manifest) {
    return takenWhole(node, { action: "refuse", rule: "source-tree", reason: `a code project (${manifest} in it): source code stays in git or a restricted store, never in the record` }, true);
  }
  if (!isRoot) {
    const marker = repoMarkerIn(names);
    if (marker) {
      const codeBeside = entries.some((e) => e.isFile() && isCodeFile(e.name));
      let projectBelow = false;
      for (const e of entries) {
        if (projectBelow || !e.isDirectory() || folderVerdict(e.name)) continue;
        projectBelow = !!projectManifestIn(await readdir(path.join(abs, e.name)).catch(() => [] as string[]));
      }
      if (codeBeside || projectBelow) {
        return takenWhole(node, { action: "refuse", rule: "source-tree", reason: `a code repository (${marker} beside its code): source code stays in git, never in the record` }, true);
      }
    }
  }

  for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const childAbs = path.join(abs, e.name);
    if (e.isDirectory()) {
      node.dirs.push(await scanDir(root, childAbs, false));
    } else if (e.isFile() || e.isSymbolicLink()) {
      const info = await lstat(childAbs).catch(() => null);
      node.files.push({ name: e.name, rel: rel(root, childAbs), abs: childAbs, size: info?.size ?? 0, symlink: e.isSymbolicLink() });
    }
  }
  if (isRoot) return node;

  // Decided once what is inside is known, most specific first.
  const projects = codeProjectsIn(node);
  if (WORKING_DIRS.has(node.name.toLowerCase())) {
    return settle(
      node,
      projects.length > 0
        ? { action: "refuse", rule: "source-tree", reason: `a scratch folder holding code projects (${list(projects)}): refused whole, as a copy of anybody's source code is still source code` }
        : { action: "skip", rule: "working-files", reason: "a scratch folder: working files, not client material" },
    );
  }
  const { files, code } = totals(node);
  if (code >= 3 && code / files >= 0.5) {
    return settle(node, { action: "refuse", rule: "source-tree", reason: `mostly source code (${code} of its ${files} files)` });
  }
  const directCode = node.files.filter((f) => isCodeFile(f.name));
  if (directCode.length >= 2 && node.files.some((f) => /\.html?$/i.test(f.name))) {
    const named = directCode.slice(0, 3).map((f) => f.name).join(", ");
    return settle(node, { action: "refuse", rule: "source-tree", reason: `a page and the code that builds it (${named} beside the HTML): import what it built, where that lies` });
  }
  if (projects.length > 0 && ![...filesOf(node)].some((f) => isDocumentFile(f.name))) {
    return settle(node, { action: "refuse", rule: "source-tree", reason: `a folder around code projects (${list(projects)}) with no documents of its own` });
  }
  return node;
}

/** The tree under one folder a person pointed at. */
export function scanRoot(root: string): Promise<DirNode> {
  return scanDir(path.resolve(root), path.resolve(root), true);
}
