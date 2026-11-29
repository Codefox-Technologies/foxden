import { describe, expect, test } from "bun:test";
import * as path from "node:path";
import { composeDollarEscape, composeDollarUnescape } from "../../src/env/escape.ts";
import { effectiveValue, isBlankValue, parseEnv, readEnvValues, serializeEnv } from "../../src/env/parse.ts";
import {
  applySeedOps,
  commentOutBlankOptional,
  commentedKeyOf,
  freshEnvFromExample,
  seedEnv,
} from "../../src/env/seed.ts";
import { optionalEnvKeys } from "../../src/manifest/keys.ts";
import { loadManifest } from "../../src/manifest/load.ts";
import { FakeFs } from "../support/fake-runner.ts";

// Copied verbatim from products/arctic/.env.prod.example (research notes
// 2026-09-01 §1 step 8, §2), so the golden tests run the real 66-key contract.
const FIXTURE_PATH = path.join(import.meta.dir, "../fixtures/env/env.prod.example");

// A literal bcrypt hash shape, never a real one: `$2a$` cost `$` salt+digest.
const BCRYPT_HASH = "$2a$14$abcdefghijklmnopqrstuvXYZ0123456789012345678901234";

describe("parseEnv / serializeEnv", () => {
  test("round-trips the real .env.prod.example byte-identically when untouched", async () => {
    const original = await Bun.file(FIXTURE_PATH).text();
    const lines = parseEnv(original);
    expect(serializeEnv(lines)).toBe(original);
  });

  test("classifies KEY=value lines as kv and everything else as other", () => {
    const lines = parseEnv(["STACK_NAME=codefox-recall", "# a comment", "", "ANTHROPIC_API_KEY="].join("\n"));
    expect(lines[0]).toEqual({ kind: "kv", key: "STACK_NAME", value: "codefox-recall", raw: "STACK_NAME=codefox-recall" });
    expect(lines[1]).toEqual({ kind: "other", raw: "# a comment" });
    expect(lines[2]).toEqual({ kind: "other", raw: "" });
    expect(lines[3]).toEqual({ kind: "kv", key: "ANTHROPIC_API_KEY", value: "", raw: "ANTHROPIC_API_KEY=" });
  });
});

/** `/opt/recall/.env` holding `lines`, after one `seedEnv` pass of `ops`: the fs and the file's lines. */
async function seeded(lines: string[], ops: Parameters<typeof seedEnv>[2]) {
  const fs = new FakeFs();
  fs.seed("/opt/recall/.env", lines.join("\n"), 0o644);
  await seedEnv(fs, "/opt/recall/.env", ops);
  return { fs, lines: (await fs.readFile("/opt/recall/.env")).split("\n") };
}

