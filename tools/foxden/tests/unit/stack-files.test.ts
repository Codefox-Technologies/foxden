/**
 * The embedded stack files (`src/stack/files.ts`) are the ONLY source `foxden
 * init` stages from, so two non-self-enforcing things must hold: every file a
 * manifest names is carried (else `init` throws halfway through staging a box),
 * and every carried file is byte-identical to the repo copy (else a change to a
 * product's `deploy/backup.sh` silently never reaches a box — the price of
 * embedding). The byte check reads the repo from disk, so it only means
 * anything in the source tree, which is where it runs (check.sh, verify.yml).
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import * as path from "node:path";
import { INSTALLABLE_IDS, loadManifest } from "../../src/manifest/load.ts";
import { hasStackFile, stackFile, stackFilePaths } from "../../src/stack/files.ts";

const REPO_ROOT = path.resolve(import.meta.dir, "../../../..");

/** Every path `buildPlan` can ask `stackFile()` for, derived as the plan derives it. */
function required(productId: string): string[] {
  const manifest = loadManifest(productId);
  const files = [
    ...manifest.stack.composeFiles,
    ...manifest.stack.overlays.map((o) => o.file),
    ...manifest.stack.files,
    path.basename(manifest.envExample),
    manifest.backup.script,
    manifest.restore.script,
    "deploy/restore-verify.sh",
  ];
  if (productId === "recall") files.push("infra/caddy/Caddyfile", "scripts/disk-guard.sh");
  return files;
}

describe("embedded stack files", () => {
  // Only what `init` can stage: a NOT_INSTALLABLE product is never staged, so this binary embeds nothing for it.
  for (const id of INSTALLABLE_IDS) {
    test(`${id}: every file its manifest names is embedded`, () => {
      for (const file of required(id)) {
        expect(hasStackFile(id, file), `${id} is missing ${file}`).toBe(true);
      }
    });

    test(`${id}: every embedded file is byte-identical to the repo copy`, () => {
      const productPath = loadManifest(id).productPath;
      for (const file of stackFilePaths(id)) {
        const onDisk = readFileSync(path.join(REPO_ROOT, productPath, file), "utf8");
        expect(stackFile(id, file), `${productPath}/${file} drifted from the embedded copy`).toBe(onDisk);
      }
    });
  }

  test("a file this binary does not carry throws by name, before the box is touched", () => {
    expect(() => stackFile("recall", "deploy/nope.sh")).toThrow(/carries no "deploy\/nope\.sh"/);
    expect(() => stackFile("nosuchproduct", "docker-compose.yml")).toThrow(/no embedded stack files/);
  });

  test("no embedded file carries a real secret (they are templates)", () => {
    // The .env examples ship KEY= lines: a filled one puts a live credential in every binary.
    const secretKey = /^([A-Z][A-Z0-9_]*(SECRET|TOKEN|PASSWORD|PASSPHRASE|_KEY))\s*=(.*)$/;
    for (const id of INSTALLABLE_IDS) {
      for (const file of stackFilePaths(id)) {
        if (!file.includes(".env")) continue;
        const filled: string[] = [];
        for (const line of stackFile(id, file).split("\n")) {
          const m = line.match(secretKey);
          if (!m) continue;
          // Value minus the `# how to generate this` trailer and quoting: an
          // example may say what goes here, never in a shippable-live form.
          const value = m[3]!.replace(/\s+#.*$/, "").trim().replace(/^["']|["']$/g, "");
          if (value === "") continue;
          // Placeholders are the point of an example file.
          if (/change[-_ ]?me|example|your|^<|\.\.\.|replace|random|generate|placeholder/i.test(value)) continue;
          filled.push(line.trim());
        }
        expect(filled, `${id}/${file} looks like it carries a real value`).toEqual([]);
      }
    }
  });
});
