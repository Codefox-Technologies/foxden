/**
 * The off-site destination's shapes. Every field a person types is narrower than what the provider accepts, on
 * purpose: nothing here can become an rclone connection string, a second remote, a flag or a line of its config.
 */
import { describe, expect, test } from "bun:test";
import {
  bucketRoot,
  copyFailureReason,
  destinationFor,
  offsiteKeys,
  offsiteTarget,
  OFFSITE_REMOTE,
  parseCopyState,
  parseRecord,
  rcloneSection,
  readDestination,
  remoteTypes,
  withSection,
  type OffsiteTarget,
} from "../../src/offsite.ts";

const S3: OffsiteTarget = { provider: "s3", bucket: "acme-backups", prefix: "prod/eu", endpoint: null, region: "eu-central-1" };
const KEYS = { accessKeyId: "AKIAIOSFODNN7EXAMPLE", secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY" };

const targetOf = (raw: Record<string, unknown>): OffsiteTarget => {
  const judged = offsiteTarget(raw);
  if ("error" in judged) throw new Error(judged.error);
  return judged.target;
};
const refusal = (raw: Record<string, unknown>): string => {
  const judged = offsiteTarget(raw);
  if ("target" in judged) throw new Error(`accepted: ${JSON.stringify(judged.target)}`);
  return judged.error;
};

describe("a destination", () => {
  test("is a provider, a bucket, and optionally a path, an endpoint and a region", () => {
    expect(targetOf({ provider: "s3", bucket: "acme-backups" })).toEqual({ provider: "s3", bucket: "acme-backups", prefix: null, endpoint: null, region: null });
    expect(targetOf({ provider: "s3", bucket: "acme-backups", prefix: "/prod/eu/", endpoint: "HTTPS://S3.eu-central-003.backblazeb2.com", region: "eu-central-003" })).toEqual({
      provider: "s3",
      bucket: "acme-backups",
      prefix: "prod/eu",
      endpoint: "https://s3.eu-central-003.backblazeb2.com",
      region: "eu-central-003",
    });
    expect(targetOf({ provider: "b2", bucket: "Acme-Backups", prefix: "" })).toEqual({ provider: "b2", bucket: "Acme-Backups", prefix: null, endpoint: null, region: null });
    expect(targetOf({ provider: "s3", bucket: "acme", endpoint: "https://minio.example.com:9000", prefix: null })).toMatchObject({ endpoint: "https://minio.example.com:9000" });
  });

  test("a provider that is not s3 or b2, or a missing bucket, is refused", () => {
    expect(refusal({ bucket: "acme-backups" })).toContain("`provider` is s3");
    expect(refusal({ provider: "gcs", bucket: "acme-backups" })).toContain("`provider` is s3");
    expect(refusal({ provider: "s3" })).toContain("`bucket` is required");
    expect(refusal({ provider: "s3", bucket: 7 })).toContain("`bucket` is text");
    expect(refusal({ provider: "s3", bucket: "acme", prefix: ["a"] })).toContain("`prefix` is text");
  });

  test("nothing that could turn into a connection string, a second remote, a flag or a shell word is a bucket, a path, an endpoint or a region", () => {
    const hostileBuckets = [
      ":s3,access_key_id=AK,secret_access_key=SK:bucket",
      "other-remote:bucket",
      "--config",
      "-x",
      "acme backups",
      "acme/../etc",
      "acme;reboot",
      "acme$(id)",
      "acme`id`",
      "acme\nfoo = bar",
      "acme,provider=Other",
      "acme=1",
      "ab",
      "a..b",
      "Acme-Backups",
      "",
    ];
    for (const bucket of hostileBuckets) expect(refusal({ provider: "s3", bucket })).toContain("`bucket`");
    for (const bucket of ["b2-reserved", "short", "has.dot.inside", "under_score", "x".repeat(51), "acme:backups"]) expect(refusal({ provider: "b2", bucket })).toContain("`bucket` is a B2 bucket name");

    for (const prefix of ["../up", "a/../b", "a//b", ".hidden", "-flag", "a b", "a:b", "a,b", "a=b", "a;b", "a$b", "a\nb", "a/b/c/d/e/f/g/h/i", "x".repeat(201), "a\\b", "a'b"]) {
      expect(refusal({ provider: "s3", bucket: "acme-backups", prefix })).toContain("`prefix`");
    }
    for (const endpoint of [
      "http://s3.example.com",
      "s3.example.com",
      "https://203.0.113.7",
      "https://localhost",
      "https://s3.example.com/path",
      "https://user:pass@s3.example.com",
      "https://s3.example.com?x=1",
      "https://s3.example.com,provider=Other",
      "https://s3.example.com --config /etc/passwd",
      "https://s3.example.com\nsecret_access_key = x",
      "ftp://s3.example.com",
    ]) {
      expect(refusal({ provider: "s3", bucket: "acme-backups", endpoint })).toContain("`endpoint` is an https address");
    }
    for (const region of ["EU-Central", "eu central", "eu,x", "-eu", "eu\nx", "x".repeat(41)]) expect(refusal({ provider: "s3", bucket: "acme-backups", region })).toContain("`region`");
    expect(refusal({ provider: "b2", bucket: "acme-backups", endpoint: "https://s3.example.com" })).toContain("are for s3");
    expect(refusal({ provider: "b2", bucket: "acme-backups", region: "eu" })).toContain("are for s3");
  });
});

describe("the key pair", () => {
  test("is an id and a secret with no space, quote or line break; a refusal never repeats what was given", () => {
    expect(offsiteKeys(KEYS)).toEqual({ keys: KEYS });
    expect(offsiteKeys({ accessKeyId: " 0012ab34cd56ef70000000001 ", secretAccessKey: "K001abcdefghijklmnopqrstuvwxyz0\n" })).toEqual({
      keys: { accessKeyId: "0012ab34cd56ef70000000001", secretAccessKey: "K001abcdefghijklmnopqrstuvwxyz0" },
    });
    const bad = "SENTINEL secret with a space";
    for (const pair of [
      { accessKeyId: "AKIA", secretAccessKey: bad },
      { accessKeyId: "AKIA", secretAccessKey: "abc\nendpoint = https://evil.example" },
      { accessKeyId: "AKIA", secretAccessKey: 'abc"def"ghi' },
      { accessKeyId: "AKIA", secretAccessKey: "short" },
      { accessKeyId: "AKIA" },
      { accessKeyId: "AK IA", secretAccessKey: KEYS.secretAccessKey },
      { accessKeyId: "a,b=c:d", secretAccessKey: KEYS.secretAccessKey },
      { secretAccessKey: KEYS.secretAccessKey },
      { accessKeyId: 7, secretAccessKey: KEYS.secretAccessKey },
    ]) {
      const judged = offsiteKeys(pair as Record<string, unknown>);
      expect("error" in judged).toBe(true);
      expect(JSON.stringify(judged)).not.toContain("SENTINEL");
      expect(JSON.stringify(judged)).not.toContain("evil.example");
    }
  });
});

describe("rclone's config", () => {
  test("the remote's section is the provider's keys under the fixed name, one value a line", () => {
    expect(rcloneSection(S3, KEYS)).toBe(
      ["[foxden-offsite]", "type = s3", "provider = AWS", `access_key_id = ${KEYS.accessKeyId}`, `secret_access_key = ${KEYS.secretAccessKey}`, "region = eu-central-1", "no_check_bucket = true", ""].join("\n"),
    );
    const r2 = rcloneSection({ ...S3, region: "auto", endpoint: "https://acct.r2.cloudflarestorage.com" }, KEYS);
    expect(r2).toContain("provider = Other\n");
    expect(r2).toContain("endpoint = https://acct.r2.cloudflarestorage.com\n");
    expect(rcloneSection({ provider: "b2", bucket: "acme-backups", prefix: null, endpoint: null, region: null }, KEYS)).toBe(
      ["[foxden-offsite]", "type = b2", `account = ${KEYS.accessKeyId}`, `key = ${KEYS.secretAccessKey}`, ""].join("\n"),
    );
  });

  test("the section is added, replaced or removed, and every other remote keeps its bytes", () => {
    const theirs = "[r2]\ntype = s3\nprovider = Cloudflare\naccess_key_id = THEIRS\nsecret_access_key = theirs-secret\n\n[cape-recordings]\ntype = crypt\nremote = r2:recordings\npassword = obscured\n";
    const section = rcloneSection(S3, KEYS);
    const added = withSection(theirs, OFFSITE_REMOTE, section);
    expect(added).toBe(`${theirs}\n${section}`);
    expect(withSection("", OFFSITE_REMOTE, section)).toBe(section);
    // Replaced in place, wherever it stands, and never twice.
    const other = rcloneSection({ ...S3, region: "us-east-1" }, { accessKeyId: "AKIAOTHER000", secretAccessKey: "another-secret-key-000" });
    const middle = `[r2]\ntype = s3\n\n${section}\n[cape-recordings]\ntype = crypt\n`;
    const replaced = withSection(middle, OFFSITE_REMOTE, other);
    expect(replaced).toBe(`[r2]\ntype = s3\n\n${other}\n[cape-recordings]\ntype = crypt\n`);
    expect(replaced).not.toContain(KEYS.secretAccessKey);
    expect(withSection(added, OFFSITE_REMOTE, null)).toBe(theirs);
    expect(withSection(section, OFFSITE_REMOTE, null)).toBe("");
    expect(withSection(theirs, OFFSITE_REMOTE, null)).toBe(theirs);
  });

  test("only each remote's name and type are read out of it", () => {
    const config = `[r2]\ntype = s3\nsecret_access_key = type = b2\n\n${rcloneSection(S3, KEYS)}\n[crypt-one]\ntype=crypt\npassword = x\n`;
    expect([...remoteTypes(config)]).toEqual([
      ["r2", "s3"],
      ["foxden-offsite", "s3"],
      ["crypt-one", "crypt"],
    ]);
    expect(remoteTypes("").size).toBe(0);
  });
});

describe("where a product's copies go", () => {
  test("the bucket, the path, then the product's own id", () => {
    expect(destinationFor(S3, "fennec")).toBe("foxden-offsite:acme-backups/prod/eu/fennec");
    expect(destinationFor({ ...S3, prefix: null }, "management")).toBe("foxden-offsite:acme-backups/management");
    expect(bucketRoot(S3)).toBe("foxden-offsite:acme-backups");
  });

  test("what may be shown of a destination: the remote's name and the bucket, and nothing of an inline connection string", () => {
    expect(readDestination(undefined)).toEqual({ set: false, remote: null, bucket: null });
    expect(readDestination("  ")).toEqual({ set: false, remote: null, bucket: null });
    expect(readDestination("foxden-offsite:acme-backups/prod/eu/fennec")).toEqual({ set: true, remote: "foxden-offsite", bucket: "acme-backups" });
    expect(readDestination("r2:acme-fleet-backups/fennec  # ours")).toEqual({ set: true, remote: "r2", bucket: "acme-fleet-backups" });
    expect(readDestination("cape-recordings:")).toEqual({ set: true, remote: "cape-recordings", bucket: null });
    for (const inline of [":s3,access_key_id=AKIASECRET,secret_access_key=SECRET:bucket/path", ":b2,account=1,key=2:bucket", "s3,env_auth=true:bucket", "/var/backups/offsite", "r2:bucket/with space"]) {
      expect(readDestination(inline)).toEqual({ set: true, remote: null, bucket: null });
    }
  });

  test("the record is what set wrote, or nothing", () => {
    expect(parseRecord(JSON.stringify(S3))).toEqual(S3);
    expect(parseRecord(null)).toBeNull();
    expect(parseRecord("not json")).toBeNull();
    expect(parseRecord("[]")).toBeNull();
    expect(parseRecord(JSON.stringify({ ...S3, bucket: ":s3,x=y:b" }))).toBeNull();
  });
});

describe("what a backup script recorded of its off-site copy", () => {
  test("the four lines the script writes read back as which run, when, and whether it arrived", () => {
    expect(parseCopyState("stamp=20261113-011500\nat=2026-11-13T01:15:09+00:00\nresult=ok\ndetail=\n")).toEqual({ stamp: "20261113-011500", at: "2026-11-13T01:15:09+00:00", ok: true, reason: null });
    expect(parseCopyState("stamp=20261113-011500\nat=\nresult=failed\ndetail=stub rclone: 403 Forbidden\n")).toEqual({ stamp: "20261113-011500", at: null, ok: false, reason: "the storage refused the keys" });
  });

  test("a file that is missing, or is not what the script writes, is nothing recorded", () => {
    expect(parseCopyState(null)).toBeNull();
    for (const text of ["", "result=ok\n", "stamp=20261113-011500\n", "stamp=yesterday\nresult=ok\n", "stamp=20261113-011500\nresult=maybe\n", '{"stamp":"20261113-011500","result":"ok"}']) {
      expect(parseCopyState(text)).toBeNull();
    }
  });

  test("rclone's last line becomes one plain reason, and never travels itself", () => {
    const cases: Array<[string, string]> = [
      ["2026/11/13 01:15:09 ERROR : x.dump.gpg: Failed to copy: AccessDenied: Access Denied\tstatus code: 403, request id: 187A", "the storage refused the keys"],
      ["Failed to copy: InvalidAccessKeyId: The AWS Access Key Id you provided does not exist", "the storage refused the keys"],
      ["Failed to copy: NoSuchBucket: The specified bucket does not exist status code: 404", "the bucket was not found"],
      ['Failed to copy: RequestError: send request failed caused by: Put "https://s3.example.com/b/x": dial tcp: lookup s3.example.com: no such host', "the storage did not answer"],
      ["Failed to copy: remote error: tls: internal error", "the storage did not answer"],
      ["Failed to copy: context deadline exceeded", "the storage did not answer"],
      ["Failed to create file system for \"foxden-offsite:b/corsac\": didn't find section in config file", "the keys for the storage are no longer on the server"],
      ["/opt/corsac/deploy/backup-restore.sh: line 380: rclone: command not found", "the program that makes the copy (rclone) is not installed on the server"],
      ["", "the storage did not accept the copy"],
      ["something nobody has seen yet", "the storage did not accept the copy"],
    ];
    for (const [line, reason] of cases) expect(copyFailureReason(line)).toBe(reason);
  });
});
