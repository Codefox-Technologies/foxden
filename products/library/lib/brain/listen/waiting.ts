/**
 * A waiting call explains itself (H3): for each reason calls wait, how many, what they wait for, what
 * would place them (the setting, the missing space, the pairing) and when they will be forgotten. The Brain screen's
 * call notes card and `describe_brain` read the same answer, for an admin.
 *
 * Names only what the admin may already see: a company Fennec named (a company is not a call), a space by its name
 * only where they can open it (else it is counted). Never a call's title or its people.
 */
import { and, eq, sql } from "drizzle-orm";
import type { Db } from "@/lib/db/client";
import { brainCalls } from "@/lib/db/schema";
import { getSpace, type Viewer } from "@/lib/spaces/access";
import { listenOptions, orgSwitch, type BrainWords } from "../settings";
import { CAPE_CALLS_LIKE, CAPE_WORDS } from "./cape";
import { SPACES_PER_DAY } from "./company-space";

/** What would place a waiting call, as something a person or an agent can act on. */
export interface WaitingFix {
  /** The setting to change: Settings, Brain, call notes (or `set_brain`). */
  setting: "unmatchedSpaceId" | "makeSpaces" | "on" | "identity_id" | null;
  /** The product to pair. */
  pair: "fennec" | null;
  /** Companies Fennec named that have no space here: make a space linked to one. */
  companies: Array<{ id: string; name: string; calls: number }>;
  /** Spaces the brain may not file in; `name` null where the viewer cannot open it (it is counted, not named). */
  spaces: Array<{ id: string; name: string | null; slug: string | null; calls: number }>;
}

export interface WaitingReason {
  reason: string;
  count: number;
  waitsFor: string;
  wouldPlace: string;
  fix: WaitingFix;
  /** The soonest and the latest a call waiting for this reason is forgotten. */
  forgetFrom: Date | null;
  forgetUntil: Date | null;
}

const MAX_ROWS = 5_000;

/**
 * Two counts Settings, Brain says before an admin changes which calls arrive or where calls with no company go (read
 * only): the calls waiting with no company that were shared with the whole organisation, which a space for calls
 * with no company would take, and the Arctic calls held that were not shared, which going back to shared calls only
 * forgets (./changed.ts `forgetNotShared`; a phone call from Cape is never one of them).
 */
export async function callCounts(db: Db, organisationId: string): Promise<{ noCompanyShared: number; notShared: number }> {
  const [row] = await db
    .select({
      noCompanyShared: sql<number>`count(*) filter (where ${brainCalls.status} = 'waiting' and ${brainCalls.waitingFor} = 'no-client' and ${brainCalls.shared})::int`,
      notShared: sql<number>`count(*) filter (where not ${brainCalls.shared} and ${brainCalls.status} <> 'withdrawn' and ${brainCalls.meetingId} not like ${CAPE_CALLS_LIKE})::int`,
    })
    .from(brainCalls)
    .where(eq(brainCalls.organisationId, organisationId));
  return { noCompanyShared: row?.noCompanyShared ?? 0, notShared: row?.notShared ?? 0 };
}

/** The reasons, most calls first. */
export async function waitingReasons(db: Db, viewer: Viewer, words: BrainWords): Promise<WaitingReason[]> {
  const rows = await db
    .select({ why: brainCalls.waitingFor, on: brainCalls.waitingOn, forgetAt: brainCalls.forgetAt })
    .from(brainCalls)
    .where(and(eq(brainCalls.organisationId, viewer.organisationId), eq(brainCalls.status, "waiting")))
    .limit(MAX_ROWS);
  if (!rows.length) return [];
  const listen = listenOptions((await orgSwitch(db, viewer.organisationId, "listen")).options);
  const unmatchedSet = !!listen.unmatchedSpaceId;
  const by = new Map<string, typeof rows>();
  for (const r of rows) by.set(r.why ?? "filing", [...(by.get(r.why ?? "filing") ?? []), r]);
  const out: WaitingReason[] = [];
  for (const [reason, calls] of by) {
    const companies = new Map<string, { id: string; name: string; calls: number }>();
    const spaceCalls = new Map<string, number>();
    for (const c of calls) {
      for (const co of c.on?.companies ?? []) companies.set(co.id, { id: co.id, name: co.name, calls: (companies.get(co.id)?.calls ?? 0) + 1 });
      for (const id of c.on?.spaces ?? []) spaceCalls.set(id, (spaceCalls.get(id) ?? 0) + 1);
    }
    const spaces: WaitingFix["spaces"] = [];
    for (const [id, n] of spaceCalls) {
      const seen = await getSpace(db, viewer, { id });
      spaces.push({ id, name: seen?.name ?? null, slug: seen?.slug ?? null, calls: n });
    }
    const times = calls.map((c) => c.forgetAt?.getTime()).filter((t): t is number => typeof t === "number");
    const words2 = explain(reason, words, unmatchedSet, listen.makeSpaces, [...companies.values()].map((c) => c.name));
    out.push({
      reason,
      count: calls.length,
      ...words2,
      fix: { setting: words2.setting, pair: reason === "fennec" ? "fennec" : null, companies: [...companies.values()].sort((a, b) => b.calls - a.calls), spaces: spaces.sort((a, b) => b.calls - a.calls) },
      forgetFrom: times.length ? new Date(Math.min(...times)) : null,
      forgetUntil: times.length ? new Date(Math.max(...times)) : null,
    });
  }
  return out.sort((a, b) => b.count - a.count);
}

