/**
 * When a briefing is made (B4): before a meeting, and when someone asks.
 *
 * - **Before a meeting,** with Fennec paired: every few minutes the lane asks Fennec, for the companies the
 *   organisation's client spaces are linked to, which meetings start within the lead time (`leadMinutes`, 60 until an
 *   admin sets another). Fennec answers from the invites its people's synced calendars already put on its contacts'
 *   timelines (`library.meetings.upcoming`), so nobody switches anything on: a fresh install with Fennec paired briefs
 *   its paired clients before their meetings. Each meeting is briefed once at each start time it has, so a moved
 *   meeting is briefed again on the same page.
 * - **On demand,** from a client space's "Brief me" or MCP's `client_briefing`: the next meeting Fennec knows within a
 *   week, when there is one, else the space's standing briefing. Someone who may edit the space's pages asks (it
 *   starts a run that writes there); the brain writes it as itself, where it may. Any reader opens the live view.
 * - Without Fennec, nothing is briefed before a meeting (nothing here knows of one), and on demand still works.
 */
import { createHash } from "node:crypto";
import { and, eq, isNotNull } from "drizzle-orm";
import type { FennecUpcomingAnswer } from "@codefox/shared/contracts/library-fennec.ts";
import { LIBRARY_UPCOMING_MAX_COMPANIES } from "@codefox/shared/contracts/library-fennec.ts";
import { env, fennecPeer } from "@/lib/config/env";
import type { Db } from "@/lib/db/client";
import { spaces, spaceTypes } from "@/lib/db/schema";
import { upcomingMeetings, type Looked } from "@/lib/integrations/fennec/lookup";
import { canEditPages, getSpace, type Viewer } from "@/lib/spaces/access";
import { companyType, forOneParty } from "@/lib/spaces/types";
import { briefOptions, orgSwitch, whyOff } from "../settings";
import type { BriefMeeting } from "./assemble";
import { briefSpace, type BriefDeps, type BriefOutcome } from "./write";

export interface UpcomingDeps extends BriefDeps {
  /** A caller's own key for its ask (MCP's idempotency key): one run per key, so a retry gets the same briefing. */
  askKey?: string;
  /** Fennec's answer to which meetings are coming up; a test passes its own. */
  upcoming?: (organisationId: string, companyIds: string[], from: Date, to: Date) => Promise<Looked<FennecUpcomingAnswer>>;
}

/** How far ahead "Brief me" looks for the meeting it is for. */
export const ASK_AHEAD_MS = 7 * 24 * 60 * 60_000;

const meetingOf = (m: FennecUpcomingAnswer["meetings"][number]): BriefMeeting => ({ id: `fennec-${m.id}`, title: m.title, start: new Date(m.start), end: m.end ? new Date(m.end) : null, people: m.people });

const paired = (deps: UpcomingDeps) => !!deps.upcoming || !!fennecPeer(deps.env ?? env());

/** The organisation's client spaces linked to a Fennec company, by company, where briefings run. */
async function linkedSpaces(db: Db, organisationId: string, deps: UpcomingDeps): Promise<Map<string, string[]>> {
  const type = await companyType(db, organisationId);
  const out = new Map<string, string[]>();
  if (!type) return out;
  const rows = await db
    .select({ id: spaces.id, companyId: spaces.linkedRecordId })
    .from(spaces)
    .where(and(eq(spaces.organisationId, organisationId), eq(spaces.typeId, type.id), isNotNull(spaces.linkedRecordId)));
  for (const r of rows) {
    if (await whyOff(db, organisationId, "brief", r.id, deps.env)) continue;
    out.set(r.companyId!, [...(out.get(r.companyId!) ?? []), r.id]);
  }
  return out;
}

/**
 * The lane's check, every few minutes: each organisation with briefings on, each meeting starting within its lead time
 * with a company one of its client spaces is linked to, briefed in that space.
 */
