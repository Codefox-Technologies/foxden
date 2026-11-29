import { randomBytes, randomInt } from "node:crypto";
import { readFile, readlink } from "node:fs/promises";
import { connect, type Socket } from "node:net";
import { hostname } from "node:os";
import postgres from "postgres";
import { env } from "@/lib/config/env";

/** Review F2 C1: a witness identity (every engine since) or a kernel one (lease rows written before it). */
type Identity = { witness: string; pid: number; host?: string; nonce?: string } | { machine: string; boot: string; pid: number; start: string };
export function parseInstanceIdentity(serialized: string): Identity {
  const value = JSON.parse(serialized) as Record<string, unknown>;
  if (value && typeof value.witness === "string") {
    if (!/^\d{1,10}:\d{1,10}$/.test(value.witness) || !Number.isSafeInteger(value.pid) || (value.pid as number) <= 0 ||
        (value.nonce !== undefined && (typeof value.nonce !== "string" || !/^[0-9a-f]{32}$/.test(value.nonce))))
      throw new Error("invalid_process_instance_identity");
    return value as Identity;
  }
  if (!value || typeof value.machine !== "string" || !value.machine || typeof value.boot !== "string" || !value.boot ||
      !Number.isSafeInteger(value.pid) || (value.pid as number) <= 0 || typeof value.start !== "string" || !/^\d+$/.test(value.start)) throw new Error("invalid_process_instance_identity");
  return value as Identity;
}

/**
 * Review F2 C1: FX-3's witness is a database session. Each engine holds a session-level advisory lock, on a connection
 * of its own, for its whole life; the lock is free only once that session has ended. The engine no longer needs the
 * host's PID namespace (`pid: host` let it read every other product's environment on the shared box) or its machine id.
 *
 * What the lock alone proves is that the SESSION ended, not the process (review RV2). Postgres ends it when the process
 * exits or is killed, but also when the session is ended under a process that is still alive: `pg_terminate_backend`, a
 * database restart, a server-side timeout. A running engine is told (onclose, and the watch below, whose every probe
 * has a 5 s deadline, so a half-open connection is noticed too) and exits. A FROZEN engine (`docker pause`, SIGSTOP)
 * is told nothing until it thaws. So the proof is two facts together (`processInstanceTerminated`): the lock is free,
 * AND the engine's last executor heartbeat is older than STOP_PROOF_QUIET_MS (the executor lease plus the longest send
 * budget). Every send is fenced against that lease in the database, so by then nothing it was allowed to start is
 * still within its budget, and a thawed engine's next fence finds its lease taken.
 *
 * What remains: an engine frozen for longer than STOP_PROOF_QUIET_MS whose session is ended while it is frozen, and
 * that froze between a send's fence and the request itself, sends that one request late when it thaws (then exits:
 * its watch finds the lock gone, its next fence its lease). The runbook says never to end a `cape-engine-witness`
 * session or restart `db` while an engine is paused. The witness turns off `idle_session_timeout` for its own session,
 * so no role- or cluster-level setting ends it.
 *
 * The witness needs a real session: behind PgBouncer in transaction (or statement) pooling a session advisory lock is
 * held by whichever server connection ran it, which this process does not keep. `instanceIdentity` asks, right after
 * taking the lock, whether its own backend holds it, and refuses (`engine_witness_not_session`) if not.
 * The lock's two keys live apart from the one-key advisory locks the leases take (`objsubid` 2, not 1).
 */
const WITNESS_CLASS = 0x43415045; // "CAPE"
/** EXECUTOR_LEASE_MS (10 s) plus the longest send budget of any driver (Telnyx setRecordingPaused, 7.5 s); pinned by
 * instance.int.test.ts against both, so a longer budget fails a test rather than shortening the proof. */
