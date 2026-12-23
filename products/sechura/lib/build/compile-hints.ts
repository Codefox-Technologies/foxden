import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

/**
 * V8's explicit compile hint (Chrome 136 and later; other engines read it as a comment): functions compile
 * on the background thread that streams the script instead of on the main thread when first called.
 */
export const COMPILE_HINT = "//# allFunctionsCalledOnLoad\n";

/**
 * Marks each client chunk once and moves its source map down a line with it. Run by next.config.ts's
 * `runAfterProductionCompile`.
 */
export async function hintChunks(distDir: string): Promise<number> {
  const dir = path.join(distDir, "static", "chunks");
  let marked = 0;
  for (const entry of await readdir(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".js")) continue;
    const file = path.join(entry.parentPath, entry.name);
    const code = await readFile(file, "utf8");
    if (code.startsWith(COMPILE_HINT)) continue;
    await writeFile(file, COMPILE_HINT + code);
    marked++;
    const ref = code.match(/\/\/# sourceMappingURL=(\S+)\s*$/)?.[1];
    if (ref && !ref.startsWith("data:")) await shiftMap(path.join(path.dirname(file), ref));
  }
  return marked;
}

/** A plain map gains an empty first line; a sectioned map moves each section. */
async function shiftMap(file: string): Promise<void> {
  let map: { mappings?: string; sections?: Array<{ offset: { line: number } }> };
  try { map = JSON.parse(await readFile(file, "utf8")); } catch { return; }
  if (map.sections) for (const s of map.sections) s.offset.line += 1;
  else if (typeof map.mappings === "string") map.mappings = `;${map.mappings}`;
  else return;
  await writeFile(file, JSON.stringify(map));
}
