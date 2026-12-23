/**
 * As the app draws them: compatibility forms fold, invisible characters vanish, white space runs are one
 * space, case folds. Script look-alikes (a Cyrillic a) still differ. One rule for SCIM's groups and the
 * team commands.
 */
const INVISIBLE_ALL = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;

export const teamNameKey = (name: string): string =>
  name.normalize("NFKC").replace(INVISIBLE_ALL, "").replace(/\s+/g, " ").trim().toLowerCase();
