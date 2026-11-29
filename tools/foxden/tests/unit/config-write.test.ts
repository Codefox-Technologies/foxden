/**
 * `config`'s write path over one Fennec `.env`: blank is not a value, what
 * `unset` refuses and what it comments out — and, the other half of the same
 * file, that `config` READS what the container reads (effective values, the
 * last of a duplicated key, `$` as Compose un-escapes it), says how a change
 * is applied, and writes nothing on --dry-run or an unchanged value.
 */
import "../support/pin-terminal.ts";
import { describe, expect, test } from "bun:test";
import {
  applyOf,
  blankVerdict,
  contractRows,
  keyFacts,
  planImport,
  planRemovals,
  refusal,
  run,
  unsetRefusal,
  valueRefusal,
  type ConfigDeps,
} from "../../src/commands/config.ts";
import { parseEnv, serializeEnv } from "../../src/env/parse.ts";
import { applySeedOps, applyUnsetOps } from "../../src/env/seed.ts";
import { loadManifest } from "../../src/manifest/load.ts";
import { logged } from "../support/surface-io.ts";
import { withAgent } from "../../src/agent.ts";
import { FakeFs } from "../support/fake-runner.ts";
import { scriptedAsk } from "../../src/term/ask.ts";
import { type EditorPort } from "../../src/adapters/editor.ts";

const ENV_PATH = "/opt/codefox-crm/.env";
const manifest = loadManifest("fennec");
/** The product with a row it cannot start without: Corsac's ORG_NAME. Fennec has none since its Google client became
 * optional, so every "a required key refuses" case below is Corsac's. */
const CORSAC_ENV = "/opt/corsac/.env";
const corsac = loadManifest("corsac");

function fsWith(text: string): FakeFs {
  const fs = new FakeFs();
  fs.seed(ENV_PATH, text, 0o600);
  return fs;
}

/** The three keys this file leans on, and why each was chosen:
 *  TAG              optional + shaped   → the shape gate and the unset path
 *  CODEFOX_APEX     optional + shaped   → blank-is-unset
 *  GOOGLE_CLIENT_ID prompted, optional  → blank is unset, as for any key that is the operator's to turn off
 *  ORG_NAME (Corsac) prompted, required → blank and unset both refused
 *  APP_SECRET       generated           → refused before any of the above */
const SEED = ["TAG=" + "a".repeat(40), "CODEFOX_APEX=codefox.ai", "GOOGLE_CLIENT_ID=abc.apps.googleusercontent.com", ""].join("\n");

const local = { fs: undefined as unknown as FakeFs, interactive: false, env: { FOXDEN_LOCAL: "1" }, platform: "linux" };
const deps = (fs: FakeFs, extra: Record<string, unknown> = {}) => ({ ...local, fs, ...extra });

/** A whole `config` run with both streams collected: stdout as written, stderr SGR-stripped. */
async function cap(argv: string[], d: object) {
  const r = await logged(() => run(argv, d as ConfigDeps));
  return { code: r.value, out: r.raw, err: r.err };
}
const runCaptured = (argv: string[], fs: FakeFs, extra: Record<string, unknown> = {}) => cap(argv, deps(fs, extra));

describe("blank is not a value — the rule init has always had, and config did not", () => {
  test("blankVerdict: optional and unmanaged keys unset; a required prompted row refuses", () => {
    expect(blankVerdict(manifest, "TAG")).toBe("unset");
    expect(blankVerdict(manifest, "CODEFOX_APEX")).toBe("unset");
    expect(blankVerdict(manifest, "RESEND_API_KEY")).toBe("unset"); // unmanaged
    expect(blankVerdict(manifest, "GOOGLE_CLIENT_ID")).toBe("unset"); // optional: Fennec starts without Google
    expect(blankVerdict(corsac, "ORG_NAME")).toBe("refuse");
  });

  test("`set KEY \"\"` writes `# KEY=`, not `KEY=`", async () => {
    // `KEY=` is a SET empty string to Compose. Arctic's
    // `acme_ca {$ARCTIC_ACME_CA:https://…}` took "" as the ACME directory URL
    // and Caddy refused to start; `init` has commented such a key out since,
    // and this is the same rule for the other writer of the same file.
    const fs = fsWith(SEED);
    const c = await cap(["set", "CODEFOX_APEX", ""], deps(fs));
    expect(c.code).toBe(0);
    const text = await fs.readFile(ENV_PATH);
    expect(text).toContain("# CODEFOX_APEX=");
    expect(text).not.toMatch(/^CODEFOX_APEX=/m);
    expect(fs.modeOf(ENV_PATH)).toBe(0o600);
    expect(c.out).toContain("A blank value is not the same as unset");
  });

  test("a required key refuses to go blank rather than writing a box that will not start", async () => {
    const fs = new FakeFs();
    fs.seed(CORSAC_ENV, "ORG_NAME=Acme Ltd\n", 0o600);
    const c = await cap(["set", "ORG_NAME", "", "--product", "corsac"], deps(fs));
    expect(c.code).toBe(1);
    expect(await fs.readFile(CORSAC_ENV)).toContain("ORG_NAME=Acme Ltd");
  });

  test("a trailing comment is not a value: `KEY=  # note` is as blank as `KEY=`", async () => {
    const fs = fsWith("TAG=   # set me\n");
    const c = await cap(["list", "--json"], deps(fs));
    expect(c.code).toBe(0);
    const doc = JSON.parse(c.out) as { keys: Array<Record<string, unknown>> };
    expect(doc.keys.find((k) => k.key === "TAG")).toMatchObject({ state: "blank", set: false });
  });
});

