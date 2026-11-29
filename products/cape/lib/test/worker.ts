import { env } from "@/lib/config/env";
import { acquireEngineLease } from "@/lib/engine/lease";
import { acquireExecutorLease, ExecutorGate } from "@/lib/executor/lease";
import { decisionService } from "@/lib/worker/service";

export const testIdentity = (pid = 1) => JSON.stringify({ machine: "test-only", boot: "test-only", pid, start: "1" });
export async function workerFixture() {
  const engine = await acquireEngineLease(testIdentity());
  const executor = await acquireExecutorLease(testIdentity(), engine, async () => false);
  const gate = new ExecutorGate(executor);
  const e = env();
  const plan = decisionService(engine, executor, { baseUrl: e.BASE_URL, accountSid: e.TWILIO_ACCOUNT_SID!, planSecret: e.APP_SECRET });
  return { engine, executor, gate, plan: (id: bigint) => gate.run(() => plan(id)) };
}
