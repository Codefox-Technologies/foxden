import { randomBytes, randomInt } from "node:crypto";
import { readFile, readlink } from "node:fs/promises";
import { connect, type Socket } from "node:net";
import { hostname } from "node:os";
import postgres from "postgres";
import { env } from "@/lib/config/env";

/** A witness identity (every engine since) or a kernel one (lease rows written before it). */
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
 * Each engine holds a session-level advisory lock on a connection of its own for its whole life. A free lock proves
 * only that the SESSION ended, not the process: a frozen engine is told nothing until it thaws. So the stop proof is
 * two facts: the lock is free AND the last heartbeat is older than STOP_PROOF_QUIET_MS. Never end a
 * `cape-engine-witness` session or restart `db` while an engine is paused. It needs a real session: behind
 * transaction pooling the lock is not this process's, so `instanceIdentity` refuses (`engine_witness_not_session`).
 * The two-key lock lives apart from the one-key locks the leases take.
 */
const WITNESS_CLASS = 0x43415045; // "CAPE"
/**
 * EXECUTOR_LEASE_MS plus the longest send budget of any driver; an integration test pins it, so a longer budget fails
 * a test rather than shortening the proof.
 */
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
  // Never idled out or recycled: ending this connection frees the lock. Its socket is unref'd once the lock is held, or
  // an engine refused after taking it would never exit and its supervisor never try again.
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

/**
 * Its lock is free AND its last heartbeat (the database's clock) is older than STOP_PROOF_QUIET_MS. Without the
 * heartbeat, never.
 */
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
 * True for the host's own PID namespace, whose inode the kernel fixes. In a container /proc holds that container's
 * processes only, so another container's engine would look stopped: the kernel proof is never made or trusted there.
 */
export function hostPidNamespace(link: string): boolean {
  return link === "pid:[4026531836]";
}

/** Unknown hosts, permissions and malformed identities refuse; heartbeat age alone is no proof. */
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
