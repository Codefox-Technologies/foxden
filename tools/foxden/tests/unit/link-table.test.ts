/** One table says which products link to which (`packages/shared/src/env/links.ts`), and both readers take it from
 * there. This fails when the CLI writes a link row of its own, when a row's keys disagree with a manifest or a
 * product's `.env.prod.example`, and when either derivation scheme changes a byte: a live box must never see a secret
 * move. */
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { deriveSubkey } from "@codefox/shared/env/derive.ts";
import { PRODUCT_LINKS, linksByScheme } from "@codefox/shared/env/links.ts";
import { SUITE_LINKS } from "@codefox/shared/env/suite.ts";
import { deriveLinkSecret, LINKS } from "../../src/links.ts";
import { loadManifest } from "../../src/manifest/load.ts";

const REPO = new URL("../../../../", import.meta.url).pathname;

/** Recorded from the code as it stood before the table existed, with these fixed test keys. */
const BOX_KEY_FILE = "a".repeat(64);
const CODEFOX_BOX_KEY = "b".repeat(64);
const GOLDEN_FILE_SCHEME: Record<string, string> = {
  "arctic->fennec": "e_DZ40qA89iDYDH7CIHprqfEXLVVL1KW5q-r9g58_Xg",
  "corsac->fennec": "pxdelsP3JjJGk8w0eRuUsnBhdVgHP8w_XsOFCSGyVVY",
  "cape->fennec": "1MNbGK2ctQ3tp-_FhWcGI5rvTHcEl7tZVqPBgAGAcbo",
  "fennec->corsac": "csk_qHJNFkbpeH70J1MD9nhPRUM8fbMKnp9YJdSlCiTKBjI",
  "corsac-activity->fennec": "whsec_cMFkllf4sVW0ewWleNxIZlGIPODI4OTVYip1jrfiy0Q",
  "arctic->library": "2DDAM-Xh3QJEvIPSDFBm2kFUGBef5UPR78Bv-1HyK2Q",
  // Added with the brain's phone calls (H14); the rows around it are unchanged.
  "library->cape": "rvIDw7wbLsyBt_Pz8yZDRowSxG-KheGjsh0UAIYuBj4",
  // Added with the library file store; the rows above are unchanged.
  "corsac-files->library": "oIZLu5ujmAGuVIm_L8E3wM_0YzDXHJWg_TIrjgOLqZo",
  "pampas-files->library": "KUDaErSikM7bnZzV9UhhLw2ILX3BTZZoUA623b8o-WQ",
  "communications-files->library": "FRwphmKEymX8PNzyMW7qn3sW4LJzn8vx0fgEyJdL4iE",
  "fennec-files->library": "iMp85W_kGKV5A30wFxAojEf-t35vS0X28I04kx4j-Fc",
  // Added: Admin's gateway files; the rows above are unchanged.
  "management-files->library": "e4axuxA1BRXUZ70yPfDqEadsTrcG-mbvKqptoVLsq6U",
  // Added (H15): the Library and Fennec pair; the rows above are unchanged.
  "fennec->library": "HswkBrNKY8JbaaYlRMsBe0_Gmw2cFlsYz77_FhTupA4",
  // Added: website leads (Pampas to Fennec); the rows above are unchanged.
  "pampas->fennec": "ljULXHeFsb1zybdYdNTO5srX02QUK39cgU03CkgBfGU",
  // Added (SIGN-61): the Library and Corsac pair; the rows above are unchanged.
  "corsac->library": "FiE7TSw-XALqwToO4XB_YBcXcVa7mNx56jTGOSo4fAs",
  // Added (FNC-550): the Culpeo and Fennec pair; the rows above are unchanged.
  "communications->fennec": "yoQUTSYy8yHnE4HBjliAF9VjVLawRhle390tzUJmZKE",
  // Added: Library's key for Corsac; the rows above are unchanged.
  "library->corsac": "csk_rhUotVEEQIdI9TGEorAEOU949v4Xq3V38zRDvGub2l0",
  // Added: Corsac's webhook to Library; the rows above are unchanged.
  "corsac-webhook->library": "whsec_LyteRiNee7qkxpi1JlFu2LTlT4jqbAvlEvYJQjksmAA",
};
const GOLDEN_CODEFOX_SCHEME: Record<string, string> = {
  "feed:recall": "AgdAZn_PDP7Vn7UTUolC1iwN45hqgiRgM1q_aUXD9ws",
  "feed:fennec": "u9X10uY52FlDS6ByQYa5t7VqnNIT9qZw2-XGO675Dl0",
  "feed:corsac": "5o7Ma8pztdd9B-p8yEIyAEUFuSn2U_h364V5cXJONZA",
  "feed:pampas": "lVGKv6WnIp1t4wdgk-oinCCtkct5F1RKABtcgD_XDgY",
  "feed:pulse": "o7v9hG40sHDLDej8Ne8ICvYn_fEdvIppUppi-LAnF-4",
  "feed:communications": "P3YThs8wVd6RVvTVElk-d1fkO8Fqfhk0yS-raV1lGWM",
  "feed:cape": "QRUsDl-XSlr8Rp6dpvVAF5uzuMRCQg7PJH9NByuGmPY",
  "feed:library": "xGTmD0vBywjWAMj5R4vV0BjuMTai6RoWetL4cAoH7Ak",
  "bug-intake": "aLJlCnBCmgD2QWB74tKbRR7sVqG2Y7r4v6PfWxxTZE8",
  // Added with the library file store; the rows around them are unchanged.
  "files:fennec": "gde1PQN4biyfQSfpgqWAyVXRqukfl48UzZf7v-fT-9k",
  "files:corsac": "t_Y-t138QeA24ECckE4nzm0CXQieisQ6mhRh9OxGvqo",
  "files:pampas": "0ZFudDDlQNl1KtEGnE9OWsSNhDvlDF918nm0AACK7NM",
  "files:communications": "a189XnKoFhEYiP7wlugRbXSLG5UiYy2blSyUsFLyD24",
  "files:management": "1HBM3MCd9tPef7Ws5L2uhGmwzPuMEe_PQ5YrpLm-rw8",
  "handoff:fennec-pulse": "-8b6MLQlSk46aohv_tlf-WjNOQu_fsNLjcYqA_Yhsf4",
  "webhook:recall-fennec": "hpWnnKvJ0GANm_5ZTCoKR11OJ5eVsioOuk4Hs5kzTUI",
  "events:corsac-fennec": "3o4Oakqo1T79vhPGSW7yNSRoUvqDylNMSfWFGcGP-bw",
  "website:pampas-fennec": "UxplOlSDAMioFe7EHozqFN0eWb5Lv4xh1lnYRxucHxc",
};

