import { describe, expect, it } from "vitest";
import {
  applyGlossary,
  applyGlossaryToSummary,
  glossaryMatcher,
  validateGlossary,
  type GlossaryEntry,
} from "./glossary";

const entries: GlossaryEntry[] = [
  { term: "Codefox", soundsLike: ["code fox", "codefocks"], note: null },
  { term: "Zoltan", soundsLike: ["soltan", "zoltaan"], note: "CTO" },
  { term: "kubectl", soundsLike: ["cube cuddle", "kube control"], note: null },
  { term: "Ty Mendes", soundsLike: ["Mendez"], note: null },
];

describe("applyGlossary: the spelling pass", () => {
  it("swaps a listed mishearing for its term", () => {
    expect(applyGlossary("Welcome to code fox, I'm soltan.", entries)).toBe("Welcome to Codefox, I'm Zoltan.");
  });

  it("matches whole words only, never inside a longer word", () => {
    expect(applyGlossary("Soltana and soltans and xsoltan and soltan_2", entries)).toBe(
      "Soltana and soltans and xsoltan and soltan_2",
    );
    expect(applyGlossary("codefocksy", entries)).toBe("codefocksy");
    // Punctuation and line edges are bounds.
    expect(applyGlossary("(soltan)\nsoltan", entries)).toBe("(Zoltan)\nZoltan");
  });

  it("matches across case and spacing, and writes a capitalised term exactly", () => {
    expect(applyGlossary("CODE FOX and Code  Fox and SOLTAN", entries)).toBe("Codefox and Codefox and Zoltan");
  });

  it("gives an all-lowercase term the case of the text it replaces", () => {
    expect(applyGlossary("Cube cuddle first. then cube cuddle. KUBE CONTROL!", entries)).toBe(
      "Kubectl first. then kubectl. KUBECTL!",
    );
  });

  it("is idempotent, including a variant that sits inside a longer term", () => {
    const once = applyGlossary("Ty Mendes met Mendez, code fox, soltan, cube cuddle.", entries);
    expect(once).toBe("Ty Mendes met Ty Mendes, Codefox, Zoltan, kubectl.");
    expect(applyGlossary(once, entries)).toBe(once);
    expect(applyGlossary("Ty Mendes", entries)).toBe("Ty Mendes");
  });

  it("leaves a term's own different casing alone unless that casing is listed", () => {
    // "codefox" is not a listed variant, so it is not this pass's to change.
    expect(applyGlossary("codefox", entries)).toBe("codefox");
    const withCase: GlossaryEntry[] = [{ term: "Codefox", soundsLike: ["codefox"], note: null }];
    expect(applyGlossary("codefox and Codefox", withCase)).toBe("Codefox and Codefox");
  });

  it("never rewrites links or inline code", () => {
    const md = "See https://example.test/soltan/code-fox and `soltan` — soltan said so.";
    expect(applyGlossary(md, entries)).toBe("See https://example.test/soltan/code-fox and `soltan` — Zoltan said so.");
  });

  it("treats regex characters in a variant as literal text", () => {
    const odd: GlossaryEntry[] = [{ term: "C++", soundsLike: ["c plus plus", "c.p.p"], note: null }];
    expect(applyGlossary("we use c plus plus, and c.p.p, not cXpXp", odd)).toBe("we use C++, and C++, not cXpXp");
  });

  it("does nothing without variants or a fuzzy-eligible term", () => {
    expect(glossaryMatcher([])).toBeNull();
    // "Mo" folds below the fuzzy length floor, so nothing can act on it.
    expect(glossaryMatcher([{ term: "Mo", soundsLike: [], note: null }])).toBeNull();
    expect(applyGlossary("code fox", [])).toBe("code fox");
  });

  it("corrects the recap's words and keeps action-item ids", () => {
    const summary = {
      tldr: "soltan demoed code fox",
      decisions: ["ship code fox"],
      topics: ["soltan"],
      actionItems: [{ id: "a_1", text: "soltan deploys", owner: "soltan", done: false }],
    };
    const fixed = applyGlossaryToSummary(summary, entries);
    expect(fixed.tldr).toBe("Zoltan demoed Codefox");
    expect(fixed.decisions).toEqual(["ship Codefox"]);
    expect(fixed.topics).toEqual(["Zoltan"]);
    expect(fixed.actionItems[0]).toMatchObject({ id: "a_1", text: "Zoltan deploys", owner: "Zoltan" });
  });
});