export const STOP_PROOF_QUIET_MS = 10_000 + 7_500;
const WATCH_EVERY_MS = 2000, WATCH_DEADLINE_MS = 5000;
export async function instanceIdentity(opts: { databaseUrl?: string; onLost?: (why: string) => void } = {}): Promise<string> {
  const onLost = opts.onLost ?? ((why: string) => {
    console.error(`Cape engine stopping: its stop-proof witness (a database session) is gone (${why}); a successor may now take over`);
    process.exit(1);
  });
  let told = false, ready = false;
  let watch: NodeJS.Timeout | undefined;
  const lose = (why: string) => { if (ready && !told) { told = true; clearInterval(watch); onLost(why); } };
  // One connection, never idled out or recycled (postgres.js recycles after 30-60 min by default; a role's or the
  // cluster's idle_session_timeout would end it on the server): ending it frees the lock.
  // Its socket is unref'd once the lock is held: the witness must never be what keeps a process alive (an engine refused
  // after taking it — `engine_lease_held` — would otherwise never exit, and its supervisor never try again).
  let held: Socket | undefined;
  const witness = postgres(opts.databaseUrl ?? env().DATABASE_URL, { max: 1, idle_timeout: 0, max_lifetime: 0, connect_timeout: 10,
    onnotice: () => {}, onclose: () => lose("session_closed"),
    // Strings: postgres.js drops a falsy startup parameter, and a numeric 0 would silently leave the role's timeout on.
    connection: { application_name: "cape-engine-witness", idle_session_timeout: "0", idle_in_transaction_session_timeout: "0", statement_timeout: "0" },
    socket: ({ host, port, path }: { host: string[]; port: number[]; path?: string | false }) => new Promise<Socket>((resolve, reject) => {
      const socket = path ? connect(path) : connect(port[0], host[0]);
      socket.once("error", reject);
      socket.once("connect", () => { socket.off("error", reject); socket.setKeepAlive(true, 60_000); held = socket; resolve(socket); });
    }) } as unknown as postgres.Options<Record<string, never>>);
  const holds = (key: number) => witness<{ held: boolean }[]>`SELECT EXISTS (SELECT 1 FROM pg_locks WHERE locktype = 'advisory'
    AND objsubid = 2 AND granted AND classid::bigint = ${WITNESS_CLASS} AND objid::bigint = ${key} AND pid = pg_backend_pid()) AS held`;
  let key = 0;
  for (let tries = 0; !key; tries++) {
    if (tries === 5) { await witness.end(); throw new Error("engine_witness_unavailable"); }
    const candidate = randomInt(1, 2 ** 31 - 1);
    const [{ ok }] = await witness<{ ok: boolean }[]>`SELECT pg_try_advisory_lock(${WITNESS_CLASS}::int, ${candidate}::int) AS ok`;
    if (ok) key = candidate;
  }
  if (!(await holds(key))[0].held) { await witness.end(); throw new Error("engine_witness_not_session"); }
  ready = true;
  held?.unref();
  // A belt to onclose's braces: postgres.js reconnects a closed connection on its next query, so asking whether THIS
  // session still holds the lock also catches a close that was not reported; and a probe that gets no answer within
  // WATCH_DEADLINE_MS (a half-open connection, whose close nobody will ever report) is a lost lock too.
  let asked = 0;
  watch = setInterval(() => {
    if (asked && Date.now() - asked > WATCH_DEADLINE_MS) { lose("witness_unanswered"); return; }
    if (asked) return;
    asked = Date.now();
    holds(key).then(([row]) => { asked = 0; if (!row.held) lose("lock_not_held"); }, () => lose("session_unreachable"));
  }, WATCH_EVERY_MS / 2);
  watch.unref();
  return JSON.stringify({ witness: `${WITNESS_CLASS}:${key}`, pid: process.pid, host: hostname(), nonce: randomBytes(16).toString("hex") });
}

/** FX-3 proof 2 for a witness identity: its lock is free AND its last heartbeat (the database's clock) is older than
 * STOP_PROOF_QUIET_MS. Without the heartbeat, never. */
async function witnessReleased(witness: string, lastHeartbeat: Date | undefined): Promise<boolean> {
  if (!lastHeartbeat) return false;
  const [classId, key] = witness.split(":").map(Number);
  const { sql } = await import("@/lib/db/client"); // lazily: the kernel proof's unit tests have no database
  return await sql.begin(async tx => {
    const [{ quiet }] = await tx<{ quiet: boolean }[]>`SELECT ${lastHeartbeat.toISOString()}::timestamptz
      <= clock_timestamp() - ${STOP_PROOF_QUIET_MS} * interval '1 millisecond' AS quiet`;
    if (!quiet) return false;
    const [{ free }] = await tx<{ free: boolean }[]>`SELECT pg_try_advisory_xact_lock(${classId}::int, ${key}::int) AS free`;
    return free;
  }) as boolean;
}

async function host() {
  const [machine, boot] = await Promise.all([readFile("/etc/machine-id", "utf8"), readFile("/proc/sys/kernel/random/boot_id", "utf8")]);
  return { machine: machine.trim(), boot: boot.trim() };
}
async function processStart(pid: number): Promise<string> {
  const stat = await readFile(`/proc/${pid}/stat`, "utf8");
  // comm can contain spaces and parentheses; starttime is field 22, not a PID.
  return stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19];
}
/**
 * Stage 11 P1b: true for the host's own PID namespace, whose inode the kernel fixes (PROC_PID_INIT_INO, 0xEFFFFFFC).
 * In any other (a container), /proc holds that container's processes only: an engine running in another container is
 * simply absent, and the kernel proof below would call it stopped. So it is never made, or trusted, there.
 */
export function hostPidNamespace(link: string): boolean {
  return link === "pid:[4026531836]";
}
/** The kernel identity every engine made before the witness. Kept so a lease row written by one can still be proven. */
export async function pidIdentity(): Promise<string> {
  if (!hostPidNamespace(await readlink("/proc/self/ns/pid").catch(() => ""))) throw new Error("engine_pid_namespace_not_host");
  return JSON.stringify({ ...await host(), pid: process.pid, start: await processStart(process.pid) });
}

/** FX-3 proof 2: the witness's session has ended and the engine has been quiet past every send it could have started
 * (`lastHeartbeat`: its executor lease's `heartbeat_at`), or (an older identity) the local kernel says the process is
 * gone. Unknown hosts/permissions/malformed identities refuse; heartbeat age alone is no proof.
 */
export async function processInstanceTerminated(serialized: string, lastHeartbeat?: Date): Promise<boolean> {
  try {
    const old = parseInstanceIdentity(serialized);
    if ("witness" in old) return await witnessReleased(old.witness, lastHeartbeat);
    if (!hostPidNamespace(await readlink("/proc/self/ns/pid").catch(() => ""))) return false;
    const current = await host();
    if (old.machine !== current.machine) return false;
    if (old.boot !== current.boot) return true;
    try { return await processStart(old.pid) !== old.start; }
    catch (error) { return (error as NodeJS.ErrnoException).code === "ENOENT"; }
  } catch { return false; }
}