describe("seedEnv", () => {
  test("replaces an existing key in place, preserving its position", async () => {
    const { lines } = await seeded(["FIRST=1", "STACK_NAME=old", "LAST=3"], [{ key: "STACK_NAME", value: "codefox-recall" }]);
    expect(lines).toEqual(["FIRST=1", "STACK_NAME=codefox-recall", "LAST=3"]);
  });

  test("appends a missing key at the end", async () => {
    const { lines } = await seeded(["FIRST=1", "LAST=3"], [{ key: "CRON_SECRET", value: "abc123" }]);
    expect(lines).toEqual(["FIRST=1", "LAST=3", "CRON_SECRET=abc123"]);
  });

  test("a file that ends in a newline still ends in one — a later `>>` never lands on the new key's line", async () => {
    const fs = new FakeFs();
    fs.seed("/opt/corsac/.env", "FIRST=1\nLAST=3\n");

    await seedEnv(fs, "/opt/corsac/.env", [
      { key: "COMPOSE_PROFILES", value: "updater" },
      { key: "UPDATER_SECRET", value: "abc123" },
    ]);

    const text = await fs.readFile("/opt/corsac/.env");
    expect(text).toBe("FIRST=1\nLAST=3\nCOMPOSE_PROFILES=updater\nUPDATER_SECRET=abc123\n");
    // What the updater sidecar does next (packages/updater/update.sh):
    expect(parseEnv(`${text}TAG=${"a".repeat(40)}\n`).find((l) => l.kind === "kv" && l.key === "UPDATER_SECRET")).toMatchObject({ value: "abc123" });
  });

  test("ifBlank leaves an existing non-empty value untouched", async () => {
    const { lines } = await seeded(["ARCTIC_UPDATER_SECRET=already-set-secret", "ARCTIC_UPDATER_URL="], [
      { key: "ARCTIC_UPDATER_SECRET", value: "fresh-secret", ifBlank: true },
      { key: "ARCTIC_UPDATER_URL", value: "http://updater:9010/cgi-bin", ifBlank: true },
    ]);
    expect(lines).toContain("ARCTIC_UPDATER_SECRET=already-set-secret");
    expect(lines).toContain("ARCTIC_UPDATER_URL=http://updater:9010/cgi-bin");
  });

  test("ifBlank sets the value when the key is entirely missing", async () => {
    const { lines } = await seeded(["FIRST=1"], [{ key: "ARCTIC_UPDATER_SECRET", value: "new-secret", ifBlank: true }]);
    expect(lines).toContain("ARCTIC_UPDATER_SECRET=new-secret");
  });

  test("re-running the same seed ops is a no-op byte-wise", async () => {
    const fs = new FakeFs();
    fs.seed(
      "/opt/recall/.env",
      ["STACK_NAME=old", "COMPOSE_PROFILES=", "# trailing comment"].join("\n"),
    );
    const ops = [
      { key: "STACK_NAME", value: "codefox-recall" },
      { key: "COMPOSE_PROFILES", value: "tls,updater" },
    ];

    await seedEnv(fs, "/opt/recall/.env", ops);
    const afterFirst = await fs.readFile("/opt/recall/.env");

    await seedEnv(fs, "/opt/recall/.env", ops);
    const afterSecond = await fs.readFile("/opt/recall/.env");

    expect(afterSecond).toBe(afterFirst);
  });

  test("writes atomically at mode 0600", async () => {
    const { fs } = await seeded(["FIRST=1"], [{ key: "FIRST", value: "2" }]);
    expect(fs.atomicWrites).toContain("/opt/recall/.env");
    expect(fs.modeOf("/opt/recall/.env")).toBe(0o600);
  });
});

describe("freshEnvFromExample", () => {
  test("copies the example preserving comments byte-for-byte", async () => {
    const fs = new FakeFs();
    const example = await Bun.file(FIXTURE_PATH).text();
    fs.seed("/opt/recall/.env.prod.example", example);

    await freshEnvFromExample(fs, "/opt/recall/.env.prod.example", "/opt/recall/.env");

    expect(await fs.readFile("/opt/recall/.env")).toBe(example);
    expect(fs.modeOf("/opt/recall/.env")).toBe(0o600);
  });

  test("fresh path: copy then seed applies generated values on top", async () => {
    const fs = new FakeFs();
    const example = await Bun.file(FIXTURE_PATH).text();
    fs.seed("/opt/recall/.env.prod.example", example);

    await freshEnvFromExample(fs, "/opt/recall/.env.prod.example", "/opt/recall/.env");
    await seedEnv(fs, "/opt/recall/.env", [
      { key: "STACK_NAME", value: "codefox-recall" },
      { key: "APP_URL", value: "https://arctic.example.com" },
    ]);

    const written = await fs.readFile("/opt/recall/.env");
    expect(written).toContain("STACK_NAME=codefox-recall");
    expect(written).toContain("APP_URL=https://arctic.example.com");
    // Comments from the example survive the seed pass untouched.
    expect(written).toContain("# --- Stack identity ---");
  });
});

