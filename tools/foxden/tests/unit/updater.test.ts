import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import * as path from "node:path";
import { describe, expect, test } from "bun:test";
import { loadManifest } from "../../src/manifest/load.ts";
import {
  buildApplyRequest,
  deliverViaExec,
  GAVE_UP_STATES,
  IN_FLIGHT_STATES,
  inFlight,
  status,
  updaterBusy,
  statusScript,
  statusSecretHeader,
  type ApplyRequest,
} from "../../src/updater/client.ts";
import { FakeRunner } from "../support/fake-runner.ts";

const SECRET = "test-secret-do-not-use-in-prod";
const TAG = "a".repeat(40);
const STACK_NAME = "codefox-recall";
const CONTAINER = `${STACK_NAME}-updater-1`;

/** Independent port of `handler.sh#check_apply_auth` (L107-149) — NOT built from
 * `signedGatewayPayload`, so it cross-checks rather than restating the helper
 * `buildApplyRequest` calls. Mirrors: numeric ts within +-300000ms; payload
 * "${ts}.arctic-updater./apply.${body}" (handler.sh:142); sig = "sha256=" + hex HMAC. */
function verifyApplyAuth(
  secret: string,
  ts: string,
  sig: string,
  body: string,
  nowMs: number = Date.now(),
): { ok: boolean; reason?: string } {
  if (!/^[0-9]+$/.test(ts)) return { ok: false, reason: "malformed timestamp" };
  const diff = Math.abs(nowMs - Number(ts));
  if (diff > 300_000) return { ok: false, reason: "timestamp outside window" };
  if (!sig) return { ok: false, reason: "missing signature" };

  const payload = `${ts}.arctic-updater./apply.${body}`;
  const expected = "sha256=" + createHmac("sha256", secret).update(payload, "utf8").digest("hex");
  return expected === sig ? { ok: true } : { ok: false, reason: "signature mismatch" };
}

describe("updater client — handler.sh auth contract", () => {
  test("a request built by client.ts verifies against an independent port of handler.sh's check_apply_auth", () => {
    const req = buildApplyRequest(SECRET, TAG);

    expect(req.body).toBe(JSON.stringify({ tag: TAG }));
    const result = verifyApplyAuth(SECRET, req.ts, req.signature, req.body);
    expect(result).toEqual({ ok: true });
  });

  test("a hold rides in the signed body, and only when asked for", () => {
    const req = buildApplyRequest(SECRET, TAG, "arctic-updater", { hold: true });
    expect(req.body).toBe(JSON.stringify({ tag: TAG, hold: true }));
    expect(verifyApplyAuth(SECRET, req.ts, req.signature, req.body)).toEqual({ ok: true });
    expect(buildApplyRequest(SECRET, TAG, "arctic-updater", { hold: false }).body).toBe(JSON.stringify({ tag: TAG }));
  });

  // The three ways one request fails the one verifier: the secret, the exact
  // bytes the signature covers, and the clock.
  test.each([
    ["a wrong secret", (r: ApplyRequest) => verifyApplyAuth("wrong-secret", r.ts, r.signature, r.body), null],
    ["a tampered body", (r: ApplyRequest) => verifyApplyAuth(SECRET, r.ts, r.signature, JSON.stringify({ tag: "b".repeat(40) })), null],
    [
      "a timestamp outside the +-300s window",
      (r: ApplyRequest) => verifyApplyAuth(SECRET, r.ts, r.signature, r.body, Date.now() + 10 * 60 * 1000),
      "timestamp outside window",
    ],
  ] as const)("%s fails the same verifier", (_case, verify, reason) => {
    const result = verify(buildApplyRequest(SECRET, TAG));
    expect(result.ok).toBe(false);
    if (reason) expect(result.reason).toBe(reason);
  });

  test("buildApplyRequest refuses a tag that is not 40-hex", () => {
    expect(() => buildApplyRequest(SECRET, "latest")).toThrow();
    expect(() => buildApplyRequest(SECRET, "abc123")).toThrow();
    expect(() => buildApplyRequest(SECRET, TAG.toUpperCase())).toThrow();
  });
});