describe("foxden config unset — the verb that says it out loud", () => {
  test("comments the line out and drops the old value with it", async () => {
    const fs = fsWith(SEED);
    const c = await cap(["unset", "TAG"], deps(fs));
    expect(c.code).toBe(0);
    const text = await fs.readFile(ENV_PATH);
    // Not `# TAG=<the old sha>`: a secret parked behind a `#` is still a secret
    // in the file, and no reader ever wants it back.
    expect(text).toContain("# TAG=\n");
    expect(text).not.toContain("a".repeat(40));
    // Order and every other line are untouched.
    expect(text).toContain("CODEFOX_APEX=codefox.ai");
  });

  test("unset is a state, so asking twice is a no-op — and says so", async () => {
    const fs = fsWith("# TAG=\n");
    const c = await cap(["unset", "TAG", "--json"], deps(fs));
    expect(c.code).toBe(0);
    expect(JSON.parse(c.out)).toMatchObject({ ok: true, changed: false, was: "commented" });
    expect(fs.atomicWrites).toEqual([]);
  });

  test("a key that is absent entirely is already unset", async () => {
    const fs = fsWith("TAG=latest\n");
    const c = await cap(["unset", "CODEFOX_APEX", "--json"], deps(fs));
    expect(c.code).toBe(0);
    expect(JSON.parse(c.out)).toMatchObject({ changed: false, was: "absent" });
  });

  test("unsetRefusal: everything `set` refuses, plus the required rows", () => {
    // The kinds set already turns away.
    expect(unsetRefusal(manifest, "APP_SECRET")).toMatch(/generated by foxden init/);
    expect(unsetRefusal(manifest, "APP_ORIGIN")).toMatch(/derived/);
    expect(unsetRefusal(manifest, "GOOGLE_PROVIDER")).toMatch(/pinned/);
    // A key outside the contract is read by nothing, so removing its line breaks nothing (a key that left the
    // contract — Arctic's ARCTIC_*_ENABLED flags — is exactly this on a box that predates the change).
    expect(unsetRefusal(manifest, "NOT_A_THING")).toBeNull();
    // And the one only `unset` refuses: a key the product cannot start without.
    expect(unsetRefusal(corsac, "ORG_NAME")).toMatch(/required: Corsac does not start without it/);
    // Fennec's Google client is the operator's to turn off: Fennec starts without it, with Google off.
    expect(unsetRefusal(manifest, "GOOGLE_CLIENT_ID")).toBeNull();
    // Yours to turn off.
    expect(unsetRefusal(manifest, "TAG")).toBeNull();
    expect(unsetRefusal(manifest, "RESEND_API_KEY")).toBeNull();
  });

  test("a refused unset writes nothing and exits 1", async () => {
    const fs = fsWith(SEED);
    const c = await cap(["unset", "APP_SECRET"], deps(fs));
    expect(c.code).toBe(1);
    expect(fs.atomicWrites).toEqual([]);
  });

  test("applyUnsetOps leaves every other line byte-identical", () => {
    const lines = parseEnv("# a comment\nTAG=x\n\nCODEFOX_APEX=y\n");
    const out = applyUnsetOps(lines, ["TAG"]).map((l) => l.raw).join("\n");
    expect(out).toBe("# a comment\n# TAG=\n\nCODEFOX_APEX=y\n");
  });
});

describe("a shape is checked at the write", () => {
  test("valueRefusal fires for a shaped row and stays quiet for everything else", () => {
    expect(valueRefusal(manifest, "TAG", "not a sha")).toMatch(/TAG wants/);
    expect(valueRefusal(manifest, "TAG", "latest")).toBeNull();
    expect(valueRefusal(manifest, "CODEFOX_APEX", "https://codefox.ai")).toMatch(/carries a scheme/);
    // Unshaped rows, and the kinds an operator never types into.
    expect(valueRefusal(manifest, "COMPOSE_FILE", "a.yml:b.yml")).toBeNull();
    expect(valueRefusal(manifest, "RESEND_API_KEY", "anything at all")).toBeNull();
    expect(valueRefusal(manifest, "APP_ORIGIN", "nonsense")).toBeNull();
  });

  test("`set TAG <junk>` is refused, and the tag that was working is still there", async () => {
    const fs = fsWith(SEED);
    const c = await cap(["set", "TAG", "not a sha at all"], deps(fs));
    expect(c.code).toBe(1);
    expect(c.err).toContain("40-character commit sha");
    expect(await fs.readFile(ENV_PATH)).toContain("TAG=" + "a".repeat(40));
    expect(fs.atomicWrites).toEqual([]);
  });
});