describe("compose $$ escape — the bcrypt truncation trap", () => {
  test("doubles every $ on escape and collapses back on unescape", () => {
    const escaped = composeDollarEscape(BCRYPT_HASH);
    expect(escaped).toBe(BCRYPT_HASH.split("$").join("$$"));
    expect(composeDollarUnescape(escaped)).toBe(BCRYPT_HASH);
  });

  test("a bcrypt hash survives escape -> env write -> compose-style read unchanged", async () => {
    const fs = new FakeFs();
    fs.seed("/opt/recall/.env", "ARCTIC_BASIC_AUTH_HASH=");

    await seedEnv(fs, "/opt/recall/.env", [
      { key: "ARCTIC_BASIC_AUTH_HASH", value: composeDollarEscape(BCRYPT_HASH) },
    ]);

    const written = await fs.readFile("/opt/recall/.env");
    const line = parseEnv(written).find((l) => l.kind === "kv" && l.key === "ARCTIC_BASIC_AUTH_HASH");
    expect(line?.kind).toBe("kv");
    const storedValue = line && line.kind === "kv" ? line.value : "";

    // storedValue is the on-disk ($$-doubled) form; simulate Compose's interpolation.
    const composeInterpolated = composeDollarUnescape(storedValue);
    expect(composeInterpolated).toBe(BCRYPT_HASH);
  });
});

// `KEY=` is not "unset": Compose hands the container the empty string, and a
// product whose default lives in a `{$KEY:default}` placeholder never sees it.
// A blank ARCTIC_ACME_CA became "" as Caddy's ACME directory URL and stopped
// the proxy dead on a box carrying nothing but the shipped example.
describe("commentOutBlankOptional", () => {
  const optional = new Set(["ARCTIC_ACME_CA", "BACKUP_RCLONE_REMOTE", "ANTHROPIC_API_KEY"]);
  const commentOut = (text: string): string =>
    serializeEnv(commentOutBlankOptional(parseEnv(text), optional));

  test.each([
    ["a blank optional key is commented out", "ARCTIC_ACME_CA=", "# ARCTIC_ACME_CA="],
    ["a set optional key is left alone", "ARCTIC_ACME_CA=https://acme-staging.example/dir", "ARCTIC_ACME_CA=https://acme-staging.example/dir"],
    ["a REQUIRED key stays exactly as written, blank included", "AUTH_SECRET=", "AUTH_SECRET="],
    [
      "the example's own trailing note is commented with the line, not lost",
      "BACKUP_RCLONE_REMOTE=      # e.g. s3recall:arctic",
      "# BACKUP_RCLONE_REMOTE=      # e.g. s3recall:arctic",
    ],
    ["a `#` INSIDE a value is a value, not a comment", "ANTHROPIC_API_KEY=sk-ant#1", "ANTHROPIC_API_KEY=sk-ant#1"],
    [
      "comments and other lines pass through untouched",
      "# a note\n\nARCTIC_ACME_CA=\nAUTH_SECRET=abc\n",
      "# a note\n\n# ARCTIC_ACME_CA=\nAUTH_SECRET=abc\n",
    ],
  ])("%s", (_why, text, expected) => {
    expect(commentOut(text)).toBe(expected);
  });

  test("it is idempotent — a second pass changes nothing", () => {
    const once = commentOut("ARCTIC_ACME_CA=\nAUTH_SECRET=abc");
    expect(commentOut(once)).toBe(once);
  });
});

describe("a commented key round-trips", () => {
  test("commentedKeyOf reads both spellings of an EMPTY commented key, and nothing else", () => {
    expect(commentedKeyOf("# ARCTIC_ACME_CA=")).toBe("ARCTIC_ACME_CA");
    expect(commentedKeyOf("#ARCTIC_ACME_CA=")).toBe("ARCTIC_ACME_CA");
    expect(commentedKeyOf("# ARCTIC_ACME_CA=     # LE staging escape hatch")).toBe("ARCTIC_ACME_CA");
    // A commented line with a value is an example's documentation, not the
    // key's line: `set APP_URL` must not overwrite it in place.
    expect(commentedKeyOf("#ARCTIC_ACME_CA=x")).toBeNull();
    expect(commentedKeyOf("# APP_URL=https://meet.example.com")).toBeNull();
    expect(commentedKeyOf("# a prose comment")).toBeNull();
    expect(commentedKeyOf("ARCTIC_ACME_CA=")).toBeNull();
  });

  test("setting a commented-out key revives THAT line — no second line below it", () => {
    const text = "# ARCTIC_ACME_CA=     # LE staging escape hatch\nAUTH_SECRET=abc";
    const after = serializeEnv(applySeedOps(parseEnv(text), [{ key: "ARCTIC_ACME_CA", value: "https://staging" }]));
    expect(after).toBe("ARCTIC_ACME_CA=https://staging\nAUTH_SECRET=abc");
  });

  test("`ifBlank` treats a commented key as blank — it is unset to the container", () => {
    const after = serializeEnv(
      applySeedOps(parseEnv("# CRON_SECRET="), [{ key: "CRON_SECRET", value: "abc", ifBlank: true }]),
    );
    expect(after).toBe("CRON_SECRET=abc");
  });
});

