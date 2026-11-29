// @vitest-environment node
import { gzipSync } from "node:zlib";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build, type Metafile } from "esbuild";
import { describe, expect, it } from "vitest";

const REACT_BUDGET_BYTES = 60 * 1024;

function entryOutput(metafile: Metafile) {
  const entry = Object.entries(metafile.outputs).find(([, output]) => output.entryPoint === "src/index.tsx");
  if (!entry) throw new Error("esbuild produced no entry output");
  return entry;
}

function staticOutputClosure(metafile: Metafile, entryPath: string): Set<string> {
  const paths = new Set<string>();
  const visit = (outputPath: string) => {
    if (paths.has(outputPath)) return;
    const output = metafile.outputs[outputPath];
    if (!output) throw new Error(`esbuild metafile is missing imported output ${outputPath}`);
    paths.add(outputPath);
    for (const imported of output.imports) {
      if (imported.kind === "import-statement" && !imported.external) visit(imported.path);
    }
  };
  visit(entryPath);
  return paths;
}

describe("renderer bundle budget", () => {
  it("keeps the base + classic renderer under 60 KB gzip and FocusLayout lazy", async () => {
    const workingDirectory = fileURLToPath(new URL("..", import.meta.url));
    const result = await build({
      absWorkingDir: workingDirectory,
      entryPoints: ["src/index.tsx"],
      bundle: true,
      chunkNames: "chunks/[name]-[hash]",
      entryNames: "index",
      external: ["react", "react-dom", "@codefoxai/pampas-core"],
      format: "esm",
      metafile: true,
      minify: true,
      outdir: "out",
      platform: "browser",
      splitting: true,
      write: false,
    });

    const [entryPath, entryMeta] = entryOutput(result.metafile);
    const outputFiles = new Map(result.outputFiles.map((file) => [file.path, file]));
    const entryFile = outputFiles.get(resolve(workingDirectory, entryPath));
    if (!entryFile) throw new Error(`esbuild did not return ${entryPath}`);

    const entryInputs = Object.keys(entryMeta.inputs);
    expect(entryInputs.some((input) => input.endsWith("/FocusLayout.tsx"))).toBe(false);

    const focusOutputs = Object.entries(result.metafile.outputs).filter(([, meta]) =>
      Object.keys(meta.inputs).some((input) => input.endsWith("/FocusLayout.tsx")),
    );
    expect(focusOutputs, "FocusLayout should remain in a separate lazy chunk").toHaveLength(1);
    expect(focusOutputs[0][0]).not.toBe(entryPath);

    const staticPaths = staticOutputClosure(result.metafile, entryPath);

    // Task 14/15/16 widgets ride the same lazy plumbing: each is its own chunk, and neither
    // the entry nor anything in its static closure pulls the widget source in.
    const widgetChunks = new Map<string, string>();
    for (const widget of ["/fields/Address.tsx", "/fields/PictureChoice.tsx", "/fields/Matrix.tsx", "/fields/Ranking.tsx", "/fields/Signature.tsx", "/fields/Upload.tsx"]) {
      expect(entryInputs.some((input) => input.endsWith(widget)), `${widget} stays out of the entry`).toBe(false);
      const widgetOutputs = Object.entries(result.metafile.outputs).filter(([, meta]) =>
        Object.keys(meta.inputs).some((input) => input.endsWith(widget)),
      );
      expect(widgetOutputs, `${widget} should be exactly one lazy chunk`).toHaveLength(1);
      expect(widgetOutputs[0][0]).not.toBe(entryPath);
      expect(staticPaths.has(widgetOutputs[0][0]), `${widget} chunk stays out of the entry's static closure`).toBe(false);
      widgetChunks.set(widget, widgetOutputs[0][0]);
    }
    expect(widgetChunks.get("/fields/Address.tsx")).not.toBe(widgetChunks.get("/fields/PictureChoice.tsx"));
    expect(widgetChunks.get("/fields/Matrix.tsx")).not.toBe(widgetChunks.get("/fields/Ranking.tsx"));
    expect(widgetChunks.get("/fields/Signature.tsx")).not.toBe(widgetChunks.get("/fields/Upload.tsx"));

    const staticGzipBytes = [...staticPaths].reduce((total, outputPath) => {
      const output = outputFiles.get(resolve(workingDirectory, outputPath));
      if (!output) throw new Error(`esbuild did not return ${outputPath}`);
      return total + gzipSync(output.contents).byteLength;
    }, 0);
    const entryGzipBytes = gzipSync(entryFile.contents).byteLength;
    expect(staticPaths.size).toBeGreaterThan(1);
    expect(staticGzipBytes).toBeGreaterThan(entryGzipBytes);
    expect(staticGzipBytes).toBeLessThanOrEqual(REACT_BUDGET_BYTES);
  });
});