describe("planImport — the whole-file judgement gets the same three rules", () => {
  const current = parseEnv(SEED).filter((l): l is Extract<typeof l, { kind: "kv" }> => l.kind === "kv");
  const v = (key: string, value: string) => ({ key, value, line: 1 });

  test("importing a shipped example no longer blanks the keys it does not know", () => {
    // The example ships every operator key blank. A blank for a required one used to be a
    // plain `replace`: a product that stopped starting, from a file the
    // operator thought was a no-op.
    const held = parseEnv("ORG_NAME=Acme Ltd\n").filter((l): l is Extract<typeof l, { kind: "kv" }> => l.kind === "kv");
    const refused = planImport(corsac, held, [v("ORG_NAME", "")]);
    expect(refused[0]).toMatchObject({ action: "refused" });
    expect(refused[0]!.reason).toMatch(/required/);
    const rows = planImport(manifest, current, [v("GOOGLE_CLIENT_ID", ""), v("CODEFOX_APEX", ""), v("TAG", "")]);
    expect(rows[0]).toMatchObject({ key: "GOOGLE_CLIENT_ID", action: "unset" });
    expect(rows[1]).toMatchObject({ key: "CODEFOX_APEX", action: "unset" });
    expect(rows[2]).toMatchObject({ key: "TAG", action: "unset" });
  });

  test("a blank for a key that is already unset is `unchanged`, not a write", () => {
    expect(planImport(manifest, current, [v("RESEND_API_KEY", "")])[0]).toMatchObject({ action: "unchanged" });
  });

  test("a bad shape refuses the file", () => {
    const rows = planImport(manifest, current, [v("TAG", "nope")]);
    expect(rows[0]).toMatchObject({ action: "refused" });
    expect(rows[0]!.reason).toMatch(/TAG wants/);
  });

  test("planRemovals: a deleted line means unset, and refuses for a key the box needs", () => {
    // `import` never removes — a file naming three keys says nothing about the
    // other fifty-two — so this is `edit`'s alone.
    const rows = planRemovals(manifest, current, [v("TAG", "latest")]);
    expect(rows.map((r) => [r.key, r.action])).toEqual([
      ["CODEFOX_APEX", "unset"],
      ["GOOGLE_CLIENT_ID", "unset"],
    ]);
    const held = parseEnv("ORG_NAME=Acme Ltd\nTAG=latest\n").filter((l): l is Extract<typeof l, { kind: "kv" }> => l.kind === "kv");
    const needed = planRemovals(corsac, held, [v("TAG", "latest")]);
    expect(needed.map((r) => [r.key, r.action])).toEqual([["ORG_NAME", "refused"]]);
    expect(needed[0]!.reason).toMatch(/its line was deleted/);
  });
});

