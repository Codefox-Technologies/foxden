import { askPeer, suiteCall } from "@codefox/shared/suite/call.ts";
import { contactWorthKnowing, contactsOfMeeting } from "@codefox/shared/suite/fennec-messages.ts";
import {
  ARCTIC_PEOPLE_MAX_EMAILS,
  fennecRecordPath,
  type ArcticPerson,
} from "@codefox/shared/contracts/arctic-fennec.ts";
import type { Peer } from "@codefox/shared/contracts/peer.ts";
import type { SessionCtx } from "./auth";
import { crmDestination, crmPostsToFennec } from "./crm-notify";
import { playgroundOn } from "./playground";
import { visibleOutsiders } from "./search";

/**
 * Asked by this server, never by the browser, and only while the CRM webhook is Fennec's; never on the
 * playground. Only about outside people on meetings the viewer can already see, and in the viewer's own name:
 * an answer is remembered for that viewer alone, never shown to another. Fresh for a minute, kept for ten when
 * Fennec does not answer, in memory only. For showing, never for deciding who may see something.
 */

/** Client-safe: names, words and a link to this install's own Fennec. */
export interface FennecPersonView {
  company: string | null;
  /** Fennec's own word ("Opportunity", "Lead", "Contact"). */
  kind: string;
  open: boolean;
  /** Null for a lead or a contact. */
  deal: string | null;
  stage: string | null;
  owner: string | null;
  /** Built here from this install's Fennec origin and the record's kind and id. */
  url: string;
}

const FRESH_MS = 60_000;
/** An older answer is not shown. */
const KEEP_MS = 10 * 60_000;
const ASK_BUDGET_MS = 1_500;
const MAX_REMEMBERED = 5_000;
export const FENNEC_PEOPLE_MAX = 100;

interface Remembered {
  /** Null: nobody on the address, or not answered yet. */
  person: ArcticPerson | null;
  askedAt: number;
  /** 0 while it never has. */
  answeredAt: number;
}

/** Both maps are keyed by viewer and address. On globalThis: Next bundles route handlers separately. */
const state = ((globalThis as unknown as { __arcticFennecPeople?: { known: Map<string, Remembered>; asking: Map<string, Promise<void>> } })
  .__arcticFennecPeople ??= { known: new Map(), asking: new Map() });

/** Null while the CRM bridge is off or posts elsewhere. */
export function fennecPeoplePeer(): Peer | null {
  if (playgroundOn()) return null;
  const origin = crmPostsToFennec();
  const secret = crmDestination()?.secret;
  return origin && secret ? { origin, secret } : null;
}

const keyOf = (reader: string, email: string) => `${reader}\n${email}`;

function remember(key: string, entry: Remembered): void {
  // Re-inserted so the least recently asked is first, which is what is dropped when full.
  state.known.delete(key);
  state.known.set(key, entry);
  while (state.known.size > MAX_REMEMBERED) {
    const oldest = state.known.keys().next().value;
    if (oldest === undefined) break;
    state.known.delete(oldest);
  }
}

async function askFennec(peer: Peer, reader: string, emails: string[], now: () => number, fetchImpl?: typeof fetch): Promise<void> {
  const answer = await askPeer(contactsOfMeeting, { reader, emails }, { from: "recall", to: "fennec", peer, timeoutMs: ASK_BUDGET_MS, fetchImpl });
  const at = now();
  if (!answer.ok) {
    // The last good answer stays, and the address is not asked about again for a minute.
    for (const email of emails) {
      const key = keyOf(reader, email);
      const before = state.known.get(key);
      remember(key, { person: before?.person ?? null, askedAt: at, answeredAt: before?.answeredAt ?? 0 });
    }
    return;
  }
  const byEmail = new Map(answer.data.people.map((p) => [p.email, p]));
  for (const email of emails) remember(keyOf(reader, email), { person: byEmail.get(email) ?? null, askedAt: at, answeredAt: at });
}

/** Never throws. */
function refresh(peer: Peer, reader: string, emails: string[], now: () => number, fetchImpl?: typeof fetch): Promise<void> {
  const waits: Promise<void>[] = [];
  const fresh = emails.filter((email) => {
    const running = state.asking.get(keyOf(reader, email));
    if (running) waits.push(running);
    return !running;
  });
  for (let i = 0; i < fresh.length; i += ARCTIC_PEOPLE_MAX_EMAILS) {
    const page = fresh.slice(i, i + ARCTIC_PEOPLE_MAX_EMAILS);
    const ask = askFennec(peer, reader, page, now, fetchImpl)
      .catch(() => {})
      .finally(() => {
        for (const email of page) state.asking.delete(keyOf(reader, email));
      });
    for (const email of page) state.asking.set(keyOf(reader, email), ask);
    waits.push(ask);
  }
  return Promise.all(waits).then(() => {});
}

