import type { CrmWriteLayer } from "../server";
import { filterBound, type WriteCaller } from "./kit";
import { eq } from "drizzle-orm";
import { db } from "@/db/client";
import { users } from "@/db/schema";
import { listActivity } from "@/modules/activities/service";
import { offerMeeting } from "@/modules/integrations/arctic/booking";
import { listApiKeys } from "@/modules/mcp-keys/service";
import { outboundCalls } from "@/modules/reporting/outbound-calls";
import { outreachActivity } from "@/modules/reporting/outreach";
import { overviewDrill } from "@/modules/reporting/overview-drill";
import { callRhythm, leadFlow, periodComparison, pipelineFlow, previousWindow } from "@/modules/reporting/period-views";
import { salesOverview } from "@/modules/reporting/sales-overview";
import { myWeek, reportWindow } from "@/modules/reporting/service";
import { callTargetProgress, listMeasureTargets, measureTargetProgress } from "@/modules/targets/service";

export function ownBindings({ actorUserId, isAdmin, team, whose }: WriteCaller) {
  return {
    myWeek: () => myWeek(db, actorUserId),
    getBookingLink: async (record) => {
      const [me] = await db.select({ email: users.email }).from(users).where(eq(users.id, actorUserId)).limit(1);
      return me ? offerMeeting(db, me, record) : null;
    },
    // The meetings come with the stretch before, and all of it for the meetings to sit, which may run past
    // today.
    salesOverview: async (input) => {
      const ownerId = await whose(input.ownerId);
      if (input.drill) return overviewDrill(db,{...input,...reportWindow(input),metric:input.drill,ownerId});
      const window = reportWindow(input);
      return salesOverview(db, { ...window, previous: previousWindow(window, "custom", new Date()), meetingPrevious: previousWindow(window, "custom", window.to), ownerId, mode: input.mode });
    },
    outreachActivity: async (input) => {
      const scope = { ...reportWindow(input), ownerId: await whose(input.ownerId) };
      const [calls, outreach] = await Promise.all([outboundCalls(db, scope), outreachActivity(db, scope)]);
      return { period: { from: scope.from.toISOString(), to: scope.to.toISOString() }, ownerId: scope.ownerId ?? null, calls, ...outreach };
    },
    // An admin's or a manager's team and every rep with a target (or the one asked for), a member's own. One
    // progress read per scope.
    callTargetProgress: async (input) => {
      const scopes = !(await team()) ? [actorUserId] : input.ownerId ? [input.ownerId]
        : [...new Set([null, ...(await listMeasureTargets(db)).map((t) => t.ownerId)])];
      return {
        targets: await Promise.all(
          scopes.map(async (ownerId) => ({ ...(await callTargetProgress(db, { ownerId })), measures: await measureTargetProgress(db, { ownerId }) })),
        ),
      };
    },
    // The stretch before is as many working days as the dates hold, cut to the time that has passed.
    periodReport: async (input) => {
      const window = reportWindow(input);
      const scope = { ...window, ownerId: await whose(input.ownerId) };
      if (input.view === "comparison") return periodComparison(db, { ...scope, previous: previousWindow(window, "custom", new Date()) });
      if (input.view === "pipeline_flow") return pipelineFlow(db, scope).then((pipelines) => ({ pipelines }));
      if (input.view === "lead_flow") return leadFlow(db, scope);
      return callRhythm(db, scope);
    },

    listActivity: (input) =>
      listActivity(db, {
        scope: input.scope === "team" && isAdmin ? "team" : "mine",
        currentUserId: actorUserId,
        filters: {
          action: input.action,
          entityType: input.entityType,
          actorUserId: input.actorUserId,
          from: input.from ? filterBound(input.from, "start") : undefined,
          to: input.to ? filterBound(input.to, "end") : undefined,
        },
        limit: input.limit,
        offset: input.offset,
      }),
    listMyMcpKeys: () => listApiKeys(db, actorUserId),
  } satisfies Partial<CrmWriteLayer>;
}

