/**
 * The control service, request by request, with no socket and no process: who is let in, what a name that is not on
 * the list gets, how a read answers, how a job lives, what the host's log holds, and that no value a request carried
 * comes back or is written down.
 */
import { describe, expect, test } from "bun:test";
import { OPS, READS, type ControlResponse } from "../../src/control/contract.ts";
import { CHILD_ENV, createControlService, readBox } from "../../src/control/handler.ts";
import { RunnerError } from "../../src/ports/runner.ts";
import { BIN, controlBox, foxden, KEY, NOW, signed, type Answer } from "../support/control-box.ts";
import type { FakeFs } from "../support/fake-runner.ts";

function service(answer: Parameters<typeof foxden>[0] = () => ({ doc: {} }), fs: FakeFs = controlBox()) {
  const fox = foxden(answer);
  const lines: Array<Record<string, unknown>> = [];
  const clock = { now: NOW };
  let ids = 0;
  const svc = createControlService({
    key: KEY,
    bin: BIN,
    version: "9.9.9",
    runner: fox.runner,
    fs,
    now: () => clock.now,
    newId: () => `job${++ids}`,
    log: async (line) => void lines.push(line),
  });
  return { ...svc, calls: fox.calls, lines, clock };
}

/** A promise a test settles when it wants a running command to end. */
function gate<T>() {
  let open!: (value: T) => void;
  const promise = new Promise<T>((resolve) => (open = resolve));
  return { promise, open };
}

const jobOf = (res: ControlResponse) => res.body.job as { id: string; op: string; state: string; startedAt: string; finishedAt: string | null; result: Record<string, unknown> | null };

describe("the door", () => {
  test("an unsigned request is told nothing, runs nothing, and is written down", async () => {
    const s = service();
    for (const path of ["/v1/info", "/v1/read/status", "/v1/nope", "/"]) {
      const res = await s.handle({ method: "GET", path, body: "", headers: {} });
      expect(res).toEqual({ status: 401, body: { ok: false, error: "unauthorized" } });
    }
    const wrongKey = await s.handle(signed("POST", "/v1/ops/restart", { params: { product: "fennec" } }, { key: "0".repeat(64) }));
    expect(wrongKey.status).toBe(401);
    expect(s.calls).toEqual([]);
    expect(s.lines.map((l) => [l.kind, l.reason, l.path])).toEqual([
      ["unauthorized", "headers", "/v1/info"],
      ["unauthorized", "headers", "/v1/read/status"],
      ["unauthorized", "headers", "/v1/nope"],
      ["unauthorized", "headers", "/"],
      ["unauthorized", "signature", "/v1/ops/restart"],
    ]);
  });

  test("the same signed request a second time is a replay; a stale one is refused", async () => {
    const s = service();
    const req = signed("GET", "/v1/info");
    expect((await s.handle(req)).status).toBe(200);
    expect(await s.handle(req)).toEqual({ status: 401, body: { ok: false, error: "unauthorized" } });
    expect((await s.handle(signed("GET", "/v1/info", undefined, { at: NOW - 61_000 }))).status).toBe(401);
    expect(s.lines.map((l) => l.reason)).toEqual(["replay", "time"]);
  });
});

describe("what exists", () => {
  test("info says the version, the products installed, and exactly the reads and operations of the contract", async () => {
    const res = await service().handle(signed("GET", "/v1/info"));
    expect(res).toEqual({
      status: 200,
      body: {
        ok: true,
        version: "9.9.9",
        products: ["fennec", "management", "corsac"],
        reads: ["status", "doctor", "suite", "backups", "links", "services", "config", "updates", "installable", "redirects"],
        ops: ["suite-set", "email-set", "domain-set", "link-set", "config-set", "config-unset", "restart", "update", "update-auto", "backup-run", "people-to-admin", "backup-offsite-set", "backup-offsite-clear", "product-add", "captcha-set", "captcha-clear"],
      },
    });
    expect(res.body.reads).toEqual([...READS]);
    expect(res.body.ops).toEqual([...OPS]);
  });

  test("an unknown path, read, operation or job is 404 unknown, and nothing runs", async () => {
    const s = service();
    const unknown = { status: 404, body: { ok: false, error: "unknown" } };
    for (const [method, path] of [
      ["GET", "/"],
      ["GET", "/v2/info"],
      ["GET", "/v1/info/extra"],
      ["POST", "/v1/info"],
      ["GET", "/v1/read"],
      ["GET", "/v1/read/restore"],
      ["GET", "/v1/read/status/extra"],
      ["POST", "/v1/read/status"],
      ["POST", "/v1/ops/restore"],
      ["POST", "/v1/ops/self-update"],
      ["GET", "/v1/ops/restart"],
      ["GET", "/v1/jobs/nope"],
      ["DELETE", "/v1/jobs/nope"],
    ] as const) {
      expect(await s.handle(signed(method, path, method === "POST" ? { params: {} } : undefined))).toEqual(unknown);
    }
    expect(s.calls).toEqual([]);
  });
});

