/**
 * The public release's names are written once, in
 * src/public-release.json. Files that cannot import it are held to it here.
 */
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import publicRelease from "../../src/public-release.json";
import { PUBLIC_REPO, PUBLIC_SIGNER_IDENTITY_REGEXP } from "../../src/release.ts";

const ROOT = path.join(import.meta.dir, "../../../..");
const read = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");

describe("the public release is named in one place", () => {
  // Nothing here compares with REPO: the public copy renames it to the public repository.
  test("release.ts reads it", () => {
    expect(PUBLIC_REPO).toBe(publicRelease.repository);
    expect(PUBLIC_SIGNER_IDENTITY_REGEXP).toBe(publicRelease.signerIdentityRegexp);
  });

  test("the public images live in a namespace of their own, never the private packages", () => {
    expect(publicRelease.registry).not.toBe(publicRelease.privateRegistry);
    expect(publicRelease.registry.startsWith(`${publicRelease.privateRegistry}/`)).toBe(true);
  });

  test("Arctic's own installer fetches from the public repository", () => {
    expect(read("products/arctic/scripts/install.sh")).toContain(
      `https://raw.githubusercontent.com/${publicRelease.repository}/main/products/arctic`,
    );
  });

  test("the console's installer names the same repository and signer", () => {
    const installer = read("products/admin/apps/auth/public/install.sh");
    expect(installer).toContain(`PUBLIC_REPO="${publicRelease.repository}"`);
    expect(installer).toContain(`PUBLIC_COSIGN_IDENTITY_REGEXP='${publicRelease.signerIdentityRegexp}'`);
  });

  test("the signer accepts the workflow from the private repository under its new name and its old one, nothing else", () => {
    expect(publicRelease.placeholder).toBe(false);
    // Both names as one group: the export renames `Codefox-Technologies/foxden` followed by anything but `/.github/workflows/`
    // (a `(-private)?` included) to the destination repository, which would change the pin in the public copy.
    expect(publicRelease.signerIdentityRegexp).toContain("Codefox-Technologies/(foxden|foxden-private)/");
    const signer = new RegExp(publicRelease.signerIdentityRegexp);
    const run = (repo: string, ref = "refs/heads/main") =>
      `https://github.com/${repo}/.github/workflows/public-release.yml@${ref}`;
    expect(signer.test(run("Codefox-Technologies/foxden"))).toBe(true);
    expect(signer.test(run("Codefox-Technologies/foxden"))).toBe(true);
    for (const other of [
      run("Codefox-Technologies/foxden-public-preview"),
      run("Codefox-Technologies/foxden-private-private"),
      run("Codefox-Technologies/foxdenx"),
      run("Someone-Else/foxden-private"),
      run("Codefox-Technologies/foxden", "refs/heads/rehearsal"),
      `${run("Codefox-Technologies/foxden")}x`,
    ]) {
      expect(signer.test(other)).toBe(false);
    }
  });

  test("the signer is the public release workflow, run from main", () => {
    expect(publicRelease.signerIdentityRegexp).toMatch(/^\^https:\/\/github\.com\/[^/]+\/[^/]+\/\\\.github\/workflows\/public-release\\\.yml@refs\/heads\/main\$$/);
    // The workflow is the private source's (the public copy does not carry it), so this half runs only there.
    const workflow = path.join(ROOT, ".github/workflows/public-release.yml");
    if (existsSync(workflow)) expect(readFileSync(workflow, "utf8")).toContain("tools/foxden/src/public-release.json");
  });
});
