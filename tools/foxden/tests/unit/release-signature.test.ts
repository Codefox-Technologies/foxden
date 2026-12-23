/** Who signed a release, checked without cosign: on the files of a real one (public release 0.1.1). */
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { signatureProblem, type SignedSums } from "../../src/release-signature.ts";
import { PUBLIC_SIGNER_IDENTITY_REGEXP } from "../../src/release.ts";

const read = (name: string): string => readFileSync(path.join(import.meta.dir, "../fixtures/release", name), "utf8");
const release: SignedSums = { sums: read("SHA256SUMS"), signature: read("SHA256SUMS.sig"), certificate: read("SHA256SUMS.pem") };
const codefox = { identity: new RegExp(PUBLIC_SIGNER_IDENTITY_REGEXP), issuer: "https://token.actions.githubusercontent.com" };

test("a release Codefox's workflow signed is taken, and nothing else is", () => {
  expect(signatureProblem(release, codefox)).toBeNull();
  // One digit of one checksum: the binary behind it is another binary.
  const other = release.sums.replace(/^./, (c) => (c === "0" ? "1" : "0"));
  expect(signatureProblem({ ...release, sums: other }, codefox)).toContain("does not match");
  expect(signatureProblem(release, { ...codefox, identity: /^https:\/\/github\.com\/somebody\/else$/ })).toContain("something other than Codefox");
  expect(signatureProblem(release, { ...codefox, issuer: "https://accounts.example.com" })).toContain("GitHub workflow");
  // A certificate that names Codefox but was not given out by Sigstore: anybody can write one.
  expect(signatureProblem({ ...release, certificate: "not a certificate" }, codefox)).not.toBeNull();
});
