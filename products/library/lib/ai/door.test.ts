import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The one door to the model (phase 4; design §13.2, §16.4): only lib/ai/** imports `@codefox/shared/ai`, only
 * lib/ask/** and the brain's door (lib/brain/ai.ts, B1) call `llmClient()`, and only lib/search/** reaches the
 * embedder (hybrid search), so what reaches a model, and as whom, is decided in places a reviewer can read. A grep
 * test on purpose: what it guards is the absence of an import, which no type can see.
 */

const root = path.resolve(__dirname, "../..");
const SKIP = new Set(["node_modules", ".next", ".data", "packages", "test-results", "playwright-report"]);

function sources(): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      if (SKIP.has(name) || name.startsWith(".")) continue;
      const full = path.join(dir, name);
      const st = statSync(full, { throwIfNoEntry: false });
      if (!st) continue;
      if (st.isDirectory()) walk(full);
      else if (/\.(ts|tsx|mts|mjs|js)$/.test(name) && !name.endsWith(".d.ts")) out.push(path.relative(root, full));
    }
  };
  walk(root);
  return out;
}

const FILES = sources();
const read = (f: string) => readFileSync(path.join(root, f), "utf8");
const SHARED_AI = /(?:from\s+|import\s*\(\s*|require\s*\(\s*)["']@codefox\/shared\/ai(?:\/[^"']*)?["']/;
const CLIENT_IMPORT = /["'](?:@\/lib\/ai\/client|(?:\.\.?\/)+(?:lib\/)?ai\/client)["']/;
const CALL = /(?<![\w.])llmClient\s*\(/;

describe("the one door to the model", () => {
  it("walks Library's own source (a broken walker would pass the rules below)", () => {
    expect(FILES.length).toBeGreaterThan(300);
    expect(FILES).toContain("lib/ai/client.ts");
    expect(FILES).toContain("lib/config/env.ts");
  });

  it("only lib/ai/** imports @codefox/shared/ai", () => {
    expect(FILES.filter((f) => !f.startsWith("lib/ai/") && SHARED_AI.test(read(f)))).toEqual([]);
  });

  it("only lib/ask/** and lib/brain/ai.ts reach the client: nothing else imports it or calls llmClient()", () => {
    const outside = (f: string) => !f.startsWith("lib/ask/") && !f.startsWith("lib/ai/") && f !== "lib/brain/ai.ts";
    expect(FILES.filter((f) => outside(f) && CLIENT_IMPORT.test(read(f)))).toEqual([]);
    expect(FILES.filter((f) => outside(f) && CALL.test(read(f)))).toEqual([]);
  });

  it("only lib/search/** reaches the embedder (hybrid search, 0052): nothing else imports it but the tests' fake model", () => {
    const EMBEDDER = /["'](?:@\/lib\/ai\/embedder|(?:\.\.?\/)+(?:lib\/)?ai\/embedder)["']/;
    const allowed = (f: string) => f.startsWith("lib/search/") || f.startsWith("lib/ai/") || f === "lib/test/fake-embeddings.ts" || f === "lib/files/extractor.ts";
    expect(FILES.filter((f) => !allowed(f) && EMBEDDER.test(read(f)))).toEqual([]);
    expect(EMBEDDER.test(`import { libraryEmbedder } from "@/lib/ai/embedder";`)).toBe(true);
  });

  it("would catch a stray import and a stray call", () => {
    expect(SHARED_AI.test(`import { createLlmClient } from "@codefox/shared/ai";`)).toBe(true);
    expect(SHARED_AI.test(`import { anthropicBackend } from "@codefox/shared/ai/backend.ts";`)).toBe(true);
    expect(SHARED_AI.test(`const m = await import("@codefox/shared/ai");`)).toBe(true);
    expect(SHARED_AI.test(`import { x } from "@codefox/shared/access";`)).toBe(false);
    expect(CLIENT_IMPORT.test(`import { llmClient } from "@/lib/ai/client";`)).toBe(true);
    expect(CLIENT_IMPORT.test(`import { llmClient } from "../ai/client";`)).toBe(true);
    expect(CALL.test(`const c = llmClient(viewer);`)).toBe(true);
    expect(CALL.test(`thing.llmClient(viewer)`)).toBe(false);
  });
});