describe("updater client — transport (docker exec)", () => {
  test("deliverViaExec's argv carries no secret or signature material; both travel as env names only", async () => {
    const req = buildApplyRequest(SECRET, TAG);
    const runner = new FakeRunner([
      {
        match: (argv: string[]) => argv[0] === "docker" && argv.includes("exec"),
        result: { code: 0, stdout: '{"ok":true}', stderr: "" },
      },
    ]);

    await deliverViaExec(runner, STACK_NAME, req);

    expect(runner.calls).toHaveLength(1);
    const call = runner.calls[0]!;

    // The fixed shape: docker exec -i -e FOXDEN_SIG -e FOXDEN_TS … — names, not values.
    expect(call.argv[0]).toBe("docker");
    expect(call.argv[1]).toBe("exec");
    expect(call.argv).toContain("-e");
    expect(call.argv).toContain("FOXDEN_SIG");
    expect(call.argv).toContain("FOXDEN_TS");
    expect(call.argv).toContain(CONTAINER);

    const argvJoined = call.argv.join("\x00");
    expect(argvJoined).not.toContain(req.signature);
    expect(argvJoined).not.toContain(req.ts);
    expect(argvJoined).not.toContain(SECRET);
    expect(argvJoined).not.toContain(req.body);

    // The actual values only ever appear in env / stdin.
    expect(call.env).toEqual({ FOXDEN_SIG: req.signature, FOXDEN_TS: req.ts });
    expect(call.stdin).toBe(req.body);
  });

  test("status()'s argv carries no secret; the secret travels as an env name only", async () => {
    const runner = new FakeRunner([
      {
        match: (argv: string[]) => argv[0] === "docker" && argv.includes("exec"),
        result: { code: 0, stdout: '{"state":"idle"}', stderr: "" },
      },
    ]);

    const journal = await status(runner, STACK_NAME, SECRET);

    expect(journal).toEqual({ state: "idle" });
    const call = runner.calls[0]!;
    expect(call.argv).toContain("-e");
    expect(call.argv).toContain("FOXDEN_STATUS_SECRET");
    expect(call.argv.join("\x00")).not.toContain(SECRET);
    expect(call.env).toEqual({ FOXDEN_STATUS_SECRET: SECRET });
  });

  test("status() returns null on a non-zero exit rather than throwing", async () => {
    const runner = new FakeRunner([
      {
        match: (argv: string[]) => argv[0] === "docker" && argv.includes("exec"),
        result: { code: 1, stdout: "", stderr: "wget: server returned error: HTTP/1.1 401 Unauthorized" },
      },
    ]);

    const journal = await status(runner, STACK_NAME, SECRET);
    expect(journal).toBeNull();
  });

  test("status() returns null on unparsable output rather than throwing", async () => {
    const runner = new FakeRunner([
      {
        match: (argv: string[]) => argv[0] === "docker" && argv.includes("exec"),
        result: { code: 0, stdout: "not json", stderr: "" },
      },
    ]);

    const journal = await status(runner, STACK_NAME, SECRET);
    expect(journal).toBeNull();
  });
});