describe("fuzzy: the mishearings nobody listed", () => {
  const auto: GlossaryEntry[] = [
    { term: "Zoltan", soundsLike: [], note: null },
    { term: "Codefox", soundsLike: [], note: null },
  ];

  it("catches an unlisted mishearing: same sound, tight spelling, whole word", () => {
    expect(applyGlossary("I'm soltan from codefoks.", auto)).toBe("I'm Zoltan from Codefox.");
    // Punctuation and possessives ride along; the word itself is the span.
    expect(applyGlossary("(soltan's) turn", auto)).toBe("(Zoltan's) turn");
  });

  it("refuses same-sound words the edit budget rejects", () => {
    // "sultan" is two edits from "Zoltan"; "soltana" is a name of its own.
    expect(applyGlossary("the sultan and Soltana arrived", auto)).toBe("the sultan and Soltana arrived");
  });

  it("never rewrites a common English word, however close it sounds", () => {
    const people: GlossaryEntry[] = [
      { term: "Marc", soundsLike: [], note: null },
      { term: "Weka", soundsLike: [], note: null },
    ];
    expect(applyGlossary("mark the ticket and check the data", people)).toBe(
      "mark the ticket and check the data",
    );
  });

  it("leaves a term and a listed spelling alone in any casing", () => {
    // A casing the admin never listed is not this pass's to change, fuzzy
    // included: "ZOLTAN" and "zoltan" are already the term.
    expect(applyGlossary("ZOLTAN zoltan", auto)).toBe("ZOLTAN zoltan");
    const listed: GlossaryEntry[] = [{ term: "Zoltan", soundsLike: ["soltan"], note: null }];
    expect(applyGlossary("soltan", listed)).toBe("Zoltan");
  });

  it("shelves a sound two terms share: only exact listing corrects it", () => {
    const clash: GlossaryEntry[] = [
      { term: "Jenson", soundsLike: [], note: null },
      { term: "Jensen", soundsLike: [], note: null },
    ];
    expect(applyGlossary("jensan spoke", clash)).toBe("jensan spoke");
    expect(applyGlossary("Jenson spoke", clash)).toBe("Jenson spoke");
  });

  it("keeps the exact layer's protections and bounds", () => {
    expect(applyGlossary("see https://example.test/soltan and `soltan`", auto)).toBe(
      "see https://example.test/soltan and `soltan`",
    );
    expect(applyGlossary("soltana and soltans and xsoltan", auto)).toBe("soltana and soltans and xsoltan");
  });

  it("caps fuzzy replacements in one text", () => {
    const text = Array.from({ length: 150 }, () => "soltan").join(" ");
    const fixed = applyGlossary(text, auto);
    const kept = fixed.split(" ").filter((w) => w === "soltan").length;
    const wrote = fixed.split(" ").filter((w) => w === "Zoltan").length;
    expect(wrote).toBe(100);
    expect(kept).toBe(50);
  });

  it("stays idempotent: a second run changes nothing", () => {
    const once = applyGlossary("soltan demoed codefoks with soltan", auto);
    expect(applyGlossary(once, auto)).toBe(once);
  });

  it("is multiword-term safe: a phrase is corrected only as listed", () => {
    const phrase: GlossaryEntry[] = [{ term: "Ty Mendes", soundsLike: [], note: null }];
    expect(applyGlossary("ty mendez spoke", phrase)).toBe("ty mendez spoke");
    expect(applyGlossary("Ty Mendes spoke", phrase)).toBe("Ty Mendes spoke");
  });
});

describe("validateGlossary", () => {
  it("cleans entries and drops a variant identical to its term", () => {
    const r = validateGlossary([
      { term: "  Codefox ", soundsLike: [" code   fox ", "Codefox", "", "code fox"], note: "  " },
    ]);
    expect(r).toEqual({ ok: true, value: [{ term: "Codefox", soundsLike: ["code fox"], note: null }] });
  });

  it("refuses a non-list, a missing term, and a duplicate term", () => {
    expect(validateGlossary({}).ok).toBe(false);
    expect(validateGlossary([{ soundsLike: ["x"] }]).ok).toBe(false);
    expect(validateGlossary([{ term: "Zoltan" }, { term: "zoltan" }]).ok).toBe(false);
  });

  it("refuses a variant shared by two terms, or one that is another term", () => {
    expect(validateGlossary([{ term: "A1", soundsLike: ["ay"] }, { term: "B1", soundsLike: ["AY"] }]).ok).toBe(false);
    expect(validateGlossary([{ term: "Zoltan" }, { term: "Soltan Co", soundsLike: ["zoltan"] }]).ok).toBe(false);
  });

  it("refuses oversized fields", () => {
    expect(validateGlossary([{ term: "x".repeat(81) }]).ok).toBe(false);
    expect(validateGlossary([{ term: "T", note: "n".repeat(201) }]).ok).toBe(false);
    expect(validateGlossary([{ term: "T", soundsLike: Array.from({ length: 11 }, (_, i) => `v${i}`) }]).ok).toBe(false);
    expect(validateGlossary([{ term: "T", soundsLike: "not a list" }]).ok).toBe(false);
  });
});
