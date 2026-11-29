/**
 * Where a cloud credential comes from — the shell, a file a script names, the
 * file an earlier run saved, a prompt — and the rules on each: the provider's
 * own variable names throughout, a file others can read is refused, nothing
 * unknown is slipped in, and a value is never printed.
 */
import { describe, expect, test } from "bun:test";
import {
  credentialsPath,
  promptedSecrets,
  readFieldsFile,
  readSaved,
  resolveAccount,
  saveCredentials,
  withPrompted,
} from "../../src/cloud/credentials.ts";
import { aws } from "../../src/cloud/providers/aws.ts";
import { digitalocean } from "../../src/cloud/providers/digitalocean.ts";
import type { CloudProvider, FoundAccount } from "../../src/cloud/providers/types.ts";
import { FilePermissionError, type FsPort } from "../../src/ports/fs.ts";
import { FakeFs } from "../support/fake-runner.ts";

const CLOUD = "/home/op/.config/foxden/cloud";
const TOKEN = "dop_v1_0123456789abcdef0123456789abcdef";

/** Two secrets an ambient sign-in covers, one id that is optional, one that is required. */
const twoKeys: Pick<CloudProvider, "account" | "name" | "id"> = {
  id: "aws",
  name: "Amazon Web Services",
  account: {
    fields: [
      { env: "AWS_ACCESS_KEY_ID", label: "access key ID", secret: true, ambientCovers: true },
      { env: "AWS_SECRET_ACCESS_KEY", label: "secret access key", secret: true, ambientCovers: true },
      { env: "PROJECT_ID", label: "project", secret: false, tfVar: "project_id", shape: /^[a-z][a-z0-9-]{4,}$/, shapeHint: "a project id is lowercase letters, digits and hyphens" },
      { env: "NICKNAME", label: "nickname", secret: false, optional: true },
    ],
    ambient: [{ label: "the aws CLI's sign-in (~/.aws)", files: [".aws/credentials", ".aws/config"], env: ["AWS_PROFILE"] }],
    steps: [],
    permissions: "",
  },
};

/** The aws CLI's sign-in, as `detect` would find it: the plugin reads it by itself. */
const SIGNED_IN: FoundAccount = { name: "default", label: "the aws CLI's sign-in (~/.aws)", active: true, ambient: true, values: {} };

