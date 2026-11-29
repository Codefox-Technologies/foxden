import "server-only";
import { getDb } from "./db";
import { activeProvider } from "./bot";
import { fleetHealth } from "./bot/fleet";
import { authConfigured } from "./tenancy";
import { codefoxConfigured } from "./deployment";
import { currentExternalDirectory } from "./directory-server";
import { activeAiProvider } from "./anthropic";
import { adminUsageUrl } from "./ai-error-messages";
import { getCalendarConnection } from "./db";
import type { SessionCtx } from "./auth";
import type { SetupFacts } from "./onboarding-core";

/** Only the current administrator's own meeting can supply acceptance evidence.
 * No titles, transcript text, private meetings of colleagues or secrets leave here. */
export async function setupStorage(ctx: Pick<SessionCtx, "orgId" | "userId">): Promise<Pick<SetupFacts, "database" | "firstMeetingId">> {
  const db = getDb();
  if (!db) return { database: "missing", firstMeetingId: null };
  const query = db<{ id: string | null }[]>`
    select (select m.id from meetings m
      where m.org_id = ${ctx.orgId} and m.created_by = ${ctx.userId}
        and m.status = 'done' and m.bot_id is not null
        and m.bot_id not like 'sim_%'
        and exists (select 1 from transcript_segments t where t.meeting_id = m.id and t.text <> '')
      order by m.started_at desc limit 1) as id`;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const rows = await Promise.race([
      query,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          query.cancel();
          reject(new Error("setup database check timed out"));
        }, 4000);
      }),
    ]);
    return { database: "ready", firstMeetingId: rows[0]?.id ?? null };
  } catch {
    return { database: "unreachable", firstMeetingId: null };
  } finally {
    clearTimeout(timer);
  }
}

async function captureStatus(): Promise<SetupFacts["capture"]> {
  if (activeProvider() === "simulated") return "simulated";
  try {
    const fleet = await fleetHealth();
    const healthy = fleet.instances.filter((i) => i.reachable && i.healthy);
    if (!healthy.length) return "unreachable";
    return healthy.some((i) => !i.connecting && i.free > 0) ? "ready" : "busy";
  } catch {
    return "unreachable";
  }
}

export async function loadSetupFacts(ctx: SessionCtx): Promise<SetupFacts> {
  const [storage, capture] = await Promise.all([setupStorage(ctx), captureStatus()]);
  // This is optional and deliberately not a completion gate. Never return tokens.
  const connection = storage.database === "ready"
    ? await getCalendarConnection(ctx.userId).catch(() => null)
    : null;
  const ai = activeAiProvider();
  return {
    ...storage,
    capture,
    namedAdmin: authConfigured() && Boolean(ctx.userId) && ctx.userId !== "system" && ctx.role === "admin",
    suiteSignIn: codefoxConfigured(),
    ai,
    aiUrl: ai === "admin" ? adminUsageUrl(process.env) : null,
    calendarConnected: Boolean(connection),
    membershipUrl: currentExternalDirectory()?.adminUrl ?? null,
  };
}
