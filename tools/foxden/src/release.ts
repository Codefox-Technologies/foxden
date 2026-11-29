import publicRelease from "./public-release.json";

/**
 * Where foxden's own releases live.
 * One constant in one file, because three places must agree and a
 * disagreement is invisible until someone's update 404s: `self-update`
 * resolves releases here, `init`'s plan fetches raw content from the same
 * repository, and `install.sh` (served by the auth app) hard-codes the
 * identical slug. The shell script cannot import this, so that pairing is a
 * convention the self-update tests pin rather than a type.
 */
export const REPO = "Codefox-Technologies/foxden";


/**
 * The public release (FL-39, FL-40): the repository whose GitHub releases a
 * machine with no Codefox sign-in installs and updates from, and the workflow
 * identity that signs them. Codefox's own releases stay on `REPO`, served
 * through the console; the public ones are built from the public copy by
 * `.github/workflows/public-release.yml`, which runs in the private repository,
 * and published to the public repository, `Codefox-Technologies/foxden`. The
 * private repository took the name `Codefox-Technologies/foxden` when
 * the public one took its old name, so the signer accepts the workflow from
 * either name and from nowhere else. `public-release.json` is the one place
 * these are written, and the tests hold install.sh, the export and the
 * workflow to it.
 */
export const PUBLIC_REPO: string = publicRelease.repository;
export const PUBLIC_SIGNER_IDENTITY_REGEXP: string = publicRelease.signerIdentityRegexp;

/**
 * A release tag's version, as something that sorts: `X.Y.Z` or `X.Y.Z-rc.N`,
 * the only shapes the tag scheme admits. A release ranks above every rc of the
 * same triple, and rc.10 above rc.9: GitHub's listing gets that wrong, which
 * is why nothing here trusts list order. Anything else is null: unknown, not
 * zero.
 */
export function parseVersion(version: string): number[] | null {
  const m = /^(\d+)\.(\d+)\.(\d+)(?:-rc\.(\d+))?$/.exec(version);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? Infinity : Number(m[4])];
}

/** Negative when `a` is older than `b`, positive when newer, 0 when equal;
 * null when either side is unrankable, so a caller that cannot judge says so
 * rather than guessing a direction. */
export function compareVersions(a: string, b: string): number | null {
  const x = parseVersion(a);
  const y = parseVersion(b);
  if (!x || !y) return null;
  for (let i = 0; i < x.length; i++) {
    if (x[i] !== y[i]) return x[i]! > y[i]! ? 1 : -1;
  }
  return 0;
}
