import assert from "node:assert/strict";
import { test } from "node:test";
import { rankPalette } from "../react/palette-rank.ts";

const row = (source, n, label) => ({ id: `${source}${n}`, group: "In other apps", label, search: ["Ada Byron"], source, order: n });

test("a full section still shows one row from every app that answered", () => {
  const crm = Array.from({ length: 5 }, (_, n) => row("fennec", n, "Ada Byron"));
  const meetings = Array.from({ length: 5 }, (_, n) => row("recall", n, "Call with Ada Byron"));
  const signed = { ...row("corsac", 0, "Supply agreement"), hint: "Signatures, Ada Byron" };
  const [section] = rankPalette([...crm, ...meetings, signed], "Ada Byron");
  assert.equal(section.commands.length, 8);
  assert.equal(section.commands.at(-1).id, "corsac0");
  assert.deepEqual(new Set(section.commands.map((c) => c.source)), new Set(["fennec", "recall", "corsac"]));
});