const MEMBER = "A manager of that space adding the brain's agent as a member who can edit (its settings, Members)";

const UNMATCHED = "or, for a call shared with the whole organisation, a space named for calls with no company (Settings, Brain, call notes)";

/** What switching on a space for a company with none would do for such a call (H3b). */
const MAKE = (w: BrainWords) => `switching on "A ${w.space} for a company with none" (Settings, Brain, call notes), which makes one for the company`;

function explain(reason: string, words: BrainWords, unmatchedSet: boolean, makeSpaces: boolean, companies: string[]): { waitsFor: string; wouldPlace: string; setting: WaitingFix["setting"] } {
  const orUnmatched = unmatchedSet ? "" : `, ${UNMATCHED}`;
  const named = companies.length ? `: ${companies.slice(0, 5).join(", ")}${companies.length > 5 ? ` and ${companies.length - 5} more` : ""}` : "";
  switch (reason) {
    case "filing":
      return { waitsFor: "Being filed now.", wouldPlace: "Nothing: it is filed within minutes.", setting: null };
    case "fennec":
      return { waitsFor: "Fennec is not paired, so nobody can say whose call it is.", wouldPlace: "Pairing Fennec with this Vulpes (LIBRARY_FENNEC_SECRET on both sides): it is asked again every six hours.", setting: null };
    case "fennec-unreachable":
      return { waitsFor: "Fennec did not answer.", wouldPlace: "Fennec answering: it is asked again within the hour.", setting: null };
    case "no-client":
      return { waitsFor: "Nobody on the call is someone Fennec files under a company, or nobody from outside was on it.", wouldPlace: `Fennec knowing someone on it (it is asked again every six hours)${orUnmatched}.`, setting: unmatchedSet ? null : "unmatchedSpaceId" };
    case "no-client-space":
      return makeSpaces
        ? { waitsFor: `The company Fennec named has no ${words.space} here yet${named}.`, wouldPlace: `Its next try, within six hours, which makes one for the company, or a ${words.space} linked to it.`, setting: null }
        : { waitsFor: `The company Fennec named has no ${words.space} here yet${named}.`, wouldPlace: `A ${words.space} linked to that company, or ${MAKE(words)}${orUnmatched}.`, setting: "makeSpaces" };
    // The brain was to give the company a space and could not (H3b, ./company-space.ts): nothing was made or linked.
    case "new-space-narrowed":
      return { waitsFor: `A new ${words.space} starts so that only some people can open it, and the brain's agent is not one of them, so none was made for the company${named}.`, wouldPlace: `A manager letting everyone in the organisation open a new ${words.space} (Settings, Space types), or a ${words.space} linked to that company with the brain's agent as a member.`, setting: null };
    case "new-space-read-only":
      return { waitsFor: `The type of a ${words.space} lets AI only read, so none was made for the company${named}.`, wouldPlace: "A manager letting agents suggest or write in that space type (Settings, Space types): it is tried again within six hours.", setting: null };
    case "new-space-no-right":
      return { waitsFor: `The brain's agent could read a new ${words.space} but neither write nor suggest there, so none was made for the company${named}.`, wouldPlace: "A manager letting agents write in that space type (Settings, Space types): it is tried again within six hours.", setting: null };
    case "no-type":
      return { waitsFor: `No space type here is linked to Fennec companies, so no space can be made for the company${named}.`, wouldPlace: "A manager linking a space type to Fennec companies (Settings, Space types): it is tried again within six hours.", setting: null };
    case "ambiguous":
      return { waitsFor: `More than one ${words.space} is named like the company${named}, and none is linked to it, so none was made.`, wouldPlace: "A manager linking one of them to the company (Settings, Fennec): it is filed there within the hour.", setting: null };
    case "unlinked-since":
      return { waitsFor: `The brain made a ${words.space} for the company once${named}, and it is no longer linked to it: the brain never makes a second.`, wouldPlace: `A person linking a ${words.space} to the company (its settings): it is filed there within the hour.`, setting: null };
    case "person-unlinked":
      return { waitsFor: `A person unlinked a ${words.space} from the company${named}, so the brain makes none for it.`, wouldPlace: `A person linking a ${words.space} to the company, or making one for it (Settings, Fennec): it is filed there within the hour.`, setting: null };
    case "space-cap":
      return { waitsFor: `The brain made ${SPACES_PER_DAY} spaces for companies in the last day, the most it makes in one.`, wouldPlace: "Its next try, within six hours, once the day's count allows.", setting: null };
    case "no-manager":
      return { waitsFor: `Nobody active can manage a new ${words.space}: nobody is chosen under Settings, Fennec, and there is no active manager.`, wouldPlace: "A manager choosing who manages new spaces (Settings, Fennec): it is tried again within six hours.", setting: null };
    case "ended":
      return { waitsFor: `Fennec merged or deleted the company${named}, so no space is made for it.`, wouldPlace: "Fennec filing the people on it under another company: it is asked again every six hours.", setting: null };
    case "narrowed":
      return { waitsFor: "Its space is narrowed to some people, and the brain's agent is not one of them.", wouldPlace: "A manager of that space adding the brain's agent as a member.", setting: null };
    case "space-off":
      return { waitsFor: "Its space's managers switched call notes off there.", wouldPlace: "Its managers switching call notes on in that space's settings.", setting: null };
    case "read-only":
      return { waitsFor: "Its space's type lets AI only read.", wouldPlace: "A manager letting agents suggest or write in that space type (Settings, Space types).", setting: null };
    // The brain cannot file in its space (./may-file.ts), or, before that check, the write path refused it.
    case "no-right":
      return { waitsFor: "The brain's agent can read its space but may neither write nor suggest there.", wouldPlace: `${MEMBER}, or letting readers suggest there: it is tried again within six hours.`, setting: null };
    case "forbidden":
      return { waitsFor: "The brain's agent may not write in its space.", wouldPlace: `${MEMBER}: it is tried again within six hours.`, setting: null };
    case "identity":
      return { waitsFor: "No agent for the brain to act as yet.", wouldPlace: "Naming the agent the brain acts as (Settings, Brain): every waiting call is asked about again then.", setting: "identity_id" };
    // A phone call from Cape (H14, ./cape.ts): read from Cape before it is filed.
    case "cape":
      return { waitsFor: "Vulpes is not paired with Cape, so the phone call's notes cannot be read.", wouldPlace: "Pairing Cape with this Vulpes (LIBRARY_CAPE_SECRET on both sides, and Cape's address): it is asked again within the hour.", setting: null };
    case "cape-unreachable":
      return { waitsFor: CAPE_WORDS.unreachable, wouldPlace: "Cape answering: it is asked again within the hour.", setting: null };
    case "cape-refused":
      return { waitsFor: CAPE_WORDS.refused, wouldPlace: "The same LIBRARY_CAPE_SECRET on both boxes (foxden link set writes it): it is asked again within the hour.", setting: null };
    case "cape-unreadable":
      return { waitsFor: CAPE_WORDS.unreadable, wouldPlace: "Updating Cape and Vulpes to the same release: it is asked again within the hour.", setting: null };
    case "cape-writing":
      return { waitsFor: "Cape is still writing the phone call's notes (the agent's wrap-up, or the summary of its recording).", wouldPlace: "Nothing: it is asked again within the hour, and filed once they are written.", setting: null };
    case "cape-empty":
      return { waitsFor: "Cape has nothing written about the phone call (no note from the agent, no summary or follow-up): an outbound call nobody answered, say, or a missed one.", wouldPlace: "A note or a summary written in Cape: it is asked again once a day, within its days.", setting: null };
    case "arctic-empty":
      return { waitsFor: "Arctic has written nothing about the meeting yet (no summary, decisions, action items, topics or notes), as when its AI is off.", wouldPlace: "A summary or notes written in Arctic: it is asked again once a day, within its days.", setting: null };
    case "ended-before-on":
      return { waitsFor: "The phone call ended while its client space's managers had moments switched off there, so it is not filed there.", wouldPlace: "Nothing: a call that ends while moments are on there is filed. It is forgotten after its days.", setting: null };
    case "moment-off":
      return { waitsFor: `"Phone calls filed" was switched off.`, wouldPlace: "A manager switching it on again (Settings, Brain, Moments): it is asked again every six hours, within its days.", setting: null };
    case "switched-off":
      return { waitsFor: "Call notes were switched off.", wouldPlace: "Switching call notes on (Settings, Brain): every waiting call is asked about again then.", setting: "on" };
    default:
      return { waitsFor: `Its last try did not file it (${reason}).`, wouldPlace: "Its next try, within six hours.", setting: null };
  }
}