describe("a read", () => {
  test("runs this binary in agent mode, without --yes, as the box, and answers with the command's document", async () => {
    const s = service((words) => (words[0] === "suite" ? { doc: { file: "/etc/foxden/suite.env", facts: ["ORG_NAME"], rows: [] } } : new Error("unexpected")));
    const res = await s.handle(signed("GET", "/v1/read/suite"));
    expect(res).toEqual({ status: 200, body: { ok: true, result: { v: 1, ok: true, file: "/etc/foxden/suite.env", facts: ["ORG_NAME"], rows: [] } } });
    expect(s.calls).toHaveLength(1);
    expect(s.calls[0]!.words).toEqual(["--agent", "suite"]);
    expect(s.calls[0]!.env).toEqual(CHILD_ENV);
    expect(CHILD_ENV).toMatchObject({ FOXDEN_LOCAL: "1", FOXDEN_PRODUCT: "" });
    expect(s.calls[0]!.timeoutMs).toBeGreaterThan(0);
    expect(s.lines).toEqual([{ at: new Date(NOW).toISOString(), kind: "read", read: "suite", state: "done" }]);
  });

  test("names its product in the query, which must be installed; any other parameter is refused", async () => {
    const s = service(() => ({ doc: { installed: true, services: [] } }));
    expect((await s.handle(signed("GET", "/v1/read/status?product=fennec"))).status).toBe(200);
    expect(s.calls[0]!.words).toEqual(["--agent", "status", "--product", "fennec"]);
    const missing = await s.handle(signed("GET", "/v1/read/status?product=pampas"));
    expect(missing.status).toBe(400);
    expect(missing.body.error).toContain("not a product installed on this box");
    const extra = await s.handle(signed("GET", "/v1/read/status?product=fennec&host=evil"));
    expect(extra.status).toBe(400);
    expect(s.calls).toHaveLength(1);
  });

  test("a command that refused is a 502 with its sentence alone, and no command for a hint; one that could not run says so", async () => {
    const refused = service(() => ({ code: 3, doc: { ok: false, error: "foxden suite: nothing is installed on this box yet.\n  → foxden init   install a product first", hints: ["foxden init   install a product first"] } }));
    expect(await refused.handle(signed("GET", "/v1/read/suite"))).toEqual({
      status: 502,
      body: { ok: false, error: "nothing is installed on this box yet.", hints: [] },
    });
    expect(refused.lines[0]).toMatchObject({ kind: "read", read: "suite", state: "failed" });
    const broken = service(() => new RunnerError("failed to spawn: foxden", [BIN], "spawn"));
    const res = await broken.handle(signed("GET", "/v1/read/links"));
    expect(res.status).toBe(502);
    expect(res.body).toMatchObject({ ok: false, hints: [] });
    expect(res.body.error).toContain("spawn");
    const silent = service(() => ({ code: 1, stdout: "", stderr: "\x1b[31mdocker: not found\x1b[0m\n" }));
    expect((await silent.handle(signed("GET", "/v1/read/links"))).body.error).toBe("the command gave no answer: docker: not found");
  });
});

