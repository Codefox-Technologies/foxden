import { and, eq, isNull, ne, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { instanceSettings, listeningSources, watchItems, outreachMailboxes, socialAccounts, trackedSites, adPlatformApps } from "@/lib/db/schema";
import { onlyCampaigns } from "@/lib/campaigns/only";
import { SOURCE_STATE_WORDS } from "@/lib/listening/sources/words";
import { setUpEnough } from "@/lib/listening/reading";
import { arcticLink } from "@/lib/outbound/arctic";
import { capeLink } from "@/lib/outbound/practice-cape";
import { culpeoLink } from "@/lib/outbound/practice-culpeo";
import { serviceState } from "@/lib/social/service-accounts";
import { NETWORKS } from "@/lib/social/networks";
import { brokenSentence } from "@/lib/social/words";
import { SERVICES } from "@/lib/social/services";
import { APP_SLOTS, appState } from "@/lib/social/clients";
import { practiceDir } from "@/lib/paid/platforms/practice";
import { ZERNIO_NAME } from "@/lib/paid/platforms/zernio";
import { listAdAccounts } from "@/lib/paid/accounts";
import { listPageDomains, pageDomainsOn } from "@/lib/pages/domains";
import { listOutreachDomains } from "@/lib/outbound/domains";
import { connectedStep, domainResult, incomplete, missing, result, unverified, type Answers, type Connection } from "./health";
import type { StartStep } from "./start";
import type { TrackId } from "./choices";

/** A single read for Home, including the signs of use that retired the old email list on existing installs. */
export async function progress(db: DbOrTx) {
  const [row] = await db.select({
    selected: instanceSettings.startTracks,
    finished: instanceSettings.finishedStartTracks,
    people: sql<number>`(SELECT count(*)::int FROM users WHERE kind = 'person')`,
    sent: sql<boolean>`EXISTS (SELECT 1 FROM campaigns c WHERE c.started_at IS NOT NULL AND ${onlyCampaigns("c")})`,
    established: sql<boolean>`EXISTS (SELECT 1 FROM watch_items WHERE state <> 'archived')
      OR EXISTS (SELECT 1 FROM ad_audiences WHERE archived_at IS NULL)
      OR EXISTS (SELECT 1 FROM tracked_sites WHERE archived_at IS NULL)
      OR EXISTS (SELECT 1 FROM posts WHERE state IN ('published', 'partly_published'))
      OR EXISTS (SELECT 1 FROM blog_posts WHERE first_published_at IS NOT NULL)
      OR EXISTS (SELECT 1 FROM guides WHERE archived_at IS NULL AND switched_off_at IS NULL AND file_id IS NOT NULL)
      OR EXISTS (SELECT 1 FROM sites WHERE archived_at IS NULL AND switched_off_at IS NULL)`,
    // Personal accounts and drafts are private. Only the company's work changes its first steps.
    post: sql<boolean>`EXISTS (SELECT 1 FROM posts WHERE owner_id IS NULL AND
      (btrim(text) <> '' OR versions <> '{}'::jsonb OR link IS NOT NULL OR media <> '[]'::jsonb OR video IS NOT NULL))`,
    rules: sql<boolean>`EXISTS (SELECT 1 FROM outreach_rules WHERE region = '*')`,
    sequence: sql<boolean>`EXISTS (SELECT 1 FROM sequences WHERE archived_at IS NULL)`,
    audience: sql<boolean>`EXISTS (SELECT 1 FROM ad_audiences WHERE archived_at IS NULL)
      OR EXISTS (SELECT 1 FROM ad_conversions WHERE state <> 'archived')`,
    web: sql<boolean>`EXISTS (SELECT 1 FROM pages WHERE archived_at IS NULL) OR EXISTS (SELECT 1 FROM forms WHERE archived_at IS NULL)`,
  }).from(instanceSettings).where(eq(instanceSettings.id, "default"));
  return row!;
}

type Progress = Awaited<ReturnType<typeof progress>>;

/** An account and the key or domain it actually uses must work together. Keep the other findings visible. */
function selectRoute(accounts: Connection[], prerequisites: Connection[], needs: (account: Connection) => string | undefined) {
  const working = accounts.find((account) => {
    const id = needs(account);
    return (account.status === "Connected" || account.status === "Set, not checked") && (!id || prerequisites.some((c) => c.id === id && c.status === "Connected"));
  });
  const required = working ? [needs(working)] : accounts.filter((a) => !a.optional).map(needs);
  if (working) for (const account of accounts) account.optional = account !== working;
  const first = prerequisites.find((c) => c.status === "Connected");
  for (const c of prerequisites) c.optional = required.length ? !required.includes(c.id) : !!first && c !== first;
}

async function posts(db: DbOrTx, p: Progress): Promise<StartStep[]> {
  const slots = { linkedinProfiles: "LinkedIn profiles", linkedinPages: "LinkedIn pages", meta: "Meta" };
  const [service, apps, accounts] = await Promise.all([
    serviceState(db),
    Promise.all((Object.keys(slots) as (keyof typeof slots)[]).map(async (id) => ({ id, app: await appState(db, APP_SLOTS[id]) }))),
    db.select({
      id: socialAccounts.id, handle: socialAccounts.handle, network: socialAccounts.network, route: socialAccounts.route, state: socialAccounts.state,
      verified: socialAccounts.lastVerifiedAt, kind: socialAccounts.kind, connected: socialAccounts.connectedAt,
      checkedAt: socialAccounts.checkedAt, expired: socialAccounts.tokenExpiresAt, failures: socialAccounts.checkFailures,
      brokenAt: socialAccounts.brokenAt, reason: socialAccounts.brokenReason,
    }).from(socialAccounts).where(and(isNull(socialAccounts.ownerId), ne(socialAccounts.state, "disconnected"))),
  ]);
  const keys: Connection[] = [];
  const chosen = service.chosen && SERVICES[service.chosen].name;
  if (chosen) {
    const { state, checkedAt } = service.app;
    const name = service.practice ? `Practice ${chosen}` : chosen;
    const off = service.practice === "off";
    keys.push(off ? { ...missing("The practice service is off. Choose another service."), id: "service", canCheck: false } : result("service", checkedAt, state === "unchecked" ? null : state === "works",
      state === "refused" ? `${name} refused the API key. Replace it and check again.`
        : state === "works" ? `${name} accepted the API key.` : `Check the API key saved for ${name}.`));
  }
  if (chosen) keys[0]!.since = service.app.setAt;
  for (const { id, app } of apps) {
    if (!app.set) continue;
    keys.push(result(id, app.checkedAt, app.state === "unchecked" ? null : app.state === "works",
      app.state === "refused" ? `${slots[id]} refused the app. Check its ID and secret.` : slots[id]));
    keys.at(-1)!.since = app.setAt;
  }
  const method = (a: typeof accounts[number]): keyof typeof slots | "service" | undefined => {
    if (a.route === "service") return "service";
    if (a.route !== "direct") return;
    if (a.network === "linkedin") return a.kind === "page" ? "linkedinPages" : "linkedinProfiles";
    if (["facebook", "instagram", "threads"].includes(a.network)) return "meta";
  };
  const methods = new Map(accounts.map((a) => [a.id, method(a)]));
  for (const id of new Set(methods.values())) {
    if (id && !keys.some((key) => key.id === id)) {
      keys.push({ ...missing(id === "service" ? "Choose an active posting service." : `Set up ${slots[id]}.`), id, canCheck: false });
    }
  }
  const health: Connection[] = accounts.map((a) => {
    if (a.route === "manual") return unverified(a.id, `${a.handle}. You publish each post yourself.`);
    const expired = a.reason === "expired" || (a.expired && a.expired <= new Date());
    const broken = a.state === "broken" || a.reason === "server_gone" || expired;
    const network = NETWORKS[a.network].label;
    const account = `${a.handle} on ${network}`;
    if (a.reason === "unreadable") {
      const finding = `${a.handle}. ${brokenSentence(a.reason, network)}`;
      return { ...result(a.id, a.brokenAt ?? a.checkedAt, false, finding), canCheck: false, since: a.connected };
    }
    if (a.reason === "service_changed" || a.reason === "owner_left") {
      return { ...missing(`${a.handle}. ${brokenSentence(a.reason, network)}`), id: a.id, canCheck: false };
    }
    if (!broken) {
      const previous = a.verified ?? (a.failures ? null : a.checkedAt);
      return incomplete({ ...result(a.id, previous, true, account), since: a.connected }, a.failures ? a.checkedAt : null);
    }
    const finding = a.route === "service" && chosen && a.reason === "revoked"
        ? `${chosen} lost access to ${account}. Reconnect it at ${chosen}, then choose the account again.`
        : `${a.handle}. ${brokenSentence(expired ? "expired" : a.reason, network)}`;
    return { ...result(a.id, a.brokenAt ?? a.checkedAt, false, finding), since: a.connected };
  });
  selectRoute(health, keys, (a) => methods.get(a.id));
  const manual = accounts.length > 0 && accounts.every((a) => a.route === "manual");
  const picker = chosen && service.practice !== "off" && !accounts.length;
  const route: StartStep = accounts.length && keys.every((k) => k.optional)
    ? { id: "posting", label: "Posting method", detail: manual ? "Post by hand without a service." : "Use a direct account without a posting service.", done: true, href: "/settings/connections#posting", manager: true, connections: keys.length ? keys : undefined }
    : connectedStep({ id: "posting", label: "Choose a posting service or connect directly", manager: true,
        detail: keys.length ? "" : "Paste your posting service's API key or set up a LinkedIn or Meta app. Bluesky and Mastodon connect directly.",
        href: "/settings/connections#posting" }, keys);
  return [
    route,
    manual ? { id: "social_account", label: "Account for posting by hand", detail: "You publish each post yourself.", done: true, href: "/social/accounts", manager: true }
      : connectedStep({ id: "social_account", label: "Connect a company account", manager: true,
          detail: accounts.length ? "" : picker ? `Choose the company's accounts at ${chosen}.` : "Sign in or add an account for manual posting.",
          href: picker ? "/social/accounts?through=service" : "/social/accounts",
          ...(picker ? { alternative: { label: "Connect directly instead", href: "/social/accounts" } } : {}) }, health),
    { id: "post", label: "Write your first post", done: p.post, detail: "Save a draft for a company account.", href: "/posts/new" },
  ];
}

async function outreach(db: DbOrTx, p: Progress, answers: Answers, userId: string): Promise<StartStep[]> {
  const [domains, boxes] = await Promise.all([
    listOutreachDomains(db),
    db.select({
      id: outreachMailboxes.id, address: outreachMailboxes.address, state: outreachMailboxes.state, pausedAt: outreachMailboxes.pausedAt,
      synced: outreachMailboxes.syncedAt, reason: outreachMailboxes.pausedReason, domain: outreachMailboxes.domainId,
      verified: sql<string | null>`(SELECT max(at) FROM audit_events WHERE target_type = 'outreach_mailbox'
        AND target_id = outreach_mailboxes.id AND (action = 'outreach.mailbox_connected'
          OR (action = 'outreach.mailbox_changed' AND meta->>'what' = 'connection')))`,
    }).from(outreachMailboxes).where(isNull(outreachMailboxes.removedAt)),
  ]);
  const channel = (id: "cape" | "culpeo" | "arctic", label: string, link: { practice: string | null } | null, need: string) => {
    const key = id === "arctic" ? userId : "company";
    const check = answers.get(`${id}:${key}`);
    const finding = check?.result === "failed" ? "The service did not answer correctly. Ask the server operator to check the link."
      : check?.result === "no_link" ? "Arctic answered. Set a default booking link for your account."
      : check?.result === "no_template" ? "Culpeo answered. Get a template approved before sending."
      : id === "cape" ? "There is no standalone connection check." : "";
    return connectedStep({
      id, label, optional: true, detail: need,
      href: "/settings/connections#fennec", manager: true,
    }, [link ? id === "cape" ? unverified(key, finding) : result(key, check?.checkedAt ?? null, check?.result ? check.result !== "failed" : null, `${link.practice ? "Practice link. " : ""}${finding}`)
      : missing("Ask whoever runs the server to connect it.")]);
  };
  const checks = domains.map(domainResult);
  const mailboxes = boxes.map((m): Connection => {
    if (m.state === "paused" && m.reason === "connection") {
      return { ...result(m.id, m.pausedAt, false, `${m.address} could not sign in. Reconnect it to resume.`), canCheck: false };
    }
    if (m.state !== "active") {
      const words = m.state === "connecting" ? "is still connecting." : m.state === "paused" ? "is paused." : "is disconnected.";
      return { ...missing(`${m.address} ${words}`), status: m.state === "paused" ? "Paused" : "Not connected yet", id: m.id, canCheck: false, optional: true };
    }
    const check = answers.get(`mailbox:${m.id}`);
    const verified = m.verified ? new Date(m.verified) : null;
    const latest = verified && (!m.synced || verified > m.synced) ? verified : m.synced;
    if (check?.checkedAt && (!latest || check.checkedAt > latest)) {
      const refused = check.result === "failed";
      return result(m.id, check.checkedAt, !refused, refused
        ? `${m.address} refused the sign-in. Reconnect the mailbox.` : `${m.address} signed in.`);
    }
    return result(m.id, latest, true, latest === verified && verified ? `${m.address} verified its sign-in when connected.`
      : latest ? `${m.address} last synced successfully.` : `Check the sign-in for ${m.address}.`);
  });
  const domainOf = new Map(boxes.map((m) => [m.id, m.domain]));
  selectRoute(mailboxes, checks, (m) => domainOf.get(m.id));
  return [
    connectedStep({ id: "outreach_domain", label: "Check an outreach domain", manager: true,
      detail: domains.length ? "" : "Use a separate domain. Check it before adding a mailbox.", href: "/settings/outreach#domains" }, checks),
    connectedStep({ id: "mailbox", label: "Connect an outreach mailbox",
      detail: boxes.length ? "" : "Use your mailbox on a verified domain.",
      href: "/settings/outreach#mailboxes" }, mailboxes),
    { id: "rules", label: "Outreach rules", done: p.rules, manager: true,
      detail: "The default applies unless you set a regional rule.", href: "/settings/outreach#rules" },
    { id: "sequence", label: "Create your first sequence", done: p.sequence, detail: "Plan your messages and follow-ups.", href: "/outreach?new=1" },
    channel("cape", "Calls through Cape", capeLink(), "Cape adds people to a call list."),
    channel("culpeo", "WhatsApp through Culpeo", culpeoLink(), "Use an approved template and a number in Culpeo."),
    channel("arctic", "Booking links from Arctic", arcticLink(), "Each mailbox owner needs a booking link."),
  ];
}

async function ads(db: DbOrTx, p: Progress): Promise<StartStep[]> {
  const [[app], accounts] = await Promise.all([
    db.select({ state: adPlatformApps.state, at: adPlatformApps.checkedAt, set: adPlatformApps.setAt }).from(adPlatformApps)
      .where(and(eq(adPlatformApps.platform, "zernio"), sql`${adPlatformApps.secretBox} IS NOT NULL`)),
    listAdAccounts(db),
  ]);
  const health = accounts.map((a): Connection => {
    if (a.practice && !practiceDir()) return missing(`The practice platform for ${a.name} is switched off.`);
    if (a.state === "unreadable") {
      return { ...result(a.id, null, false, `${a.name}. ${a.problem}`), canCheck: false };
    }
    const ok = ["ready", "expiring", "exclusions_only"].includes(a.state) && (!a.expiresAt || a.expiresAt > new Date());
    return { since: a.via === ZERNIO_NAME && app && app.set > a.connectedAt ? app.set : a.connectedAt, ...result(a.id, a.checkedAt, ok,
      ok ? a.name : `${a.name} needs attention. ${a.state === "needs_terms" ? "Accept the platform's terms." : "Check eligibility and reconnect the account."}`) };
  });
  const practice = !!practiceDir() && (accounts.some((a, i) => a.practice && health[i]!.status === "Connected")
    || (!accounts.some((a) => !a.practice) && (accounts.length > 0 || !app)));
  const working = health.find((c, i) => c.status === "Connected" && accounts[i]!.practice === practice);
  if (working) for (const c of health) c.optional = c !== working;
  return [
    connectedStep({ id: "ad_key", optional: practice, label: `Add the ${ZERNIO_NAME} API key`, manager: true,
      detail: practice ? "The practice platform needs no API key." : app ? "" : `Paste your key for ads, or reuse the ${ZERNIO_NAME} key you use for posts.`, href: "/settings/connections#ads" },
      app ? [{ since: app.set, ...result("zernio", app.at, app.state === "unchecked" ? null : app.state === "works",
        app.state === "refused" ? `${ZERNIO_NAME} refused the key. Replace it and check again.` : `${ZERNIO_NAME} for ads`) }] : []),
    connectedStep({ id: "ad_account", label: "Connect an ad account", manager: true,
      detail: accounts.length ? "" : practice ? "Choose an account on the practice platform." : `Link accounts at ${ZERNIO_NAME}, then choose them here.`, href: "/ads#accounts" },
      health),
    { id: "audience", label: "Create an audience or a conversion", done: p.audience,
      detail: "Choose people to reach or an event to report.", href: "/ads?new=audience", alternative: { label: "Create a conversion", href: "/ads?new=conversion" } },
  ];
}

async function web(db: DbOrTx, p: Progress): Promise<StartStep[]> {
  const [sites, addresses] = await Promise.all([
    db.select({ id: trackedSites.id, name: trackedSites.name, at: trackedSites.lastHeardAt }).from(trackedSites).where(isNull(trackedSites.archivedAt)),
    listPageDomains(db),
  ]);
  return [
    { id: "page", label: "Create a page or a form", done: p.web, detail: "Start with a layout or a sign-up form.", href: "/pages", alternative: { label: "Create a form", href: "/forms" } },
    connectedStep({ id: "site", label: "Track your website", manager: true, optional: true,
      detail: sites.length ? "" : "Add your site to see where visits come from.", href: sites.length ? "/settings/tracking" : "/sites" },
      sites.map((s) => s.at ? { canCheck: false, ...result(s.id, s.at, true, `Received a visit from ${s.name}.`) }
        : unverified(s.id, `No visits from ${s.name} yet. Install the snippet and visit the site.`))),
    connectedStep({ id: "page_domain", label: "Use your own web address", manager: true, optional: true,
      detail: pageDomainsOn() ? "Point a subdomain at your pages." : "Custom addresses are off. Ask the server operator to enable them.", href: "/settings/tracking#addresses" },
      addresses.filter((d) => d.serves === "pages").map((d) => !pageDomainsOn() ? missing(`${d.host} is switched off.`) : result(d.id, d.checkedAt, d.checkedAt ? d.state === "ready" : null,
        d.state === "ready" ? d.host : `Point ${d.host} to the address shown on Settings, Websites.`))),
  ];
}

/** Empty source lists mean every source, as in listening/intake. */
async function listening(db: DbOrTx): Promise<StartStep[]> {
  const [items, sources] = await Promise.all([
    db.select({ sources: watchItems.sources }).from(watchItems).where(eq(watchItems.state, "on")),
    db.select().from(listeningSources),
  ]);
  const active: Connection[] = [];
  for (const s of sources) {
    if (items.length && !items.some((i) => !i.sources.length || i.sources.includes(s.id))) continue;
    if (!s.isOn) {
      if (items.some((item) => item.sources.includes(s.id))) active.push({ ...missing(`${s.label} is switched off.`), id: s.id, optional: true, canCheck: false });
      continue;
    }
    if (!(await setUpEnough(db, s)) && s.state !== "unreadable") {
      if (items.some((item) => item.sources.includes(s.id))) active.push(missing(`Finish setting up ${s.label}.`));
      continue;
    }
    const tried = s.cursors.__tried;
    const attempt = typeof tried === "string" ? new Date(tried) : null;
    const unreadable = s.state === "unreadable";
    const source = result(s.id, unreadable ? attempt : s.lastReadAt, !unreadable,
      unreadable ? `${s.label}. ${SOURCE_STATE_WORDS.needsSetup}. Check the credentials.` : s.label);
    if (s.state === "failing" || s.state === "slowed") {
      source.status = SOURCE_STATE_WORDS.failingNever;
      incomplete(source, attempt);
    }
    source.canCheck = !!items.length;
    active.push(source);
  }
  const working = active.find((source) => source.status === "Connected");
  if (working) for (const source of active) source.optional = source !== working;
  return [
    { id: "watch", label: "Choose what to listen for", done: !!items.length, manager: true,
      detail: items.length ? "Your watch list is on." : "Add a name or topic and turn it on.", href: items.length ? "/listening" : "/listening?watch=new" },
    connectedStep({ id: "sources", label: "Choose where to listen", manager: true,
      detail: active.length ? "Check that at least one source answers." : "Turn on a source for your watch list.", href: "/listening" }, active),
  ];
}

export function trackSteps(db: DbOrTx, id: Exclude<TrackId, "email">, p: Progress, answers: Answers, userId: string) {
  switch (id) {
    case "posts": return posts(db, p);
    case "outreach": return outreach(db, p, answers, userId);
    case "ads": return ads(db, p);
    case "web": return web(db, p);
    case "listening": return listening(db);
  }
}
