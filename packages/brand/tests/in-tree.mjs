// What a test may assume is in this tree. Pulse (with Probe and Protocol) and Tonecast stay out of the public export
// (tools/public-repo/policy.json), so their marks and files are checked where Pulse is, and everything else everywhere.
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const repo = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
export const withPulse = existsSync(join(repo, 'products', 'pulse'));
const PRIVATE_MARK = /(^|\/|-)(pulse|probe|protocol)[-.]|(^|\/)tonecast\//;

/** A brand asset (path or name) this tree is expected to hold. */
export const markInTree = (rel) => withPulse || !PRIVATE_MARK.test(rel);
/** A repo path whose product is in this tree: Pulse and the company website are not in the public one. */
export const productInTree = (rel) => {
  const m = /^(?:products\/)?(pulse|web)\//.exec(rel);
  return !m || existsSync(join(repo, 'products', m[1]));
};