describe("an operation", () => {
  test("is answered at once with a job, runs with --yes, and its job says when it finished and what the command said", async () => {
    const running = gate<Answer>();
    const s = service(() => running.promise);
    const accepted = await s.handle(signed("POST", "/v1/ops/restart", { params: { product: "fennec" } }));
    expect(accepted).toEqual({ status: 202, body: { ok: true, job: "job1" } });
    expect(s.calls[0]!.words).toEqual(["--agent", "--yes", "restart", "--product", "fennec"]);
    const during = jobOf(await s.handle(signed("GET", "/v1/jobs/job1")));
    expect(during).toEqual({ id: "job1", op: "restart", state: "running", startedAt: new Date(NOW).toISOString(), finishedAt: null, result: null });
    s.clock.now = NOW + 42_000;
    running.open({ doc: { target: "stack", healthy: true, seconds: 41 } });
    await s.idle();
    const after = jobOf(await s.handle(signed("GET", "/v1/jobs/job1", undefined, { at: s.clock.now })));
    expect(after).toEqual({
      id: "job1",
      op: "restart",
      state: "done",
      startedAt: new Date(NOW).toISOString(),
      finishedAt: new Date(NOW + 42_000).toISOString(),
      result: { v: 1, ok: true, target: "stack", healthy: true, seconds: 41 },
    });
    expect(s.lines).toEqual([
      { at: new Date(NOW).toISOString(), kind: "op", op: "restart", params: { product: "fennec" }, job: "job1", state: "started" },
      { at: new Date(NOW + 42_000).toISOString(), kind: "op", op: "restart", params: { product: "fennec" }, job: "job1", state: "done", seconds: 42 },
    ]);
  });

  test("refused parameters are a 400 with the sentence, before anything runs, and the refusal is logged", async () => {
    const s = service();
    const res = await s.handle(signed("POST", "/v1/ops/config-set", { params: { product: "fennec", key: "APP_SECRET", value: "x".repeat(64) } }));
    expect(res.status).toBe(400);
    expect(res.body.ok).toBe(false);
    expect(res.body.error).toContain("APP_SECRET is not set from the web");
    // A command is for a terminal: the sentence says where it is set, and no hint hands the console one.
    expect(res.body.error).not.toContain("→");
    expect(res.body.hints).toEqual([]);
    expect(s.calls).toEqual([]);
    expect(s.lines).toEqual([{ at: new Date(NOW).toISOString(), kind: "op", op: "config-set", state: "refused", error: "APP_SECRET is not set from the web: it signs every session and wraps the keys kept at rest. It is set with the CLI on the box." }]);
  });

  test("a body that is not a JSON object is a 400; an empty one means no parameters", async () => {
    const s = service(() => ({ doc: { changed: false } }));
    expect((await s.handle(signed("POST", "/v1/ops/restart", "{not json"))).body.error).toContain("is not JSON");
    expect((await s.handle(signed("POST", "/v1/ops/restart", "[]"))).body.error).toContain("is an object");
    expect((await s.handle(signed("POST", "/v1/ops/restart", "null"))).status).toBe(400);
    expect(s.calls).toEqual([]);
    expect((await s.handle(signed("POST", "/v1/ops/link-set", ""))).status).toBe(202);
    await s.idle();
    expect(s.calls[0]!.words).toEqual(["--agent", "--yes", "link", "set"]);
  });

  test("one change at a time: a second is refused in a sentence while the first runs, and accepted once it has finished", async () => {
    const first = gate<Answer>();
    const s = service((words) => (words[0] === "update" ? first.promise : { doc: { healthy: true } }));
    expect((await s.handle(signed("POST", "/v1/ops/update", { params: { product: "all" } }))).status).toBe(202);
    const second = await s.handle(signed("POST", "/v1/ops/restart", { params: { product: "fennec" } }));
    expect(second.status).toBe(409);
    expect(second.body).toMatchObject({ ok: false, job: "job1" });
    expect(second.body.error).toBe(`restart: another change is running (update, started ${new Date(NOW).toISOString()}). Wait for it to finish, then ask again.`);
    // A read is not a change: it still answers.
    expect((await s.handle(signed("GET", "/v1/read/status?product=fennec"))).status).toBe(200);
    first.open({ doc: { products: [] } });
    await s.idle();
    expect((await s.handle(signed("POST", "/v1/ops/restart", { params: { product: "fennec" } }))).status).toBe(202);
    await s.idle();
    expect(s.lines.filter((l) => l.kind === "op").map((l) => [l.op, l.state])).toEqual([
      ["update", "started"],
      ["restart", "refused"],
      ["update", "done"],
      ["restart", "started"],
      ["restart", "done"],
    ]);
  });

  test("a failed job's error is the sentence once: its hint is not in it again, and carries no arrow, exit code or command", async () => {
    // What `foxden backup offsite set` prints when the bucket cannot be listed, as the console received it on
    // the hint inside `error` and again in `hints`, so the page showed it twice.
    const said =
      "foxden backup offsite: example-backups cannot be listed with these keys: the storage refused the keys. Nothing was changed.\n" +
      "  → check the bucket's name, the endpoint and the keys, then run it again";
    const s = service(() => ({ code: 1, doc: { ok: false, error: said, hints: ["check the bucket's name, the endpoint and the keys, then run it again"], changed: false } }));
    const keys = { accessKeyId: "AKIASENTINEL0000KEYID", secretAccessKey: "SENTINELsecret/Key+0123456789abcdef" };
    await s.handle(signed("POST", "/v1/ops/backup-offsite-set", { params: { provider: "s3", bucket: "example-backups", ...keys } }));
    await s.idle();
    const result = jobOf(await s.handle(signed("GET", "/v1/jobs/job1"))).result!;
    expect(result).toMatchObject({
      ok: false,
      error: "example-backups cannot be listed with these keys: the storage refused the keys. Nothing was changed.",
      hints: ["Check the bucket's name, the endpoint and the keys."],
    });
    // However the console joins them, the advice is read once.
    const shown = [result.error, ...(result.hints as string[])].join(" ");
    expect(shown.split("the endpoint and the keys").length - 1).toBe(1);
    for (const raw of ["→", "->", "(exit", "foxden", "run it again"]) expect(shown).not.toContain(raw);
    // A job over several products carries one document each: every one of them is plain too.
    const all = service(() => ({ code: 1, doc: { ok: false, error: "foxden backup: no room.\n  → foxden doctor   shows the headroom", hints: ["foxden doctor   shows the headroom"] } }));
    await all.handle(signed("POST", "/v1/ops/backup-run", { params: { product: "all" } }));
    await all.idle();
    const rows = jobOf(await all.handle(signed("GET", "/v1/jobs/job1"))).result!;
    expect(rows.error).toBe("Fennec: no room. Admin: no room. Corsac: no room.");
    expect((rows.products as Array<Record<string, unknown>>).map((r) => [r.error, r.hints])).toEqual([["no room.", []], ["no room.", []], ["no room.", []]]);
  });

  test("a command that failed, printed nothing or could not be run is a failed job that says why", async () => {
    const exits = service(() => ({ code: 1, doc: { ok: false, error: "foxden restart: the health gate did not pass.", healthy: false } }));
    await exits.handle(signed("POST", "/v1/ops/restart", { params: { product: "fennec" } }));
    await exits.idle();
    expect(jobOf(await exits.handle(signed("GET", "/v1/jobs/job1")))).toMatchObject({ state: "failed", result: { ok: false, error: "the health gate did not pass.", healthy: false } });
    // Exit 0 with `ok: false` in the document is not a success either.
    const lies = service(() => ({ code: 0, doc: { ok: false, error: "nothing changed" } }));
    await lies.handle(signed("POST", "/v1/ops/restart", { params: { product: "fennec" } }));
    await lies.idle();
    expect(jobOf(await lies.handle(signed("GET", "/v1/jobs/job1"))).state).toBe("failed");
    const silent = service(() => ({ code: 2, stderr: "boom\n" }));
    await silent.handle(signed("POST", "/v1/ops/restart", { params: { product: "fennec" } }));
    await silent.idle();
    expect(jobOf(await silent.handle(signed("GET", "/v1/jobs/job1")))).toMatchObject({ state: "failed", result: { ok: false, error: "the command gave no answer: boom" } });
    const gone = service(() => new RunnerError("timed out after 5ms", [BIN], "timeout"));
    await gone.handle(signed("POST", "/v1/ops/restart", { params: { product: "fennec" } }));
    await gone.idle();
    const job = jobOf(await gone.handle(signed("GET", "/v1/jobs/job1")));
    expect(job.state).toBe("failed");
    expect(job.result!.error).toContain("timeout");
    expect(gone.lines.at(-1)).toMatchObject({ op: "restart", state: "failed" });
  });

  test("a value goes in on stdin and comes back nowhere: not in the job, not in the log, even when the command echoes it", async () => {
    const secret = "GOCSPX-SENTINEL-do-not-leak-0123";
    const s = service((_words, call) => ({
      code: 1,
      doc: { ok: false, error: `foxden config set: could not write ${call.stdin}`, detail: { echoed: call.stdin } },
    }));
    const res = await s.handle(signed("POST", "/v1/ops/config-set", { params: { product: "fennec", key: "GOOGLE_CLIENT_SECRET", value: secret } }));
    expect(res.status).toBe(202);
    await s.idle();
    expect(s.calls[0]!.stdin).toBe(secret);
    expect(s.calls[0]!.words).toEqual(["--agent", "--yes", "config", "set", "GOOGLE_CLIENT_SECRET", "--stdin", "--product", "fennec"]);
    const job = await s.handle(signed("GET", "/v1/jobs/job1"));
    expect(JSON.stringify(job)).not.toContain(secret);
    expect(jobOf(job).result).toEqual({ v: 1, ok: false, error: "could not write (hidden)", detail: { echoed: "(hidden)" } });
    expect(JSON.stringify(s.lines)).not.toContain(secret);
    expect(s.lines[0]).toMatchObject({ params: { product: "fennec", key: "GOOGLE_CLIENT_SECRET", secret: true }, state: "started" });
    // The same on the path with no document: the command's last words are scrubbed too.
    const noisy = service((_words, call) => ({ code: 1, stderr: `error near ${call.stdin}\n` }));
    await noisy.handle(signed("POST", "/v1/ops/suite-set", { params: { values: { GOOGLE_CLIENT_SECRET: secret } } }));
    await noisy.idle();
    expect(noisy.calls[0]!.words).toEqual(["--agent", "--yes", "suite", "set", "--values-stdin"]);
    expect(JSON.parse(noisy.calls[0]!.stdin!)).toEqual({ GOOGLE_CLIENT_SECRET: secret });
    const failed = await noisy.handle(signed("GET", "/v1/jobs/job1"));
    expect(JSON.stringify(failed)).not.toContain(secret);
    expect(jobOf(failed).result!.error).toBe('the command gave no answer: error near {"GOOGLE_CLIENT_SECRET":"(hidden)"}');
    expect(noisy.lines[0]).toMatchObject({ params: { keys: ["GOOGLE_CLIENT_SECRET"] } });
  });

  test("steps run in order and stop at the first that fails: no restart after a setting that was refused", async () => {
    const s = service((words) => (words.includes("ACCESS_ENFORCEMENT") ? { code: 1, doc: { ok: false, error: "refused" } } : { doc: { changed: true } }));
    await s.handle(signed("POST", "/v1/ops/people-to-admin", { params: { product: "fennec" } }));
    await s.idle();
    expect(s.calls.map((c) => [c.words.slice(2), c.stdin])).toEqual([
      [["config", "set", "PEOPLE_MANAGED_BY", "--stdin", "--product", "fennec"], "admin"],
      [["config", "set", "ACCESS_ENFORCEMENT", "--stdin", "--product", "fennec"], "enforce"],
    ]);
    const job = jobOf(await s.handle(signed("GET", "/v1/jobs/job1")));
    expect(job.state).toBe("failed");
    expect(job.result).toMatchObject({ ok: false, steps: [{ step: "set PEOPLE_MANAGED_BY", ok: true }, { step: "set ACCESS_ENFORCEMENT", ok: false }] });
  });

  test("a finished job is kept for more than an hour, and forgotten after two", async () => {
    const s = service(() => ({ doc: { healthy: true } }));
    await s.handle(signed("POST", "/v1/ops/restart", { params: { product: "fennec" } }));
    await s.idle();
    s.clock.now = NOW + 61 * 60_000;
    expect((await s.handle(signed("GET", "/v1/jobs/job1", undefined, { at: s.clock.now }))).status).toBe(200);
    s.clock.now = NOW + 121 * 60_000;
    expect(await s.handle(signed("GET", "/v1/jobs/job1", undefined, { at: s.clock.now }))).toEqual({ status: 404, body: { ok: false, error: "unknown" } });
  });
});

