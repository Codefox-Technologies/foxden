import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod/v3";
import { db } from "@/lib/db/client";
import { numbers } from "@/lib/db/schema/scope";
import { prompts, numberPrompts } from "@/lib/db/schema/prompts";
import { driverConfig } from "@/lib/driver/config";
import { validateNumberRouting, type MenuTemplate } from "@/lib/engine/plan/menu";
import { newId } from "@/lib/ids";
import { countryOf } from "@/lib/outbound/number";
import { clientFor } from "@/lib/provider";
import { logAccess } from "./access-log";
import { json, PATH_ID } from "./http";

export const copyFromId = z.string().regex(PATH_ID).optional()
  .describe("Copy name, greeting, menu, prompts and recording settings from this same-client line when connecting a new number. AI stays off.");

export async function copySources(tenantId: string) {
  const sources = await db.select({ id: numbers.id, clientId: numbers.clientId, label: numbers.label, e164: numbers.e164,
    recording: numbers.recordCalls }).from(numbers).where(eq(numbers.tenantId, tenantId)).orderBy(numbers.createdAt);
  return sources.map(n => ({ ...n, country: countryOf(n.e164) }));
}

type Connection = { status: "attached" | "already"; detail: Record<string, unknown>; extra?: Record<string, unknown> };
export async function connectLine(input: { tenantId: string; userId: string; req: Request; e164: string; driver: "twilio" | "telnyx";
  clientId?: string; copyFromId?: string }, apply: () => Promise<Response | Connection>) {
  const { tenantId, userId, req, e164, driver, copyFromId } = input;
  // The provider page decides which accounts may be prepared. A standby
  // account can be prepared without changing which provider takes calls.
  const selected = driverConfig().id;
  return db.transaction(async tx => {
    const [existing] = await tx.select().from(numbers).where(eq(numbers.e164, e164)).for("update");
    if (existing && driver !== selected && existing.driver === selected)
      return json({ code: "number_live_elsewhere", message: "This number is taking calls on the live provider. Choose another number." }, 409);
    if (existing && (existing.tenantId !== tenantId || copyFromId)) return json({ code: "number_already_exists" }, 409);
    const client = existing ?? await clientFor(tenantId, input.clientId);
    if ("code" in client) return json({ code: client.code, field: "clientId" }, 422);
    const { clientId } = client;
    const [source] = copyFromId ? await tx.select().from(numbers).where(and(eq(numbers.tenantId, tenantId),
      eq(numbers.clientId, clientId), eq(numbers.id, copyFromId))).for("share") : [];
    if (copyFromId && !source) return json({ code: "invalid_copy_source", field: "copyFromId" }, 422);
    const slots = source ? await tx.select().from(numberPrompts).where(eq(numberPrompts.numberId, source.id)).for("share") : [];
    if (source) {
      try { validateNumberRouting(source.menuTemplate as MenuTemplate, source.menuSettings); }
      catch { return json({ code: "invalid_copy_source" }, 422); }
      const ids = [...new Set(slots.map(s => s.promptId))];
      if (ids.length && (await tx.select().from(prompts).where(and(eq(prompts.tenantId, tenantId), inArray(prompts.id, ids))).for("share")).length !== ids.length)
        return json({ code: "invalid_copy_source" }, 422);
    }
    const result = await apply();
    if (result instanceof Response) return result;
    const numberId = existing?.id ?? newId("num");
    if (existing) await tx.update(numbers).set({ driver }).where(eq(numbers.id, numberId));
    else {
      await tx.insert(numbers).values({ id: numberId, e164, tenantId, clientId, driver,
        label: source?.label ?? (driver === "twilio" ? "Twilio " : "Telnyx ") + e164,
        ...(source && { greeting: source.greeting, menuTemplate: source.menuTemplate, menuSettings: source.menuSettings,
          closedMessage: source.closedMessage, noAgentsMessage: source.noAgentsMessage, timeoutMessage: source.timeoutMessage,
          recordCalls: source.recordCalls, callerIntro: source.callerIntro, aiEnabled: false }) });
      if (slots.length) await tx.insert(numberPrompts).values(slots.map(s => ({ ...s, numberId })));
    }
    await logAccess(tx, { userId, req, action: "admin.provider.number_attach", subject: "number:" + numberId,
      detail: { e164, status: result.status, ...result.detail, row: existing ? "updated" : "created", ...(copyFromId && { copyFromId }) } });
    return json({ status: result.status, e164, numberId, created: !existing, ...result.extra });
  });
}