describe("foxden config edit — $EDITOR over a local copy, judged on save", () => {
  /** An editor that rewrites the scratch file, standing in for a human. */
  function fakeEditor(rewrite: (text: string) => string, fs: FakeFs, code = 0): EditorPort & { path: string | null } {
    return {
      path: null,
      argvFor: (p) => ["fake-editor", p],
      async edit(p) {
        this.path = p;
        if (code === 0) await fs.writeFile(p, rewrite(await fs.readFile(p)), 0o600);
        return code;
      },
    };
  }

  const editDeps = (fs: FakeFs, editor: EditorPort) => ({
    ...local,
    fs,
    localFs: fs,
    editor,
    interactive: true,
    env: { FOXDEN_LOCAL: "1", HOME: "/home/op", EDITOR: "fake-editor" },
    ask: scriptedAsk([]),
  });

  test("a change in the editor lands in the box's .env, at 0600, atomically", async () => {
    const fs = fsWith(SEED);
    const editor = fakeEditor((t) => t.replace("TAG=" + "a".repeat(40), "TAG=latest"), fs);
    const c = await cap(["edit", "--no-anim"], editDeps(fs, editor));
    expect(c.code).toBe(0);
    expect(await fs.readFile(ENV_PATH)).toContain("TAG=latest");
    expect(fs.atomicWrites).toEqual([ENV_PATH]);
    // The scratch copy carried the box's secrets: it is under foxden's own
    // 0700 config home, and it is gone.
    expect(editor.path).toBe("/home/op/.config/foxden/edit/fennec.env");
    expect(fs.unlinked).toContain(editor.path!);
  });

  test("deleting a line unsets that key — the only honest reading of a whole-file edit", async () => {
    const fs = fsWith(SEED);
    const editor = fakeEditor((t) => t.replace("CODEFOX_APEX=codefox.ai\n", ""), fs);
    const c = await cap(["edit", "--no-anim"], editDeps(fs, editor));
    expect(c.code).toBe(0);
    expect(await fs.readFile(ENV_PATH)).toContain("# CODEFOX_APEX=");
  });

  test("a refused row writes nothing, and the operator is offered the editor back", async () => {
    const fs = fsWith(SEED);
    const editor = fakeEditor((t) => t.replace("TAG=" + "a".repeat(40), "TAG=junk"), fs);
    const ask = scriptedAsk([false]); // "reopen?" → no
    const c = await cap(["edit", "--no-anim"], { ...editDeps(fs, editor), ask });
    expect(c.code).toBe(1);
    expect(fs.atomicWrites).toEqual([]);
    expect(ask.asked.map((a) => a.kind)).toEqual(["confirm"]);
    // And nothing of the box is left lying around on the operator's disk.
    expect(fs.unlinked).toContain("/home/op/.config/foxden/edit/fennec.env");
  });

  test("an editor that exits non-zero writes nothing", async () => {
    const fs = fsWith(SEED);
    const editor = fakeEditor((t) => t, fs, 130);
    const c = await cap(["edit", "--no-anim"], editDeps(fs, editor));
    expect(c.code).toBe(2);
    expect(fs.atomicWrites).toEqual([]);
  });

  test("a no-op edit of blank-with-comment, quoted and padded lines writes nothing", async () => {
    const fs = fsWith(
      ["OPENROUTER_API_KEY=                         # optional; blank = no OpenRouter", 'LEGACY="q"', "EXPECTED_BOT_INSTANCES= 2", "CODEFOX_APEX=codefox.ai", ""].join("\n"),
    );
    const editor: EditorPort = { argvFor: (p) => ["fake-editor", p], edit: async () => 0 };
    const c = await cap(["edit", "--no-anim"], editDeps(fs, editor));
    expect(c.code).toBe(0);
    expect(fs.atomicWrites).toEqual([]);
  });

  test("an editor that throws still removes the scratch copy of the box's secrets", async () => {
    const fs = fsWith("CODEFOX_APEX=codefox.ai\n");
    const editor: EditorPort = {
      argvFor: (p) => ["no-such-editor", p],
      edit: async () => {
        throw new Error("spawn no-such-editor ENOENT");
      },
    };
    await logged(async () => void (await expect(run(["edit", "--no-anim"], editDeps(fs, editor))).rejects.toThrow(/ENOENT/)));
    expect(await fs.exists("/home/op/.config/foxden/edit/fennec.env")).toBe(false);
  });

});

describe("--json is the contract, so an agent plans instead of guessing", () => {
  async function listJson(fs: FakeFs): Promise<Array<Record<string, unknown>>> {
    const c = await cap(["list", "--json"], deps(fs));
    expect(c.code).toBe(0);
    return (JSON.parse(c.out) as { keys: Array<Record<string, unknown>> }).keys;
  }

  test("every key carries what it is for, whether it is yours, and what a value looks like", async () => {
    const keys = await listJson(fsWith(SEED));
    const by = (k: string) => keys.find((r) => r.key === k)!;

    // A shaped key arrives WITH its shape. Without this, the only way to learn
    // that TAG wants 40 hex characters is to overwrite a working pin with a
    // short ref and read the refusal.
    expect(by("TAG")).toMatchObject({
      settable: true,
      refusal: null,
      required: false,
      shape: "sha40-or-latest",
      shapeHint: "a 40-character commit sha, or `latest`",
    });
    // A key that is not the operator's arrives refused, with the sentence —
    // rather than as a write that gets turned away.
    expect(by("APP_SECRET")).toMatchObject({ settable: false, required: true });
    expect(by("APP_SECRET").refusal).toMatch(/generated by foxden init/);
    expect(by("GOOGLE_PROVIDER")).toMatchObject({ settable: false }); // fixed
    expect(by("APP_ORIGIN")).toMatchObject({ settable: false }); // derived
    // `about` where the contract has words, and nowhere it does not.
    expect(by("GOOGLE_CLIENT_ID")).toMatchObject({
      settable: true,
      required: false,
      about: "Google OAuth client id (Google sign-in and the Workspace integration)",
    });
    expect(by("APP_SECRET").about).toBeUndefined();
    expect(by("RESEND_API_KEY")).toMatchObject({ settable: true, required: false });
    expect(by("RESEND_API_KEY").shape).toBeUndefined();
  });

  test("a derived row that interpolates a secret is a secret — the manifest is a floor, not a ceiling", async () => {
    // `DATABASE_URL` is `postgres://crm:${POSTGRES_PASSWORD}@db:5432/…`. A
    // `derived` row has nowhere to carry `secret: true`, so it read as public
    // and `config list` printed the box's Postgres password with no --reveal,
    // on Fennec, Admin and Pampas. Verified on production 2026-09-10.
    const fs = fsWith("DATABASE_URL=postgres://crm:hunter2@db:5432/codefox_crm\n");
    const keys = await listJson(fs);
    const row = keys.find((r) => r.key === "DATABASE_URL")!;
    expect(row).toMatchObject({ kind: "derived", secret: true, state: "set" });
    expect("value" in row).toBe(false);

    const c = await cap(["list"], deps(fs));
    expect(c.code).toBe(0);
    expect(c.out).not.toContain("hunter2");
  });

  test("a secret's value is still withheld, facts or no facts", async () => {
    const keys = await listJson(fsWith("GOOGLE_CLIENT_SECRET=hunter2\n"));
    const row = keys.find((r) => r.key === "GOOGLE_CLIENT_SECRET")!;
    expect(row).toMatchObject({ secret: true, state: "set", settable: true });
    expect("value" in row).toBe(false);
  });

  test("every write says whether the box is now out of step with what is running", async () => {
    // `apply` names the step: TAG moves through `update` (snapshot, rollback),
    // not a restart, so `restartRequired` is false for it.
    for (const [argv, expected, apply] of [
      [["set", "TAG", "latest"], false, "update"],
      [["unset", "TAG"], false, "update"],
      [["set", "CODEFOX_APEX", "codefox.dev"], true, "restart"],
      [["set", "UPDATER_MIN_FREE_GB", "6"], false, "updater"],
      [["unset", "COMPOSE_FILE"], false, "none"], // already unset: nothing changed
    ] as const) {
      const fs = fsWith(SEED);
      const c = await cap([...argv, "--json"], deps(fs));
      expect(c.code).toBe(0);
      expect(JSON.parse(c.out)).toMatchObject({
        ok: true,
        product: "fennec",
        installDir: "/opt/codefox-crm",
        restartRequired: expected,
        apply,
      });
    }
  });

  test("`get` on a key with no line answers with the state, not only a sentence", async () => {
    const fs = fsWith("# TAG=\n");
    const c = await cap(["get", "TAG", "--json"], deps(fs));
    expect(c.code).toBe(1);
    expect(JSON.parse(c.out)).toMatchObject({ ok: false, key: "TAG", state: "commented", settable: true });
  });
});

