import { isStorableText } from "@/lib/core/storable";
import { invalidFilter } from "./errors";

/**
 * What Entra and Okta send: `eq` on a short list of attributes, joined by `and`, plus Entra's `id eq "…"
 * and members[value eq "…"]`. Anything else is `invalidFilter`, never a guess. A hand-written scanner, no
 * regular expression over the input, bounded by MAX_FILTER and MAX_TERMS.
 */
export const MAX_FILTER = 1024;
export const MAX_TERMS = 8;

export type FilterValue = string | boolean | number | null;
export interface FilterTerm { attr: string; value: FilterValue }

/** Lower-cased path (URN stripped) to the canonical name. */
export type FilterAttrs = Readonly<Record<string, string>>;

export const USER_FILTER_ATTRS: FilterAttrs = {
  id: "id", username: "userName", externalid: "externalId", "emails.value": "emails.value", "emails[value]": "emails.value",
};
export const GROUP_FILTER_ATTRS: FilterAttrs = {
  id: "id", displayname: "displayName", externalid: "externalId", "members.value": "members.value", "members[value]": "members.value",
};

const CORE_URN = /^urn:ietf:params:scim:schemas:core:2\.0:(user|group):/i;

/** With the core schema URN removed. */
export function normalisePath(path: string): string {
  return path.trim().replace(CORE_URN, "").toLowerCase();
}

export function parseFilter(input: string, attrs: FilterAttrs): FilterTerm[] {
  if (input.length > MAX_FILTER) throw invalidFilter(`A filter is limited to ${MAX_FILTER} characters.`);
  const s = input;
  let i = 0;
  const ws = () => { while (i < s.length && (s[i] === " " || s[i] === "\t")) i++; };
  const word = () => {
    const start = i;
    while (i < s.length && /[A-Za-z0-9:._$-]/.test(s[i]!)) i++;
    return s.slice(start, i);
  };
  const terms: FilterTerm[] = [];
  const unsupported = () => invalidFilter(`Sechura filters on ${[...new Set(Object.values(attrs))].join(", ")} with eq, joined by and.`);

  const value = (): FilterValue => {
    if (s[i] === '"') {
      const start = i++;
      while (i < s.length && s[i] !== '"') i += s[i] === "\\" ? 2 : 1;
      if (i >= s.length) throw invalidFilter("A quoted value isn't closed.");
      i++;
      let v: string;
      try { v = JSON.parse(s.slice(start, i)) as string; } catch { throw invalidFilter("A quoted value isn't valid."); }
      // A JSON escape can spell a NUL or a lone surrogate, which no query can carry.
      if (!isStorableText(v)) throw invalidFilter("A quoted value holds a character that can't be stored.");
      return v;
    }
    const w = word();
    if (/^true$/i.test(w)) return true;
    if (/^false$/i.test(w)) return false;
    if (/^null$/i.test(w)) return null;
    if (/^-?\d+(\.\d+)?$/.test(w)) return Number(w);
    throw invalidFilter("A filter value is a quoted string, true, false, null or a number.");
  };

  const eq = () => {
    ws();
    const op = word();
    if (!/^eq$/i.test(op)) throw op ? unsupported() : invalidFilter("A filter term needs an operator.");
    ws();
  };

  for (;;) {
    ws();
    if (terms.length >= MAX_TERMS) throw invalidFilter(`A filter has at most ${MAX_TERMS} terms.`);
    const path = normalisePath(word());
    if (!path) throw invalidFilter("A filter term starts with an attribute name.");
    if (s[i] === "[") {
      // attr[value eq "x"]: the one value-path form read here (members, emails).
      i++;
      ws();
      if (word().toLowerCase() !== "value") throw unsupported();
      eq();
      const v = value();
      ws();
      if (s[i] !== "]") throw invalidFilter("A [ isn't closed.");
      i++;
      const attr = attrs[`${path}[value]`];
      if (!attr) throw unsupported();
      terms.push({ attr, value: v });
    } else {
      const attr = attrs[path];
      if (!attr) throw unsupported();
      eq();
      terms.push({ attr, value: value() });
    }
    ws();
    if (i >= s.length) return terms;
    const join = word();
    if (!/^and$/i.test(join) || (s[i] !== " " && s[i] !== "\t")) throw join ? unsupported() : invalidFilter("Unexpected text in the filter.");
  }
}