describe("the CLI reads the table and defines no link of its own", () => {
  test("LINKS is the table's box-key-file rows, the same objects, in order", () => {
    const rows = linksByScheme("box-key-file");
    expect(LINKS.length).toBe(rows.length);
    LINKS.forEach((l, i) => expect(l).toBe(rows[i]!));
  });

  test("src/links.ts holds no row literal: no id, no keys object, no env key name", () => {
    const text = readFileSync(new URL("../../src/links.ts", import.meta.url), "utf8");
    expect(text).not.toMatch(/id:\s*"[a-z-]+->[a-z-]+"/);
    expect(text).not.toMatch(/\bkeys:\s*\{/);
    for (const l of PRODUCT_LINKS) for (const key of Object.values(l.keys)) expect(text).not.toContain(`"${key}"`);
  });

  test("the one table is read by the products' view too: SUITE_LINKS is its codefox-box-key rows", () => {
    const rows = linksByScheme("codefox-box-key");
    expect(SUITE_LINKS.map((s) => [s.purpose, ...s.apps])).toEqual(rows.map((r) => [r.purpose, r.from, r.to]));
  });
});

describe("the table agrees with the manifests and the env examples", () => {
  test("every key of every row is in that product's manifest and in its .env.prod.example", () => {
    for (const link of PRODUCT_LINKS) {
      for (const [id, key] of Object.entries(link.keys)) {
        const m = loadManifest(id);
        expect([...m.env.map((r) => r.key), ...m.unmanaged], `${link.id}: ${id} manifest`).toContain(key);
        // The public copy leaves Pulse out while its manifest stays compiled in: its example is not there to read.
        if (!existsSync(REPO + m.productPath)) continue;
        const example = readFileSync(REPO + m.envExample, "utf8");
        expect(new RegExp(`^#?\\s*${key}=`, "m").test(example), `${link.id}: ${key} in ${m.envExample}`).toBe(true);
      }
      expect(Object.keys(link.keys).every((id) => id === link.from || id === link.to), `${link.id}: keys name its ends`).toBe(true);
    }
  });

  test("an installer-written URL key is in the sender's manifest", () => {
    for (const link of linksByScheme("box-key-file")) {
      if (link.url) expect(loadManifest(link.from).unmanaged, link.id).toContain(link.url.key);
    }
  });

  test("ids are unique, and a pair both schemes name (arctic->fennec, corsac->fennec) uses the same keys in each", () => {
    const ids = PRODUCT_LINKS.map((l) => l.id);
    expect(new Set(ids).size).toBe(ids.length);
    const both = [
      ["arctic->fennec", "webhook:recall-fennec"],
      ["corsac->fennec", "events:corsac-fennec"],
    ] as const;
    const byId = new Map(PRODUCT_LINKS.map((l) => [l.id, l]));
    for (const [f, c] of both) expect(byId.get(c)!.keys, `${f} and ${c}`).toEqual(byId.get(f)!.keys);
  });
});

describe("no derived secret moved", () => {
  test("box-key-file: HKDF over the box key, byte-identical to before the table", () => {
    expect(Object.fromEntries(LINKS.map((l) => [l.id, deriveLinkSecret(BOX_KEY_FILE, l)]))).toEqual(GOLDEN_FILE_SCHEME);
  });

  test("codefox-box-key: HMAC over CODEFOX_BOX_KEY per purpose, byte-identical to before the table", () => {
    const purposes = [...new Set(linksByScheme("codefox-box-key").map((l) => l.purpose))];
    expect(Object.fromEntries(purposes.map((p) => [p, deriveSubkey(CODEFOX_BOX_KEY, p)]))).toEqual(GOLDEN_CODEFOX_SCHEME);
  });
});