describe("unset of a line nothing reads", () => {
  const ADMIN_ENV = "/opt/codefox-auth/.env";
  const admin = (text: string) => {
    const fs = new FakeFs();
    fs.seed(ADMIN_ENV, text, 0o600);
    return fs;
  };
  const adminDeps = (fs: FakeFs) => deps(fs, { env: { FOXDEN_LOCAL: "1", FOXDEN_PRODUCT: "management" } });

  test("a renamed key whose new name is unset is refused — the old line is still the only copy of the value", async () => {
    const fs = admin("AUTH_GOOGLE_CLIENT_ID=cid.apps.googleusercontent.com\n");
    const c = await cap(["unset", "AUTH_GOOGLE_CLIENT_ID"], adminDeps(fs));
    expect(c.code).toBe(1);
    expect(c.err).toMatch(/renamed to GOOGLE_CLIENT_ID, which this .env does not set/);
    expect(c.err).toMatch(/config get AUTH_GOOGLE_CLIENT_ID --reveal \| foxden config set GOOGLE_CLIENT_ID --stdin/);
    expect(await fs.readFile(ADMIN_ENV)).toContain("AUTH_GOOGLE_CLIENT_ID=cid");
  });

  test("once the new name holds it, the old line goes, and no restart is asked for", async () => {
    const fs = admin("AUTH_GOOGLE_CLIENT_ID=cid\nGOOGLE_CLIENT_ID=cid\nARCTIC_ORIGIN=https://meet.example\n");
    const c = await logged(async () => {
      expect(await run(["unset", "AUTH_GOOGLE_CLIENT_ID"], adminDeps(fs))).toBe(0);
      expect(await run(["unset", "ARCTIC_ORIGIN"], adminDeps(fs))).toBe(0);
    });
    const text = await fs.readFile(ADMIN_ENV);
    expect(text).toContain("# AUTH_GOOGLE_CLIENT_ID=");
    expect(text).toContain("# ARCTIC_ORIGIN=");
    expect(c.out).toMatch(/nothing in Admin reads it; no restart needed/);
    expect(c.out).not.toMatch(/own default applies/);
  });

});

describe("the .env line model", () => {
  test("`export KEY=` and an indented line are the key's line, and a rewrite drops the prefix", () => {
    const lines = parseEnv("export RESEND_API_KEY=a\n  CODEFOX_APEX=x.io\n");
    expect(lines[0]).toMatchObject({ kind: "kv", key: "RESEND_API_KEY", value: "a" });
    expect(lines[1]).toMatchObject({ kind: "kv", key: "CODEFOX_APEX", value: "x.io" });
    expect(serializeEnv(lines)).toBe("export RESEND_API_KEY=a\n  CODEFOX_APEX=x.io\n");
    expect(serializeEnv(applySeedOps(lines, [{ key: "RESEND_API_KEY", value: "b" }]))).toBe("RESEND_API_KEY=b\n  CODEFOX_APEX=x.io\n");
  });

  test("a duplicated key: the LAST line is replaced and the earlier one is commented, value dropped", () => {
    const after = serializeEnv(applySeedOps(parseEnv("A_KEY=2\nB=1\nA_KEY=3\n"), [{ key: "A_KEY", value: "4" }]));
    expect(after).toBe("# A_KEY=\nB=1\nA_KEY=4\n");
  });

  test("`ifBlank` fills a line that is only a comment — it is unset to the container", () => {
    const after = serializeEnv(applySeedOps(parseEnv("CRON_SECRET=   # generated\n"), [{ key: "CRON_SECRET", value: "abc", ifBlank: true }]));
    expect(after).toBe("CRON_SECRET=abc\n");
  });

  test("contractRows reports the last value and flags the duplicate", () => {
    const rows = contractRows(manifest, parseEnv("RESEND_API_KEY=old\nRESEND_API_KEY=new\n"));
    expect(rows[0]).toMatchObject({ key: "RESEND_API_KEY", value: "new", duplicate: true });
  });
});