describe("resolveAccount", () => {
  test("the shell first, then --credentials-file, then the saved file", () => {
    const got = resolveAccount(digitalocean, {
      env: { DIGITALOCEAN_TOKEN: "dop_v1_fromtheshell0000000000" },
      file: { DIGITALOCEAN_TOKEN: "dop_v1_fromthefile00000000000" },
      saved: { DIGITALOCEAN_TOKEN: TOKEN },
      found: null,
    });
    expect(got.values.DIGITALOCEAN_TOKEN).toBe("dop_v1_fromtheshell0000000000");
    expect(got.sources.DIGITALOCEAN_TOKEN).toBe("environment");
    expect(resolveAccount(digitalocean, { env: {}, file: { DIGITALOCEAN_TOKEN: TOKEN }, saved: {}, found: null }).sources.DIGITALOCEAN_TOKEN).toBe("credentials file");
    expect(resolveAccount(digitalocean, { env: { DIGITALOCEAN_TOKEN: "" }, saved: { DIGITALOCEAN_TOKEN: TOKEN }, found: null }).sources.DIGITALOCEAN_TOKEN).toBe("saved");
  });

  test("nothing anywhere is missing, by field — never a value", () => {
    const got = resolveAccount(digitalocean, { env: {}, found: null });
    expect(got.missing.map((f) => f.env)).toEqual(["DIGITALOCEAN_TOKEN"]);
    expect(got.invalid).toEqual([]);
  });

  test("an account the plugin signs in from by itself covers the fields it covers, and only those", () => {
    const got = resolveAccount(twoKeys, { env: {}, found: SIGNED_IN });
    expect(got.missing.map((f) => f.env)).toEqual(["PROJECT_ID"]);
    // One whose values foxden hands over covers nothing it does not carry.
    expect(resolveAccount(twoKeys, { env: {}, found: { ...SIGNED_IN, ambient: false } }).missing.map((f) => f.env)).toEqual(["AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "PROJECT_ID"]);
    expect(resolveAccount(twoKeys, { env: {}, found: null }).missing.map((f) => f.env)).toEqual(["AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "PROJECT_ID"]);
  });

  test("a value of the wrong shape is named by key and what it should look like", () => {
    const got = resolveAccount(digitalocean, { env: { DIGITALOCEAN_TOKEN: "hunter2" }, found: null });
    expect(got.invalid).toEqual(["DIGITALOCEAN_TOKEN: a DigitalOcean token starts with dop_v1_"]);
    expect(got.invalid.join(" ")).not.toContain("hunter2");
    const ids = resolveAccount(twoKeys, { env: { PROJECT_ID: "No Spaces" }, found: SIGNED_IN });
    expect(ids.invalid).toEqual(["PROJECT_ID: a project id is lowercase letters, digits and hyphens"]);
  });

  test("a temporary AWS key works only from the shell, where its session token is", () => {
    const asia = `ASIA${"EXAMPLE0".repeat(2)}`;
    const secret = "x".repeat(40);
    const shell = resolveAccount(aws, { env: { AWS_ACCESS_KEY_ID: asia, AWS_SECRET_ACCESS_KEY: secret, AWS_SESSION_TOKEN: "t" }, found: null });
    expect(shell.invalid).toEqual([]);
    for (const where of [{ file: { AWS_ACCESS_KEY_ID: asia, AWS_SECRET_ACCESS_KEY: secret } }, { saved: { AWS_ACCESS_KEY_ID: asia, AWS_SECRET_ACCESS_KEY: secret } }]) {
      const got = resolveAccount(aws, { env: {}, found: null, ...where });
      expect(got.invalid).toEqual([expect.stringMatching(/^AWS_ACCESS_KEY_ID: an ASIA key is temporary .* AWS_SESSION_TOKEN in this shell/)]);
      expect(got.invalid.join(" ")).not.toContain(asia);
    }
    const typed = withPrompted(aws, resolveAccount(aws, { env: { AWS_SECRET_ACCESS_KEY: secret }, found: null }), "AWS_ACCESS_KEY_ID", asia);
    expect(typed.invalid).toHaveLength(1);
    // A long-lived key is fine from anywhere.
    expect(resolveAccount(aws, { env: {}, file: { AWS_ACCESS_KEY_ID: `AKIA${"EXAMPLE0".repeat(2)}`, AWS_SECRET_ACCESS_KEY: secret }, found: null }).invalid).toEqual([]);
  });

  test("a typed value joins, is judged, and counts as worth offering to save", () => {
    const before = resolveAccount(digitalocean, { env: {}, found: null });
    expect(promptedSecrets(digitalocean, before)).toBe(false);
    const after = withPrompted(digitalocean, before, "DIGITALOCEAN_TOKEN", TOKEN);
    expect(after.missing).toEqual([]);
    expect(after.sources.DIGITALOCEAN_TOKEN).toBe("prompt");
    expect(promptedSecrets(digitalocean, after)).toBe(true);
  });
});

describe("files", () => {
  test("a credentials file: the provider's names only, everything else named as a problem", () => {
    const got = readFieldsFile(digitalocean, ["# mine", `export DIGITALOCEAN_TOKEN="${TOKEN}"`, "HCLOUD_TOKEN=x", "not a line", ""].join("\n"), "creds.env");
    expect(got.values).toEqual({ DIGITALOCEAN_TOKEN: TOKEN });
    expect(got.problems).toEqual([
      "creds.env line 4: not KEY=value",
      "creds.env line 3: HCLOUD_TOKEN is not one of DigitalOcean's (DIGITALOCEAN_TOKEN)",
    ]);
  });

  test("saving writes 0600 in 0700, only known fields, and reads back", async () => {
    const fs = new FakeFs();
    const path = await saveCredentials(digitalocean, fs, CLOUD, { DIGITALOCEAN_TOKEN: TOKEN, STRAY: "x" });
    expect(path).toBe(credentialsPath(CLOUD, "digitalocean"));
    expect(path).toBe(`${CLOUD}/credentials/digitalocean.env`);
    expect(fs.modeOf(path)).toBe(0o600);
    const text = await fs.readFile(path);
    expect(text).toContain(`DIGITALOCEAN_TOKEN=${TOKEN}`);
    expect(text).not.toContain("STRAY");
    expect(await readSaved(digitalocean, fs, CLOUD)).toEqual({ DIGITALOCEAN_TOKEN: TOKEN });
  });

  test("a value with a line break is refused rather than written as two lines", async () => {
    await expect(saveCredentials(digitalocean, new FakeFs(), CLOUD, { DIGITALOCEAN_TOKEN: "a\nHCLOUD_TOKEN=b" })).rejects.toThrow(/line break/);
  });

  test("no saved file reads as nothing; one others can read is refused through readFilePrivate", async () => {
    expect(await readSaved(digitalocean, new FakeFs(), CLOUD)).toEqual({});
    const fs = new FakeFs() as FakeFs & FsPort;
    fs.seed(credentialsPath(CLOUD, "digitalocean"), `DIGITALOCEAN_TOKEN=${TOKEN}\n`, 0o644);
    fs.readFilePrivate = async (p: string) => {
      if ((fs.modeOf(p) ?? 0) & 0o077) throw new FilePermissionError(`${p} is readable by others`);
      return fs.readFile(p);
    };
    await expect(readSaved(digitalocean, fs, CLOUD)).rejects.toThrow(FilePermissionError);
  });
});


