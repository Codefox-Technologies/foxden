import { afterAll, describe, expect, it, vi } from "vitest";
import { glossaryWithAll, type GlossarySuggestion } from "./glossary-learn";
import { GLOSSARY_MAX_ENTRIES } from "./glossary";

vi.mock("server-only", () => ({}));
const { createTestDatabase } = await import("../tests/pg");
const testDb = await createTestDatabase();
const { applySchema, getDb } = await import("./db");
await applySchema();
const { reviewAllSuggestions } = await import("./glossary-review");
const { getGlossary } = await import("./glossary-store");
const { listSuggestions } = await import("./glossary-suggestions");
afterAll(() => testDb.drop());

const s = (term: string, soundsLike: string[] = [], kind: "new" | "variants" = "new"): GlossarySuggestion => ({
  id: term, term, kind, category: null, soundsLike, note: null, status: "pending", createdAt: "", updatedAt: "",
});
const e = (term: string, soundsLike: string[] = []) => ({ term, soundsLike, note: null });

describe("accepting every suggestion at once", () => {
  it("takes the spellings alone, so no transcript is rewritten, and leaves suggestions of more forms", () => {
    const { entries, added } = glossaryWithAll([e("Fennec")], [s("Claude", ["Cloud", "card"]), s("Fennec", ["Finac"], "variants")], false);
    expect(entries).toEqual([e("Fennec"), e("Claude")]);
    expect(added.map((x) => x.term)).toEqual(["Claude"]);
  });
  it("with the forms, drops one another term has and keeps the rest", () => {
    const { entries, added } = glossaryWithAll([e("Fennec")], [s("CAPE", ["Cape Call", "Fennec", "Claude"]), s("Claude", ["Cape Call", "Clawed"]), s("Fennec", ["Finac"], "variants")], true);
    expect(entries).toEqual([e("Fennec", ["Finac"]), e("CAPE", ["Cape Call"]), e("Claude", ["Clawed"])]);
    expect(added).toHaveLength(3);
  });
  it("leaves out what the glossary would refuse and goes on", () => {
    const { entries, added } = glossaryWithAll([e("Codefox", ["Fox"])], [s("codefox"), s("Fox"), s("Slack")], false);
    expect(added.map((x) => x.term)).toEqual(["Slack"]);
    expect(entries.map((x) => x.term)).toEqual(["Codefox", "Slack"]);
  });
  it("stops at the glossary's limit", () => {
    const full = Array.from({ length: GLOSSARY_MAX_ENTRIES - 1 }, (_, i) => e(`t${i}`));
    expect(glossaryWithAll(full, [s("One"), s("Two")], false).added.map((x) => x.term)).toEqual(["One"]);
  });
});

describe("deciding them in the store", () => {
  const ORG = "org_glossary_all";
  const seed = async (rows: GlossarySuggestion[], org = ORG) => {
    const db = getDb()!;
    for (const r of rows) {
      await db`insert into org_glossary_suggestions (id, org_id, term, kind, category, sounds_like, note, status, created_at, updated_at)
        values (${r.id}, ${org}, ${r.term}, ${r.kind}, null, ${db.json(r.soundsLike)}, null, 'pending', now(), now())`;
    }
  };
  const pending = async (org = ORG) => (await listSuggestions(org)).filter((x) => x.status === "pending").map((x) => x.term).sort();

  it("adds the ones named, leaves the rest and another company's, and dismisses", async () => {
    await seed([s("Claude", ["card"]), s("Slack"), s("Later"), s("Unseen")]);
    await seed([s("Theirs")], "org_other");

    expect(await reviewAllSuggestions(ORG, ["Claude", "Slack", "Theirs"], "accept", "a@acme.example")).toEqual({ ok: true, decided: 2, left: 0 });
    expect((await getGlossary(ORG)).entries.map((x) => [x.term, x.soundsLike]).sort()).toEqual([["Claude", []], ["Slack", []]]);
    expect(await pending()).toEqual(["Later", "Unseen"]);
    expect(await pending("org_other")).toEqual(["Theirs"]);

    expect(await reviewAllSuggestions(ORG, ["Later"], "dismiss", "a@acme.example")).toEqual({ ok: true, decided: 1, left: 0 });
    expect(await pending()).toEqual(["Unseen"]);
    expect((await getGlossary(ORG)).entries).toHaveLength(2);
  });
});