describe("get and list read what the container reads", () => {
  const TEXT = 'CODEFOX_APEX=codefox.ai     # the suite\nRESEND_FROM_EMAIL="ops@x.io"\nSUPPORT_PASS=pa$$word\n';

  test("get prints the effective value; --raw prints the bytes", async () => {
    const fs = fsWith(TEXT);
    expect((await runCaptured(["get", "CODEFOX_APEX"], fs)).out).toBe("codefox.ai\n");
    expect((await runCaptured(["get", "CODEFOX_APEX", "--raw"], fs)).out).toBe("codefox.ai     # the suite\n");
    expect((await runCaptured(["get", "RESEND_FROM_EMAIL"], fs)).out).toBe("ops@x.io\n");
    // `$$` is how the file spells a literal `$`: get hands back the value.
    expect((await runCaptured(["get", "SUPPORT_PASS", "--reveal"], fs)).out).toBe("pa$word\n");
  });

  test("get on a duplicated key answers with the last line, as Compose does", async () => {
    const fs = fsWith("RESEND_API_KEY=first\nRESEND_API_KEY=last\n");
    const r = await runCaptured(["get", "RESEND_API_KEY", "--reveal", "--json"], fs);
    expect(JSON.parse(r.out)).toMatchObject({ value: "last", duplicate: true });
  });

  test("list --json carries the effective value and `duplicate`", async () => {
    const fs = fsWith(TEXT + "CODEFOX_APEX=codefox.dev\n");
    const doc = JSON.parse((await runCaptured(["list", "--json"], fs)).out) as { keys: Array<Record<string, unknown>> };
    expect(doc.keys.find((k) => k.key === "CODEFOX_APEX")).toMatchObject({ value: "codefox.dev", duplicate: true });
    expect(doc.keys.find((k) => k.key === "RESEND_FROM_EMAIL")).toMatchObject({ value: "ops@x.io" });
  });
});

describe("set writes what reads back, and only when something changes", () => {
  test("a `$` is written doubled, so the container reads the value typed", async () => {
    const fs = fsWith("");
    const r = await runCaptured(["set", "RESEND_API_KEY", "--stdin"], fs, { readStdin: async () => "re_pa$word\n" });
    expect(r.code).toBe(0);
    expect(await fs.readFile(ENV_PATH)).toContain("RESEND_API_KEY=re_pa$$word");
  });

  test("a value Compose would read differently is refused, not written as something else", async () => {
    const fs = fsWith("");
    const r = await runCaptured(["set", "RESEND_API_KEY", "--stdin"], fs, { readStdin: async () => "re_abc #x" });
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/would not read back as typed/);
    expect(fs.atomicWrites).toEqual([]);
  });

  test("an unchanged value writes nothing and asks for no restart", async () => {
    const fs = fsWith("CODEFOX_APEX=codefox.ai   # the suite\n");
    const r = await runCaptured(["set", "CODEFOX_APEX", "codefox.ai", "--json"], fs);
    expect(JSON.parse(r.out)).toMatchObject({ ok: true, changed: false, was: "unchanged", restartRequired: false });
    expect(fs.atomicWrites).toEqual([]);
    const prose = await runCaptured(["set", "CODEFOX_APEX", "codefox.ai"], fs);
    expect(prose.out).toMatch(/unchanged, nothing written/);
    expect(prose.out).not.toMatch(/foxden restart/);
  });

  test("a positional value with --stdin is refused rather than one silently dropped", async () => {
    const fs = fsWith("");
    const r = await runCaptured(["set", "CODEFOX_APEX", "codefox.ai", "--stdin"], fs, { readStdin: async () => "other.io" });
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/a value and --stdin/);
    expect(fs.atomicWrites).toEqual([]);
  });

  test("a switch every command takes is never the value: the argv the control service runs writes what stdin held", async () => {
    // `foxden --agent --yes config set KEY --stdin --product fennec`, as `control/jobs.ts` builds it and `main`
    // expands it. `--non-interactive` after two words used to be read as the value, so every save from Admin's
    // console was refused with "a value and --stdin".
    const argv = withAgent(["--agent", "--yes", "config", "set", "RESEND_API_KEY", "--stdin", "--product", "fennec"], {}).filter((a) => a !== "config");
    const fs = fsWith("");
    const r = await runCaptured(argv, fs, { readStdin: async () => "re_fromstdin\n" });
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out)).toMatchObject({ ok: true, key: "RESEND_API_KEY", changed: true });
    expect(await fs.readFile(ENV_PATH)).toContain("RESEND_API_KEY=re_fromstdin\n");
    // On argv too, wherever the switch sits: the value is the word, not the switch after it.
    const typed = await runCaptured(["set", "CODEFOX_APEX", "--quiet", "codefox.io", "--yes", "--non-interactive", "--product", "fennec"], fs);
    expect(typed.code).toBe(0);
    expect(await fs.readFile(ENV_PATH)).toContain("CODEFOX_APEX=codefox.io\n");
  });

  test("a value that starts with a dash is given after `--`, and a switch there is a word", async () => {
    const fs = fsWith("");
    const r = await runCaptured(["set", "SEED_OWNER_NAME", "--quiet", "--", "--quiet"], fs);
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    expect(await fs.readFile(ENV_PATH)).toContain("SEED_OWNER_NAME=--quiet\n");
  });

  test("set on a duplicated key replaces the line Compose reads", async () => {
    const fs = fsWith("CODEFOX_APEX=a.io\nCODEFOX_APEX=b.io\n");
    expect((await runCaptured(["set", "CODEFOX_APEX", "c.io"], fs)).code).toBe(0);
    expect(await fs.readFile(ENV_PATH)).toBe("# CODEFOX_APEX=\nCODEFOX_APEX=c.io\n");
  });
});

