import "server-only";
import { eq } from "drizzle-orm";
import { originFor, SUITE_APPS } from "@codefox/shared/apps/registry.ts";
import type { EmailPreferences, PreferencesChange } from "@codefox/shared/notifications/email.ts";
import type { Notice } from "@codefox/shared/notifications/inbox.ts";
import type { InboxOp } from "@codefox/shared/notifications/inbox-http.ts";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import { inboxAsk } from "@codefox/shared/suite/admin-messages.ts";
import { env, feedSecretFor } from "@/config/env";
import { db } from "@/db/client";
import { appIdentities } from "@/db/schema";
import { grantsForIdentity } from "@/modules/grants/service";
import { conn, inbox } from "@/modules/notifications/service";
import { askProduct } from "@/modules/suite-ask";

/**
 * The suite's one inbox: every product's notices for one person, read from each product as it is asked and merged
 * here, never copied. Each product keeps its notices in its own `inbox_notices` (`@codefox/shared/notifications/inbox`)
 * and answers Admin through its suite door. Admin's own console
 * notices are one more source, read from its own table.
 *
 * **Who the person is in each product** is `app_identities` (written at each sign-in through Admin): a product the
 * person never signed in to has no row, so it has nothing for them and is not asked. A product that does not answer
 * in time is left out of this read, not an error: the bell draws what the rest said.
 *
 * Ids on the merged feed are `<app>:<id>` and topics `<app>:<topic>`, so a read, a clear or a choice goes back to the
 * product that owns it. Links are made absolute (the product's origin), since the bell may sit in another product.
 */

const ADMIN = "management";
const ASK_MS = 2_500;

const nameOf = (app: string) => SUITE_APPS.find((a) => a.id === app)?.name ?? app;

type Source = { app: string; user: string; origin: string; secret: string | null };

/**
 * Admin itself, then every product this person has signed in to, may still use and Admin can reach. A product they
 * have lost is not asked: its notices would tell them what happened in an app they may no longer open.
 */
async function sourcesFor(identityId: string): Promise<Source[]> {
  const e = env() as unknown as Record<string, string | undefined>;
  const own = (e.APP_ORIGIN ?? "").replace(/\/+$/, "");
  const [links, grants] = await Promise.all([
    db.select({ app: appIdentities.app, user: appIdentities.externalUserId }).from(appIdentities).where(eq(appIdentities.identityId, identityId)),
    grantsForIdentity(db, identityId),
  ]);
  const held = new Set<string>(grants.map((grant) => grant.app));
  const products: Source[] = [];
  for (const link of links) {
    if (link.app === ADMIN || !held.has(link.app)) continue;
    const origin = originFor(link.app as never, e);
    const secret = feedSecretFor(link.app);
    if (origin && secret) products.push({ app: link.app, user: link.user, origin: origin.replace(/\/+$/, ""), secret });
  }
  return [{ app: ADMIN, user: identityId, origin: own, secret: null }, ...products];
}

/** Asks one product; null when it is not there, too slow, or refuses. */
async function ask<T>(source: Source, op: InboxOp): Promise<T | null> {
  try {
    const { app, origin, secret } = source;
    const res = await askProduct({ app: app as AppId, origin, secret: secret! }, inboxAsk, op, ASK_MS);
    return res.ok ? ((await res.json()) as T) : null;
  } catch {
    return null;
  }
}

function absolute(source: Source, href: string | null): string | null {
  if (!href) return null;
  return source.origin ? `${source.origin}${href}` : href;
}

export type SuiteNotice = Notice & { app: string; appName: string };

function stamp(source: Source, notices: Notice[]): SuiteNotice[] {
  return notices.map((n) => ({ ...n, id: `${source.app}:${n.id}`, app: source.app, appName: nameOf(source.app), href: absolute(source, n.href) }));
}

/** Splits `<app>:<rest>` ids by app; ids with no app, or an app not among the sources, are dropped. */
function byApp(ids: readonly string[] | undefined, sources: Source[]): Map<Source, string[] | undefined> {
  if (!ids) return new Map(sources.map((s) => [s, undefined]));
  const out = new Map<Source, string[]>();
  for (const id of ids) {
    const at = id.indexOf(":");
    const source = sources.find((s) => s.app === id.slice(0, at));
    if (at > 0 && source) out.set(source, [...(out.get(source) ?? []), id.slice(at + 1)]);
  }
  return out;
}

interface SuiteListOptions {
  limit?: number;
  unreadOnly?: boolean;
  before?: { createdAt: string; id: string } | null;
}