export async function sweepBriefings(db: Db, deps: UpcomingDeps = {}): Promise<{ made: number; skipped: number }> {
  const tally = { made: 0, skipped: 0 };
  if (!paired(deps)) return tally;
  const now = deps.now ?? new Date();
  const ask = deps.upcoming ?? ((org, ids, from, to) => upcomingMeetings(org, ids, from, to));
  // Only an organisation with a space linked to a Fennec company can have a meeting to brief: found in one query, so
  // the sweep costs nothing per organisation that has none (a hosted box holds many).
  const withClients = await db
    .selectDistinct({ id: spaces.organisationId })
    .from(spaces)
    .innerJoin(spaceTypes, and(eq(spaceTypes.organisationId, spaces.organisationId), eq(spaceTypes.id, spaces.typeId)))
    .where(and(isNotNull(spaces.linkedRecordId), eq(spaceTypes.linkApp, "fennec"), eq(spaceTypes.linkRecordType, "company")));
  for (const org of withClients) {
    if (await whyOff(db, org.id, "brief", null, deps.env)) continue;
    const bySpace = await linkedSpaces(db, org.id, deps);
    if (!bySpace.size) continue;
    const lead = briefOptions((await orgSwitch(db, org.id, "brief")).options).leadMinutes;
    const ids = [...bySpace.keys()];
    for (let i = 0; i < ids.length; i += LIBRARY_UPCOMING_MAX_COMPANIES) {
      const got = await ask(org.id, ids.slice(i, i + LIBRARY_UPCOMING_MAX_COMPANIES), now, new Date(now.getTime() + lead * 60_000));
      if (!got.ok) break;
      for (const m of got.answer.meetings) {
        const meeting = meetingOf(m);
        for (const spaceId of bySpace.get(m.companyId) ?? []) {
          const done = await briefSpace(db, { organisationId: org.id, spaceId, meeting, slot: `meeting:${spaceId}:${meeting.id}:${meeting.start.toISOString()}` }, { ...deps, now });
          if (done.status === "made") tally.made++;
          else tally.skipped++;
        }
      }
    }
  }
  return tally;
}

/** The next meeting Fennec knows with the space's company within a week, or null (no Fennec, no company, none). */
export async function nextMeeting(db: Db, organisationId: string, companyId: string | null, deps: UpcomingDeps = {}): Promise<BriefMeeting | null> {
  if (!companyId || !paired(deps)) return null;
  const now = deps.now ?? new Date();
  const got = await (deps.upcoming ?? upcomingMeetings)(organisationId, [companyId], now, new Date(now.getTime() + ASK_AHEAD_MS));
  const first = got.ok ? got.answer.meetings.find((m) => m.companyId === companyId) : undefined;
  return first ? meetingOf(first) : null;
}

export type AskOutcome = BriefOutcome | { status: "refused"; why: "not-found" | "not-a-client-space" | "forbidden"; words: string };

export const ASK_EDITORS_WORDS = "Only the people who may edit this space ask the brain for its briefing, since it writes a page here. Its live briefing shows you what you may see.";

/**
 * Someone who may edit a client space asks for its briefing: the brain writes it as itself (once a minute at most for
 * one space and meeting), for the next meeting when one is in sight. A reader of the space opens the live view instead.
 */
export async function briefNow(db: Db, asker: Viewer, spaceRef: string, deps: UpcomingDeps = {}): Promise<AskOutcome & { meeting?: BriefMeeting | null }> {
  const space = await getSpace(db, asker, { id: spaceRef });
  if (!space) return { status: "refused", why: "not-found", words: "There is no space by that id that you can open." };
  if (!forOneParty(space)) return { status: "refused", why: "not-a-client-space", words: "Briefings are for a space whose type is for one outside party (Settings, Space types)." };
  if (!canEditPages(space)) return { status: "refused", why: "forbidden", words: ASK_EDITORS_WORDS };
  const now = deps.now ?? new Date();
  const meeting = await nextMeeting(db, asker.organisationId, space.fennecCompanyId, deps);
  // A caller's key, or the minute: someone pressing the button twice gets the one briefing.
  const once = deps.askKey ? createHash("sha256").update(`${asker.id}\n${deps.askKey}`).digest("hex").slice(0, 40) : String(Math.floor(now.getTime() / 60_000));
  const done = await briefSpace(db, { organisationId: asker.organisationId, spaceId: space.id, meeting, slot: `ask:${space.id}:${meeting?.id ?? "latest"}:${once}` }, { ...deps, now });
  return { ...done, meeting };
}