describe("--dry-run on set and unset", () => {
  test("set --dry-run says what would change and writes nothing", async () => {
    const fs = fsWith("CODEFOX_APEX=codefox.ai\n");
    const r = await runCaptured(["set", "CODEFOX_APEX", "codefox.dev", "--dry-run", "--json"], fs);
    expect(JSON.parse(r.out)).toMatchObject({
      ok: true,
      dryRun: true,
      product: "fennec",
      installDir: "/opt/codefox-crm",
      would: { key: "CODEFOX_APEX", was: "replaced", changed: true },
      apply: "restart",
    });
    expect(fs.atomicWrites).toEqual([]);
  });

  test("unset --dry-run says what would change and writes nothing", async () => {
    const fs = fsWith("CODEFOX_APEX=codefox.ai\n");
    const r = await runCaptured(["unset", "CODEFOX_APEX", "--dry-run", "--json"], fs);
    expect(JSON.parse(r.out)).toMatchObject({ ok: true, dryRun: true, would: { key: "CODEFOX_APEX", was: "set", changed: true } });
    expect(fs.atomicWrites).toEqual([]);
    const prose = await runCaptured(["unset", "CODEFOX_APEX", "--dry-run"], fs);
    expect(prose.err).toMatch(/--dry-run; nothing was written/);
    expect(await fs.readFile(ENV_PATH)).toBe("CODEFOX_APEX=codefox.ai\n");
  });
});

describe("how a change is applied", () => {
  test("applyOf: UPDATER_* → updater, TAG → update, unknown or retired → none, the rest → restart", () => {
    expect(applyOf(manifest, "UPDATER_AUTO_UPDATE")).toBe("updater");
    expect(applyOf(manifest, "UPDATER_MIN_FREE_GB")).toBe("updater");
    expect(applyOf(manifest, "TAG")).toBe("update");
    expect(applyOf(manifest, "NOT_A_THING")).toBe("none");
    expect(applyOf(manifest, "CODEFOX_APEX")).toBe("restart");
  });

  test("UPDATER_AUTO_UPDATE advises `update --auto`, not a restart of the whole stack", async () => {
    const fs = fsWith("");
    const r = await runCaptured(["set", "UPDATER_AUTO_UPDATE", "1"], fs);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/Only the updater reads it\. Apply it: foxden update --auto on/);
    expect(r.out).not.toMatch(/foxden restart/);
  });

  test("TAG advises `update --tag`, and warns when auto-update would move past the pin", async () => {
    const sha = "b".repeat(40);
    const quiet = await runCaptured(["set", "TAG", sha], fsWith(""));
    expect(quiet.out).toMatch(new RegExp(`foxden update --tag ${sha}`));
    expect(quiet.err).not.toMatch(/automatic updates are on/);

    const fs = fsWith("UPDATER_AUTO_UPDATE=1\n");
    const r = await runCaptured(["set", "TAG", sha, "--json"], fs);
    expect(JSON.parse(r.out)).toMatchObject({ apply: "update", restartRequired: false, warning: expect.stringMatching(/automatic updates are on/) });
  });

  test("import --json names each changed key's step, and restartRequired only when one needs a restart", async () => {
    const fs = fsWith("");
    fs.seed("/tmp/in.env", "UPDATER_MIN_FREE_GB=6\n", 0o600);
    const r = await runCaptured(["import", "/tmp/in.env", "--json"], fs, { localFs: fs });
    const doc = JSON.parse(r.out) as Record<string, unknown> & { keys: Array<Record<string, unknown>> };
    expect(doc).toMatchObject({ ok: true, product: "fennec", installDir: "/opt/codefox-crm", restartRequired: false });
    expect(doc.keys[0]).toMatchObject({ key: "UPDATER_MIN_FREE_GB", action: "add", apply: "updater" });
  });

  test("importing a copy of the box's own .env is the no-op it is documented to be", async () => {
    // `$$` is already this file's spelling of one `$`: doubling it again made
    // Compose hand the container `$$`, and a second run did it again.
    const fs = fsWith("RESEND_API_KEY=re_pa$$word\nCODEFOX_APEX=codefox.ai\n");
    fs.seed("/tmp/backup.env", await fs.readFile(ENV_PATH), 0o600);
    const r = await runCaptured(["import", "/tmp/backup.env", "--json"], fs, { localFs: fs });
    expect(JSON.parse(r.out)).toMatchObject({ written: 0, counts: { unchanged: 2, replace: 0 } });
    expect(fs.atomicWrites).toEqual([]);
  });

  test("import refuses a value Compose would read back as something else", async () => {
    const fs = fsWith("");
    fs.seed("/tmp/in.env", 'CODEFOX_APEX="  codefox.ai  "\n', 0o600);
    const r = await runCaptured(["import", "/tmp/in.env", "--json"], fs, { localFs: fs });
    const doc = JSON.parse(r.out) as { keys: Array<Record<string, unknown>>; counts: Record<string, number> };
    expect(doc.counts).toMatchObject({ refused: 1, add: 0 });
    expect(doc.keys[0]!.reason).toMatch(/would not read back as typed/);
  });

  test("import escapes `$`, and re-importing the same file is unchanged", async () => {
    const fs = fsWith("");
    fs.seed("/tmp/in.env", "RESEND_API_KEY=re_pa$word\n", 0o600);
    expect((await runCaptured(["import", "/tmp/in.env"], fs, { localFs: fs })).code).toBe(0);
    expect(await fs.readFile(ENV_PATH)).toContain("RESEND_API_KEY=re_pa$$word");
    const again = await runCaptured(["import", "/tmp/in.env", "--json"], fs, { localFs: fs });
    expect(JSON.parse(again.out)).toMatchObject({ written: 0, counts: { unchanged: 1 } });
  });
});

