/** RFC 5321's path limit. */
export const EMAIL_MAX = 254;

const EMAIL = /^[^\s@,;<>"()[\]\\]+@[^\s@,;<>"()[\]\\]+\.[^\s@,;<>"()[\]\\]{2,}$/;

/** What an import, a suppression and the unique index match on. */
export { normalizeEmail } from "@codefox/shared/tenancy/domains.ts";

export function isEmail(raw: string): boolean {
  const s = raw.trim();
  return s.length > 0 && s.length <= EMAIL_MAX && EMAIL.test(s);
}

/** For a LIKE pattern. */
export function escapeLike(text: string): string {
  return text.replace(/[\\%_]/g, (c) => `\\${c}`);
}