/** One person's notices across the suite, newest first, and how many are unread in all. */
export async function suiteFeed(identityId: string, opts: SuiteListOptions = {}): Promise<{ data: SuiteNotice[]; unread: number }> {
  const limit = Math.min(Math.max(1, opts.limit ?? 30), 100);
  const before = opts.before ? { createdAt: opts.before.createdAt, id: opts.before.id.slice(opts.before.id.indexOf(":") + 1) } : null;
  const sources = await sourcesFor(identityId);
  const parts = await Promise.all(
    sources.map(async (source) => {
      if (source.app === ADMIN) {
        const [data, unread] = await Promise.all([inbox.list(conn(db), identityId, { limit, unreadOnly: opts.unreadOnly, before }), inbox.unread(conn(db), identityId)]);
        return { data: stamp(source, data), unread };
      }
      const answer = await ask<{ data: Notice[]; unread: number }>(source, {
        op: "list",
        user: source.user,
        limit,
        unread: opts.unreadOnly,
        before: before ? `${before.createdAt},${before.id}` : null,
      });
      return answer ? { data: stamp(source, answer.data), unread: answer.unread } : { data: [], unread: 0 };
    }),
  );
  const data = parts
    .flatMap((p) => p.data)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id))
    .slice(0, limit);
  return { data, unread: parts.reduce((n, p) => n + p.unread, 0) };
}

/** Marks these (or all) of the person's notices read, or clears them, in the product that holds each. */
export async function suiteSettle(identityId: string, op: "read" | "clear", ids?: readonly string[]): Promise<number> {
  const sources = await sourcesFor(identityId);
  const counts = await Promise.all(
    [...byApp(ids, sources)].map(async ([source, own]) => {
      if (source.app === ADMIN) return op === "read" ? inbox.markRead(conn(db), identityId, own) : inbox.clear(conn(db), identityId, own);
      const answer = await ask<Record<string, number>>(source, { op, user: source.user, ids: own });
      return answer?.[op] ?? 0;
    }),
  );
  return counts.reduce((n, c) => n + c, 0);
}

/** A product's digest among its other choices on the merged wire: `<app>:digest`. */
const DIGEST = "digest";

/**
 * Every product's choices for this person, each named `<app>:<topic>`, a digest's schedule among the others
 * (`<app>:digest`). `silent` names the products that did not answer: their choices are not shown, and not changed.
 */
export async function suitePreferences(identityId: string): Promise<EmailPreferences & { silent: string[] }> {
  const sources = await sourcesFor(identityId);
  const parts = await Promise.all(
    sources.map(async (source) => {
      const prefs = source.app === ADMIN ? await inbox.preferences(conn(db), identityId) : await ask<EmailPreferences>(source, { op: "preferences", user: source.user });
      return prefs ? { source, prefs } : null;
    }),
  );
  const answered = parts.filter((p): p is { source: Source; prefs: EmailPreferences } => p !== null);
  return {
    silent: sources.filter((source) => !answered.some((p) => p.source === source)).map((source) => source.app),
    mail: answered.some((p) => p.prefs.mail),
    settingsHref: null,
    topics: answered.flatMap(({ source, prefs }) =>
      prefs.topics.map((t) => ({
        ...t,
        id: `${source.app}:${t.id}`,
        label: `${nameOf(source.app)}: ${t.label}`,
        // A product that sends no mail offers no email choice in the merged modal.
        offers: prefs.mail ? t.offers : (["off"] as const),
      })),
    ),
    extras: answered.flatMap(({ source, prefs }) => [
      ...(prefs.digest && prefs.mail ? [{ id: `${source.app}:${DIGEST}`, label: "Email digest", ...prefs.digest }] : []),
      ...(prefs.extras ?? []).map((extra) => ({ ...extra, id: `${source.app}:${extra.id}` })),
    ]),
  };
}

/** Sends each product its half of a change already read against `suitePreferences`. */
export async function applySuitePreferences(identityId: string, change: PreferencesChange): Promise<void> {
  const sources = await sourcesFor(identityId);
  const per = new Map<Source, PreferencesChange>();
  const into = (key: string, put: (c: PreferencesChange, topic: string) => void) => {
    const at = key.indexOf(":");
    const source = sources.find((s) => s.app === key.slice(0, at));
    if (at <= 0 || !source) return;
    const c = per.get(source) ?? { email: {}, inbox: {} };
    put(c, key.slice(at + 1));
    per.set(source, c);
  };
  for (const [key, when] of Object.entries(change.email)) into(key, (c, t) => void (c.email[t] = when));
  for (const [key, on] of Object.entries(change.inbox)) into(key, (c, t) => void (c.inbox[t] = on));
  for (const [key, value] of Object.entries(change.extras ?? {})) {
    into(key, (c, id) => void (id === DIGEST ? (c.digest = value) : (c.extras = { ...c.extras, [id]: value })));
  }
  await Promise.all(
    [...per].map(async ([source, own]) => {
      if (source.app === ADMIN) return inbox.applyPreferences(conn(db), identityId, own);
      const { email: choices, ...rest } = own;
      await ask(source, { op: "applyPreferences", user: source.user, change: { choices, ...rest } });
    }),
  );
}