describe("keys outside the contract, and the registry override", () => {
  test("an unknown key is not `required`, and blanking it in an import is an unset", () => {
    expect(keyFacts(manifest, "LEGACY_THING").required).toBe(false);
    const current = parseEnv("LEGACY_THING=x\n").filter((l) => l.kind === "kv");
    expect(planImport(manifest, current as never, [{ key: "LEGACY_THING", value: "", line: 1 }])[0]).toMatchObject({ action: "unset" });
  });

  test("the pull pair is the updater's alone, whatever the manifest spells it", () => {
    // Rotating Arctic's pull token must not tell an operator to restart
    // Arctic, which drops any notetaker bot in a call.
    const recall = loadManifest("recall");
    expect(applyOf(recall, "RECALL_REGISTRY_TOKEN")).toBe("updater");
    expect(applyOf(recall, "RECALL_REGISTRY_USERNAME")).toBe("updater");
    // The registry HOST is in every service's `image:`.
    expect(applyOf(recall, "RECALL_REGISTRY")).toBe("restart");
    // Arctic's own Updates page reads the secret out of its process env.
    expect(applyOf(recall, "ARCTIC_UPDATER_SECRET")).toBe("restart");
    expect(applyOf(manifest, "CRM_REGISTRY_TOKEN")).toBe("updater");
  });

  test("the registry override is the operator's to set and to unset", () => {
    expect(refusal(manifest, "CRM_REGISTRY")).toBeNull();
    expect(keyFacts(manifest, "CRM_REGISTRY").required).toBe(false);
  });

  test("a suite origin the box already carries is settable — the apex would not move it", () => {
    // Fennec names its peers in its contract (FL-25); Corsac leaves ADMIN_ORIGIN to the apex.
    const corsac = loadManifest("corsac");
    expect(refusal(corsac, "ADMIN_ORIGIN")).toMatch(/CODEFOX_APEX/);
    expect(refusal(corsac, "ADMIN_ORIGIN", undefined, true)).toBeNull();
    expect(refusal(manifest, "RECALL_ORIGIN")).toBeNull();
  });
});

describe("initial administrator configuration", () => {
  test("permits retirement and typo correction without opening immutable or generated keys", () => {
    const admin = loadManifest("management");
    expect(unsetRefusal(admin, "BOOTSTRAP_ADMIN_EMAIL")).toBeNull();
    expect(keyFacts(admin, "BOOTSTRAP_ADMIN_EMAIL")).toMatchObject({ settable: true, required: false, shape: "email" });
    expect(valueRefusal(admin, "BOOTSTRAP_ADMIN_EMAIL", "corrected@example.com")).toBeNull();
    expect(valueRefusal(admin, "BOOTSTRAP_ADMIN_EMAIL", "not-an-email")).not.toBeNull();
    expect(unsetRefusal(admin, "HOME_ORG_ID")).not.toBeNull();
    expect(unsetRefusal(admin, "APP_SECRET")).not.toBeNull();
  });
});