describe("optionalEnvKeys", () => {
  test("every unmanaged key is optional — the CLI writes none of them", () => {
    const manifest = loadManifest("recall");
    const keys = optionalEnvKeys(manifest);
    for (const key of manifest.unmanaged) expect(keys.has(key)).toBe(true);
    expect(keys.has("ARCTIC_ACME_CA")).toBe(true);
  });

  test("kind:optional and an optional prompt are in; every required row is out", () => {
    const keys = optionalEnvKeys(loadManifest("recall"));
    expect(keys.has("TAG")).toBe(true); // kind: optional
    expect(keys.has("COMPOSE_FILE")).toBe(true); // kind: optional
    expect(keys.has("RECALL_REGISTRY_TOKEN")).toBe(true); // prompted, optional: the pull pair is optional
    expect(keys.has("ARCTIC_BASIC_AUTH_USER")).toBe(false); // prompted, required
    expect(keys.has("AUTH_SECRET")).toBe(false); // generated
    expect(keys.has("APP_URL")).toBe(false); // derived
    expect(keys.has("COMPOSE_PROFILES")).toBe(false); // fixed
    expect(keys.has("STACK_NAME")).toBe(false); // immutable
  });

  test("every manifest agrees: no required row is ever called optional", () => {
    for (const id of ["recall", "fennec", "management", "pampas", "corsac"] as const) {
      const manifest = loadManifest(id);
      const keys = optionalEnvKeys(manifest);
      for (const row of manifest.env) {
        const optional = row.kind === "optional" || (row.kind === "prompted" && row.optional === true)
          || (row.kind === "derived" && row.initialOnly === true);
        expect([id, row.key, keys.has(row.key)]).toEqual([id, row.key, optional]);
      }
    }
  });
});

describe("env/parse — what a value means, as Compose reads it", () => {
  test("effectiveValue strips a trailing comment, one pair of quotes, and padding", () => {
    expect(effectiveValue("abc")).toBe("abc");
    expect(effectiveValue("  abc  ")).toBe("abc");
    expect(effectiveValue("1 # on")).toBe("1");
    expect(effectiveValue("1\t# on")).toBe("1");
    expect(effectiveValue('"a b"')).toBe("a b");
    expect(effectiveValue("'a b'")).toBe("a b");
    // A `#` inside quotes, or glued to the value, is data.
    expect(effectiveValue('"a #b" # note')).toBe("a #b");
    expect(effectiveValue("pa#ss")).toBe("pa#ss");
    // One pair only, and only a matching one.
    expect(effectiveValue(`"'x'"`)).toBe("'x'");
    expect(effectiveValue('"abc')).toBe('"abc');
  });

  test("a value that is only a comment, padding or empty quotes is blank", () => {
    for (const raw of ["", "   ", '""', "''", "# set me", " # set me", '"" # set me']) {
      expect(isBlankValue(raw)).toBe(true);
    }
    for (const raw of ["0", '"0"', "x # y"]) {
      expect(isBlankValue(raw)).toBe(false);
    }
  });

  test("readEnvValues: export prefix, indentation, CRLF, last duplicate wins", () => {
    const values = readEnvValues(
      [
        "# a comment",
        "",
        "A=1",
        "export B='two'",
        "   C=three # why",
        "D=",
        "A=2\r",
        "not a line",
        "=nokey",
      ].join("\n"),
    );
    expect(Object.fromEntries(values)).toEqual({ A: "2", B: "two", C: "three", D: "" });
  });
});