describe("what the box already answers", () => {
  test("its administrator's address is Admin's first-owner address, else the certificate contact; the off-site record says whether one is set", async () => {
    const held = controlBox({ admin: "BOOTSTRAP_ADMIN_EMAIL=owner@example.com\n" });
    held.seed("/opt/foxden/ingress/Caddyfile", "{\n  email acme@example.com\n}\n");
    expect(await readBox(held)).toMatchObject({ adminEmail: "owner@example.com", offsite: false });
    const retired = controlBox();
    expect((await readBox(retired)).adminEmail).toBeNull();
    retired.seed("/opt/foxden/ingress/Caddyfile", "{\n  email acme@example.com\n}\nadmin.example.com {\n}\n");
    retired.seed("/etc/foxden/offsite.json", JSON.stringify({ provider: "s3", bucket: "acme-backups", prefix: null, endpoint: null, region: null }), 0o600);
    expect(await readBox(retired)).toMatchObject({ adminEmail: "acme@example.com", offsite: true });
    retired.seed("/etc/foxden/offsite.json", "{not json", 0o600);
    expect((await readBox(retired)).offsite).toBe(false);
  });

  test("adding a product runs init with the box's own domain and address on stdin, then the links and the off-site destination", async () => {
    const fs = controlBox({ admin: "BOOTSTRAP_ADMIN_EMAIL=owner@example.com\n" });
    fs.seed("/etc/foxden/offsite.json", JSON.stringify({ provider: "b2", bucket: "acme-backups", prefix: null, endpoint: null, region: null }), 0o600);
    const s = service((words) => (words[0] === "init" ? { doc: { products: [{ id: "pampas", name: "Pampas", url: "https://forms.example.com", healthy: true, tls: true, signIn: { adminEmail: "owner@example.com", sso: null, setupUrl: "https://forms.example.com/setup?token=LEAK" } }], applied: [] } } : { doc: { changed: true } }), fs);
    expect(await s.handle(signed("POST", "/v1/ops/product-add", { params: { product: "pampas" } }))).toEqual({ status: 202, body: { ok: true, job: "job1" } });
    await s.idle();
    expect(s.calls.map((c) => [c.words, c.stdin])).toEqual([
      [["--agent", "--yes", "init", "--products", "pampas,management", "--env-file", "-"], "FOXDEN_DOMAIN=example.com\nFOXDEN_ADMIN_EMAIL=owner@example.com\n"],
      [["--agent", "--yes", "link", "set"], undefined],
      [["--agent", "--yes", "backup", "offsite", "sync"], undefined],
    ]);
    const job = await s.handle(signed("GET", "/v1/jobs/job1"));
    expect(jobOf(job)).toMatchObject({ state: "done", op: "product-add", result: { ok: true, products: [{ id: "pampas", url: "https://forms.example.com", signIn: { shownOnTheBoxOnly: true } }], links: { ok: true }, offsite: { ok: true } } });
    expect(JSON.stringify(job)).not.toContain("LEAK");
    expect(s.lines.map((l) => [l.op, l.params, l.state])).toEqual([
      ["product-add", { product: "pampas" }, "started"],
      ["product-add", { product: "pampas" }, "done"],
    ]);
    // Refused before anything runs: 400, and the line says why.
    const again = await s.handle(signed("POST", "/v1/ops/product-add", { params: { product: "fennec" } }));
    expect(again).toEqual({ status: 400, body: { ok: false, error: "Fennec is already installed on this box.", hints: [] } });
    expect(s.calls).toHaveLength(3);
  });

  test("the off-site key pair goes in on stdin and comes back nowhere, even when rclone's words repeat it", async () => {
    const keys = { accessKeyId: "AKIASENTINEL0000KEYID", secretAccessKey: "SENTINELsecret/Key+0123456789abcdef" };
    const s = service((_words, call) => ({ code: 1, doc: { ok: false, error: `foxden backup offsite: cannot be listed: ${call.stdin}`, changed: false } }));
    const res = await s.handle(signed("POST", "/v1/ops/backup-offsite-set", { params: { provider: "s3", bucket: "acme-backups", ...keys } }));
    expect(res.status).toBe(202);
    await s.idle();
    expect(s.calls[0]!.words).toEqual(["--agent", "--yes", "backup", "offsite", "set", "--provider", "s3", "--bucket", "acme-backups", "--keys-stdin"]);
    expect(JSON.parse(s.calls[0]!.stdin!)).toEqual(keys);
    const everything = JSON.stringify([await s.handle(signed("GET", "/v1/jobs/job1")), s.lines, s.calls.map((c) => c.words)]);
    expect(everything).not.toContain(keys.secretAccessKey);
    expect(everything).not.toContain(keys.accessKeyId);
    expect(s.lines[0]).toMatchObject({ op: "backup-offsite-set", params: { provider: "s3", bucket: "acme-backups", keys: "(given)" }, state: "started" });
    const raw = await s.handle(signed("POST", "/v1/ops/backup-offsite-set", { params: { remote: ":s3,access_key_id=A,secret_access_key=B:bucket" } }));
    expect(raw.status).toBe(400);
    expect(s.calls).toHaveLength(1);
  });

  test("the two reads that only look: redirects from `foxden domain`, installable from a dry run of each install", async () => {
    const fs = controlBox({ admin: "BOOTSTRAP_ADMIN_EMAIL=owner@example.com\n" });
    const s = service((words) => {
      if (words[0] === "domain") return { doc: { products: [{ id: "management", name: "Admin", url: "https://admin.example.com", redirects: { google: ["https://admin.example.com/api/auth/google/callback"], microsoft: [] } }] } };
      return words[2] === "pampas,management" ? { doc: { dryRun: true } } : { code: 1, doc: { ok: false, phase: "sizing", error: "foxden init: this box is too small for it." } };
    }, fs);
    const redirects = await s.handle(signed("GET", "/v1/read/redirects"));
    expect(redirects).toEqual({ status: 200, body: { ok: true, result: { v: 1, ok: true, products: [{ product: "management", name: "Admin", google: ["https://admin.example.com/api/auth/google/callback"], microsoft: [] }] } } });
    const installable = await s.handle(signed("GET", "/v1/read/installable"));
    expect(installable.status).toBe(200);
    const rows = (installable.body.result as { products: Array<Record<string, unknown>> }).products;
    expect(rows.find((r) => r.product === "pampas")).toEqual({ product: "pampas", name: "Pampas", fits: true });
    expect(rows.find((r) => r.product === "recall")).toMatchObject({ fits: false, reason: "sizing", why: "This server is too small to run Arctic beside what is already on it." });
    // Reads: no --yes, and every one a dry run.
    const inits = s.calls.filter((c) => c.words.includes("init"));
    expect(inits.length).toBe(rows.length);
    for (const c of inits) {
      expect(c.words.slice(0, 2)).toEqual(["--agent", "init"]);
      expect(c.words).toContain("--dry-run");
      expect(c.words).not.toContain("--yes");
    }
  });
});

