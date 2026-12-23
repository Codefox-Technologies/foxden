// The demo's program table (demo/suite/programs.json, and Arctic in demo/compose.yml): every link between two products
// there has its secret at both ends, and the two are the same. A missing one shows as nothing at all: no meeting on a
// deal, a caller with no name, a form that makes no lead.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { linksByScheme } from "../../shared/src/env/links.ts";

const source = (path) => readFileSync(new URL(`../../../${path}`, import.meta.url), "utf8");

test("the demo gives both ends of every link between its products one secret, and the sender the receiver's address", () => {
  const table = JSON.parse(source("demo/suite/programs.json"));
  const envOf = Object.fromEntries(table.programs.map((p) => [p.name, { ...table.env, ...p.env }]));
  const compose = source("demo/compose.yml");
  const arctic = compose.slice(compose.indexOf("\n  arctic:\n"), compose.indexOf("\n  admin-seed:\n"));
  const products = {
    recall: Object.fromEntries([...arctic.matchAll(/^ {6}([A-Z_]+): (.+)$/gm)].map((m) => [m[1], m[2]])),
    fennec: envOf.fennec,
    corsac: envOf.corsac,
    pampas: envOf.pampas,
    communications: envOf.culpeo,
    library: envOf.library,
    cape: envOf.cape,
  };
  let checked = 0;
  for (const link of linksByScheme("box-key-file")) {
    const [from, to] = [products[link.from], products[link.to]];
    // Files are the one kind left out: a seed stores them as it runs, before Library is sure to answer.
    if (!from || !to || link.id.endsWith("-files->library")) continue;
    const secret = from[link.keys[link.from]];
    assert.ok(secret, `${link.id}: ${link.from} has no ${link.keys[link.from]}`);
    assert.equal(to[link.keys[link.to]], secret, `${link.id}: ${link.to}'s ${link.keys[link.to]} is another secret`);
    assert.ok(secret.startsWith(link.prefix ?? ""), `${link.id} starts with ${link.prefix}`);
    if (link.url) assert.equal(from[link.url.key], `${to.APP_ORIGIN ?? to.BASE_URL}${link.url.path}`, `${link.id}: ${link.url.key}`);
    checked += 1;
  }
  assert.ok(checked >= 13, `${checked} links`);
  // Fennec's and Library's workers and Cape's engine work for the app beside them, so they hold the same ends.
  for (const [program, app] of [["fennec-worker", "fennec"], ["cape-engine", "cape"], ["library-extractor", "library"]]) {
    for (const key of Object.keys(envOf[app]).filter((k) => /_SECRET$|^CORSAC_API_KEY$/.test(k))) assert.equal(envOf[program][key], envOf[app][key], `${program} ${key}`);
  }
});