function view(origin: string, p: ArcticPerson): FennecPersonView {
  return {
    company: p.company,
    kind: p.record.label,
    open: p.record.kind === "deal",
    deal: p.dealTitle,
    stage: p.record.stage,
    owner: p.record.ownerName,
    url: `${origin.replace(/\/+$/, "")}${fennecRecordPath(p.record)}`,
  };
}

/**
 * The caller has already decided the viewer may ask about every address; a request handler calls {@link
 * fennecPeopleFor} instead. Lower case only.
 */
export async function fennecPeople(
  reader: string,
  emails: readonly string[],
  opts: { fetchImpl?: typeof fetch; now?: () => number } = {},
): Promise<Record<string, FennecPersonView>> {
  const peer = fennecPeoplePeer();
  if (!peer || !reader || emails.length === 0) return {};
  const now = opts.now ?? Date.now;
  const at = now();
  const cold: string[] = [];
  const stale: string[] = [];
  for (const email of new Set(emails)) {
    const known = state.known.get(keyOf(reader, email));
    if (known && at - known.askedAt < FRESH_MS) continue;
    if (known && at - known.answeredAt < KEEP_MS) stale.push(email);
    else cold.push(email);
  }
  if (stale.length) void refresh(peer, reader, stale, now, opts.fetchImpl);
  if (cold.length) await refresh(peer, reader, cold, now, opts.fetchImpl);
  const out: Record<string, FennecPersonView> = {};
  for (const email of new Set(emails)) {
    const known = state.known.get(keyOf(reader, email));
    if (known?.person && now() - known.answeredAt < KEEP_MS) out[email] = view(peer.origin, known.person);
  }
  return out;
}

/** For a viewer who may open that meeting. */
export async function fennecCompanyIds(reader: string, outsiders: readonly string[], opts: { fetchImpl?: typeof fetch } = {}): Promise<string[]> {
  const viewer = reader.trim().toLowerCase();
  const emails = outsiders.map((e) => e.trim().toLowerCase()).slice(0, FENNEC_PEOPLE_MAX);
  await fennecPeople(viewer, emails, opts);
  return [...new Set(emails.flatMap((email) => state.known.get(keyOf(viewer, email))?.person?.companyId ?? []))];
}

/**
 * Only people from outside on meetings this viewer can see are asked about, so nothing is said about a
 * colleague or an address the viewer merely typed. Empty while Fennec is not paired.
 */
export async function fennecPeopleFor(ctx: SessionCtx, emails: readonly unknown[]): Promise<Record<string, FennecPersonView>> {
  return fennecPeople(ctx.email.trim().toLowerCase(), await askable(ctx, emails));
}

/** None while Fennec is not paired. */
async function askable(ctx: SessionCtx, emails: readonly unknown[]): Promise<string[]> {
  if (!fennecPeoplePeer()) return [];
  const asked = [...new Set(emails.filter((e): e is string => typeof e === "string").map((e) => e.trim().toLowerCase()))]
    .filter((e) => e.includes("@") && e.length <= 254)
    .slice(0, FENNEC_PEOPLE_MAX);
  return asked.length ? visibleOutsiders(ctx, asked) : [];
}

/** Longer than for who somebody is: Fennec may ask Arctic back before it answers. */
const KNOW_BUDGET_MS = 5_000;
const KNOW_MAX = 10;

/**
 * Keyed by the record's page. For the same people and in the same name as {@link fennecPeopleFor}, asked each
 * time and kept nowhere. Empty when Fennec does not answer.
 */
export async function worthKnowingFor(ctx: SessionCtx, emails: readonly unknown[], fetchImpl?: typeof fetch): Promise<Record<string, string[]>> {
  const peer = fennecPeoplePeer();
  const reader = ctx.email.trim().toLowerCase();
  const people = await askable(ctx, emails);
  if (!peer || !people.length) return {};
  await fennecPeople(reader, people, { fetchImpl });
  const pages = new Map<string, string>();
  for (const email of people) {
    const person = state.known.get(keyOf(reader, email))?.person;
    if (person && pages.size < KNOW_MAX) pages.set(person.contactId, view(peer.origin, person).url);
  }
  if (!pages.size) return {};
  const said = await suiteCall(contactWorthKnowing, { reader, contactIds: [...pages.keys()] }, { from: "recall", to: "fennec", peer, timeoutMs: KNOW_BUDGET_MS, fetchImpl });
  const out: Record<string, string[]> = {};
  for (const record of said.ok ? said.data.records : []) {
    for (const id of record.contactIds) if (pages.has(id)) out[pages.get(id)!] = record.lines;
  }
  return out;
}

/** Tests only. */
export function forgetFennecPeople(): void {
  state.known.clear();
  state.asking.clear();
}