describe("when the box cannot be read", () => {
  test("the answer is one sentence and a log line, never a stack", async () => {
    const fs = controlBox();
    fs.readFile = async () => {
      throw new Error("EACCES: permission denied, open '/opt/codefox-crm/.env'\n    at readFile (node:fs)");
    };
    const s = service(() => ({ doc: {} }), fs);
    const res = await s.handle(signed("GET", "/v1/info"));
    expect(res).toEqual({ status: 500, body: { ok: false, error: "the control service could not answer: EACCES: permission denied, open '/opt/codefox-crm/.env'", hints: [] } });
    expect(s.lines).toEqual([{ at: new Date(NOW).toISOString(), kind: "error", path: "/v1/info", error: "EACCES: permission denied, open '/opt/codefox-crm/.env'" }]);
  });

  test("a log that cannot be written does not fail the request", async () => {
    const fox = foxden(() => ({ doc: {} }));
    const svc = createControlService({ key: KEY, bin: BIN, version: "1", runner: fox.runner, fs: controlBox(), now: () => NOW, newId: () => "j", log: async () => Promise.reject(new Error("disk full")) });
    expect((await svc.handle(signed("GET", "/v1/read/suite"))).status).toBe(200);
    expect((await svc.handle({ method: "GET", path: "/v1/info", body: "", headers: {} })).status).toBe(401);
    expect((await svc.handle(signed("POST", "/v1/ops/link-set", { params: {} }))).status).toBe(202);
    await svc.idle();
  });
});