describe("updater client — per-product appId threading", () => {
  test("buildApplyRequest signs over the given appId, not a hardwired arctic-updater", () => {
    const req = buildApplyRequest(SECRET, TAG, "corsac-updater");

    const payload = `${req.ts}.corsac-updater./apply.${req.body}`;
    const expected = "sha256=" + createHmac("sha256", SECRET).update(payload, "utf8").digest("hex");
    expect(req.signature).toBe(expected);

    // The default stays Arctic's, so a recall-shaped call still verifies above.
    const arctic = buildApplyRequest(SECRET, TAG);
    expect(verifyApplyAuth(SECRET, arctic.ts, arctic.signature, arctic.body).ok).toBe(true);
  });

  test("statusSecretHeader / statusScript derive the header from the appId", () => {
    expect(statusSecretHeader("arctic-updater")).toBe("x-arctic-updater-secret");
    expect(statusScript("corsac-updater")).toContain('x-corsac-updater-secret: $FOXDEN_STATUS_SECRET');
  });

  test("status() with a custom appId sends that product's header inside the exec script", async () => {
    const runner = new FakeRunner([
      {
        match: (argv: string[]) => argv[0] === "docker" && argv.includes("exec"),
        result: { code: 0, stdout: '{"state":"idle"}', stderr: "" },
      },
    ]);

    await status(runner, "pampas", SECRET, "updater", "pampas-updater");

    const script = runner.calls[0]!.argv.at(-1)!;
    expect(script).toContain("x-pampas-updater-secret");
    expect(script).not.toContain("x-arctic-updater-secret");
  });
});

describe("updater/client — one list of journal states", () => {
  const read = (file: string) => readFileSync(path.join(import.meta.dir, "../../../../packages/updater", file), "utf8");
  /** The states in the `case` arm that starts with `first` in `file`. */
  function caseArm(file: string, first: string): string[] {
    const line = read(file)
      .split("\n")
      .find((l) => l.trim().startsWith(`${first}|`));
    if (!line) throw new Error(`no case arm starting ${first} in ${file}`);
    return line.trim().split(")")[0]!.split("|");
  }

  // journal.sh states each list once (journal_in_flight, journal_gave_up);
  // handler.sh, auto.sh and entrypoint.sh call those rather than repeat them.
  test("the in-flight and gave-up lists are the sidecar's, each stated once", () => {
    expect(new Set(caseArm("journal.sh", "starting"))).toEqual(new Set(IN_FLIGHT_STATES));
    expect(new Set(caseArm("journal.sh", "rolled-back"))).toEqual(new Set(GAVE_UP_STATES));
    for (const file of ["handler.sh", "auto.sh", "entrypoint.sh"]) {
      expect(read(file)).toContain("journal_in_flight");
      expect(read(file)).not.toMatch(/^\s*starting\|/m);
    }
    expect(read("auto.sh")).toContain("journal_gave_up");
  });

  test("inFlight: running states only, and null is not running", () => {
    expect(inFlight(null)).toBe(false);
    expect(inFlight({ state: "idle" })).toBe(false);
    expect(inFlight({ state: "succeeded" })).toBe(false);
    expect(inFlight({ state: "rolled-back" })).toBe(false);
    expect(inFlight({ state: "restoring-db" })).toBe(true);
  });

  const manifest = loadManifest("pampas");
  const env = new Map([["UPDATER_SECRET", SECRET]]);
  const answering = (stdout: string, code = 0) =>
    new FakeRunner([{ match: (argv: string[]) => argv.includes("exec"), result: { code, stdout, stderr: "" } }]);

  test("updaterBusy returns the journal while an update runs", async () => {
    const runner = answering('{"state":"pulling","tag":"' + TAG + '","source":"auto"}');
    expect(await updaterBusy(runner, manifest, env)).toEqual({ state: "pulling", tag: TAG, source: "auto" });
    expect(runner.calls[0]!.argv).toContain(`${manifest.stack.name}-updater-1`);
  });

  test("updaterBusy is null when idle, unreadable, or there is no secret to ask with", async () => {
    expect(await updaterBusy(answering('{"state":"succeeded"}'), manifest, env)).toBeNull();
    expect(await updaterBusy(answering("", 1), manifest, env)).toBeNull();
    const silent = new FakeRunner();
    expect(await updaterBusy(silent, manifest, new Map())).toBeNull();
    expect(silent.calls).toHaveLength(0);
  });
});
