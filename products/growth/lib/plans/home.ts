import type { User } from "@/lib/auth/session";
import type { DbOrTx } from "@/lib/db/client";
import { dealsState } from "@/lib/revenue/deals";
import { mayReadRevenue } from "@/lib/revenue/revenue";
import { listPlansItems, type PlanItem } from "./items";
import { listPlans, type Plan } from "./plans";
import { daysBetween, planGoalFaces, readPlanResults, todayIn, type PlanGoal } from "./results";

export const HOME_CAMPAIGNS = 6;
/** No more than the library draws places for. */
const FACES = 40;

export interface HomeCampaign {
  plan: Plan;
  goal: PlanGoal | null;
  faces: Array<{ id: string; name: string }>;
  /** "87 days left", "Starts 3 January"; null for one with no days. */
  days: string | null;
  gone: PlanItem[];
  next: PlanItem[];
}

const ENDS_LAST = "9999-12-31";

export function liveFirst<T extends Pick<Plan, "startsOn" | "endsOn">>(plans: readonly T[], today: string): T[] {
  const running = (p: T) => !p.startsOn || p.startsOn <= today;
  return plans
    .filter((p) => !p.endsOn || p.endsOn >= today)
    .sort((a, b) => Number(running(b)) - Number(running(a)) || (running(a) ? (a.endsOn ?? ENDS_LAST).localeCompare(b.endsOn ?? ENDS_LAST) : a.startsOn!.localeCompare(b.startsOn!)));
}

export function daysLeftWords(p: Pick<Plan, "startsOn" | "endsOn">, today: string): string | null {
  if (p.startsOn && p.startsOn > today) return `Starts ${new Date(`${p.startsOn}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "long", timeZone: "UTC" })}`;
  if (!p.endsOn) return null;
  const left = daysBetween(today, p.endsOn) + 1;
  return left <= 1 ? "Ends today" : `${left.toLocaleString("en-GB")} days left`;
}

/** A plan's things split at now. A draft, or one waiting for a person, has not gone, whatever day it carries. */
export function goneAndNext<T extends Pick<PlanItem, "at" | "state" | "exists">>(items: readonly T[], now: Date): { gone: T[]; next: T[] } {
  const here = items.filter((i) => i.exists);
  const unsent = (i: T) => i.state === "draft" || i.state === "waiting" || i.state === "scheduled";
  const gone = here.filter((i) => i.at && i.at <= now && !unsent(i)).sort((a, b) => a.at!.getTime() - b.at!.getTime());
  const rank = (i: T) => (i.at && i.at > now ? 0 : i.state === "waiting" ? 1 : 2);
  const next = here
    .filter((i) => (i.at && i.at > now) || (unsent(i) && !gone.includes(i)))
    .sort((a, b) => rank(a) - rank(b) || (a.at?.getTime() ?? 0) - (b.at?.getTime() ?? 0));
  return { gone, next };
}

export async function homeCampaigns(dbx: DbOrTx, viewer: User, now: Date): Promise<{ shown: HomeCampaign[]; more: number }> {
  const plans = await listPlans(dbx);
  if (!plans.length) return { shown: [], more: 0 };
  const [state, money] = await Promise.all([dealsState(dbx), mayReadRevenue(dbx, viewer)]);
  const timeZone = state.timeZone ?? "UTC";
  const today = todayIn(now, timeZone);
  const live = liveFirst(plans, today);
  const top = live.slice(0, HOME_CAMPAIGNS);
  const items = await listPlansItems(dbx, top.map((p) => p.id));
  const shown = await Promise.all(
    top.map(async (plan, i): Promise<HomeCampaign> => {
      const goal = plan.goalKind === "none" ? null : (await readPlanResults(dbx, plan, { money: money && (plan.goalKind === "deals" || plan.goalKind === "revenue"), now, timeZone })).goal;
      const faces = i === 0 && (plan.goalKind === "signups" || plan.goalKind === "visits") && plan.goalTarget! <= FACES ? await planGoalFaces(dbx, plan, plan.goalKind, FACES) : [];
      return { plan, goal, faces, days: daysLeftWords(plan, today), ...goneAndNext(items.get(plan.id) ?? [], now) };
    }),
  );
  return { shown, more: live.length - shown.length };
}
