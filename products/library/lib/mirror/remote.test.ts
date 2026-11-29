import { readFileSync, statSync, existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { withGitEnv } from "./remote";

const KEY = "-----BEGIN OPENSSH PRIVATE KEY-----\\nb3BlbnNzaC1rZXktdjEAAAAA\\n-----END OPENSSH PRIVATE KEY-----";

describe("how a credential reaches git", () => {
  it("a token: an Authorization header for the repository's own origin, in the environment only", async () => {
    const env = await withGitEnv({ repository: "https://github.com/o/r.git", credential: " github_pat_secret " }, "/tmp/kh", async (e) => e);
    const n = Number(env.GIT_CONFIG_COUNT) - 1;
    expect(env[`GIT_CONFIG_KEY_${n}`]).toBe("http.https://github.com/.extraHeader");
    expect(env[`GIT_CONFIG_VALUE_${n}`]).toBe(`Authorization: Basic ${Buffer.from("x-access-token:github_pat_secret").toString("base64")}`);
    expect(env.GIT_TERMINAL_PROMPT).toBe("0");
    expect(env.GIT_ALLOW_PROTOCOL).toBe("https:ssh:file");
  });

  it("a deploy key: a file only this process reads, for the one command, then gone", async () => {
    let keyFile = "";
    await withGitEnv({ repository: "git@github.com:o/r.git", credential: KEY }, "/data/mirrors/known_hosts", async (env) => {
      expect(env.GIT_SSH_COMMAND).toContain("-o IdentitiesOnly=yes");
      expect(env.GIT_SSH_COMMAND).toContain("UserKnownHostsFile='/data/mirrors/known_hosts'");
      keyFile = /-i '([^']+)'/.exec(env.GIT_SSH_COMMAND!)![1]!;
      expect(statSync(keyFile).mode & 0o777).toBe(0o600);
      expect(readFileSync(keyFile, "utf8")).toBe("-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAA\n-----END OPENSSH PRIVATE KEY-----\n");
      expect(JSON.stringify(env)).not.toContain("b3BlbnNzaC1rZXktdjEAAAAA");
    });
    expect(existsSync(keyFile)).toBe(false);
  });

  it("no credential: nothing but the rules", async () => {
    const env = await withGitEnv({ repository: "/srv/r.git", credential: null }, "/tmp/kh", async (e) => e);
    expect(env.GIT_SSH_COMMAND).not.toContain("-i ");
    expect(Object.keys(env).filter((k) => k.startsWith("GIT_CONFIG_KEY_")).map((k) => env[k])).not.toContain("http.https://github.com/.extraHeader");
  });
});
