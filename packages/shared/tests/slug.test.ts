import { describe, expect, it } from "vitest";
import { slugify } from "../src/format/slug.ts";

/**
 * Every slug below is stored or sent: a Library space's slug and a room
 * section's anchor, an Arctic meeting URL, a Pampas form key, a Fennec
 * template key. Each product's original rule is copied here verbatim
 * (frozen, never edited) and the shared call that replaced it must agree
 * with it on every input, so moving onto the shared rule changes no value
 * already in a database or a link.
 */
const LEGACY = {
  librarySpace: (name: string) => {
    const slug = name.normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48).replace(/-+$/, "");
    return slug || "space";
  },
  libraryRoomSection: (s: string) =>
    String(s).toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/<[^>]+>/g, "").replace(/&[a-z]+;/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, ""),
  arcticTitle: (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "meeting",
  pampasFormKey: (name: string) => {
    const slug = name.toLowerCase().trim().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
    if (!slug) return "";
    return /^[a-z]/.test(slug) ? slug : `form_${slug}`;
  },
  fennecTemplate: (input: string) => input.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, ""),
};

const SHARED = {
  librarySpace: (s: string) => slugify(s, { decompose: "before-lowercase", maxLength: 48, retrimAfterCut: true, fallback: "space" }),
  libraryRoomSection: (s: string) => slugify(s, { decompose: "strip-marks", stripMarkup: true }),
  arcticTitle: (s: string) => slugify(s, { maxLength: 60, fallback: "meeting" }),
  pampasFormKey: (s: string) => {
    const slug = slugify(s, { separator: "_" });
    if (!slug) return "";
    return /^[a-z]/.test(slug) ? slug : `form_${slug}`;
  },
  fennecTemplate: (s: string) => slugify(s),
};

const CORPUS = [
  "", " ", "---", "___", "Hello World", "  Hello   World  ", "Résumé", "Café Bar", "Ångström Ünïcödé", "İstanbul",
  "ﬁle ﬂow", "Ⅻ chapter", "①②③", "Straße", "日本語", "emoji 🦊 fox", "<b>Bold</b> &amp; plain", "a&b;c<d>e",
  "123 numbers first", "_under_score_", "-dash-", "Tab\tand\nnewline", "a".repeat(70), `${"a".repeat(59)} b`,
  `${"ab ".repeat(30)}`, "x".repeat(47) + "-yz", "MiXeD CaSe 42", "dots.and/slashes\\here", " nbsp em",
];

function fuzz(n: number): string[] {
  const pool = "aZ9 -_.ÉéñÑçÇ<>&;/ \t🦊ﬁ́ı";
  const chars = Array.from(pool);
  let seed = 7;
  const next = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff), seed);
  return Array.from({ length: n }, () => Array.from({ length: next() % 80 }, () => chars[next() % chars.length]).join(""));
}

describe("slugify reproduces each product's stored rule", () => {
  for (const name of Object.keys(LEGACY) as Array<keyof typeof LEGACY>) {
    it(`${name}: identical on the corpus and 2000 fuzzed inputs`, () => {
      for (const input of [...CORPUS, ...fuzz(2000)]) expect(SHARED[name](input), JSON.stringify(input)).toBe(LEGACY[name](input));
    });
  }

  it("defaults: hyphen, trimmed, empty when nothing is left", () => {
    expect(slugify("  Hello, World!  ")).toBe("hello-world");
    expect(slugify("!!!")).toBe("");
  });
});
