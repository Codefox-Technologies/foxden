import { stat } from "node:fs/promises";
import { join } from "node:path";
import { and, eq, isNotNull, isNull, ne } from "drizzle-orm";
import { SERVICE_CAPABILITIES, type ConfigStatus } from "@codefox/shared/contracts/config-state.ts";
import { aiMode, aiReady } from "@/lib/ai/client";
import { GEO_FILES, geoDir } from "@/lib/analytics/geo";
import { getDb, type DbOrTx } from "@/lib/db/client";
import { adAccounts, adConnections, adPlatformApps, destinations, fennecLink, homeChecks, listeningSources, pageDomains, postFeeds, socialAccounts, trackedSites } from "@/lib/db/schema";
import { getMailbox } from "@/lib/delivery/mailbox/mailbox";
import { configuredRoutes, servicesInUse } from "@/lib/delivery/router";
import { KIND_WORDS } from "@/lib/delivery/words";
import { mailService } from "@/lib/email/transport";
import { pampasLinked } from "@/lib/forms/pampas";
import { ownChannels } from "@/lib/listening/own";
import { setUpEnough, watchedSources } from "@/lib/listening/reading";
import { OPEN_SOURCES, sourceOf, type OpenSourceId } from "@/lib/listening/sources";
import { openSourceSecrets } from "@/lib/listening/sources/box";
import { stateOf } from "@/lib/listening/sources/state";
import { defaultSender } from "@/lib/mail/senders";
import { PROVIDER_COPY } from "@/lib/mail/words";
import { arcticLink } from "@/lib/outbound/arctic";
import { mailboxChecks } from "@/lib/outbound/check";
import { companiesHouseDrawn } from "@/lib/outbound/companies-house";
import { oauthClientFor } from "@/lib/outbound/mail/tokens";
import { capeLink } from "@/lib/outbound/practice-cape";
import { culpeoLink } from "@/lib/outbound/practice-culpeo";
import { pageDomainsOn } from "@/lib/pages/domains";
import { openCredentials as adCredentials, openAppSecret } from "@/lib/paid/box";
import { openCredentials } from "@/lib/social/box";
import { APP_SLOTS, appOf, appState } from "@/lib/social/clients";
import { NETWORKS } from "@/lib/social/networks";
import { postingServiceStatus } from "@/lib/social/service-accounts";
import { SERVICES, reachOf } from "@/lib/social/services";
import { corsacConnection } from "@/lib/studio/corsac/client";
import { ready as templateChosen, releaseSettings } from "@/lib/studio/corsac/releases";
import { getStudioSettings, sourceStates } from "@/lib/studio/settings";
import { adminConnected, codefoxAuthConfig, env, fennecPeer, practiceFennec } from "./env";
import { REQUIREMENTS, serviceIds, serviceLabel, type ServiceId } from "./services";

interface Fact {
  status: ConfigStatus;
  detail?: string;
  practice?: boolean;
}

const fact = (ok: boolean, detail?: string, practice = false): Fact =>
  ({ status: ok ? "ready" : "missing", detail, practice });
const attention = (detail: string): Fact => ({ status: "misconfigured", detail });

/** Only company accounts with a usable route count. Never return an account name or credential. */
async function socialFacts(db: DbOrTx) {
  const [accounts, channels, chosen] = await Promise.all([
    db.select().from(socialAccounts).where(and(isNull(socialAccounts.ownerId), ne(socialAccounts.state, "disconnected"))),
    ownChannels(db), postingServiceStatus(db),
  ]);
  const usable = new Set<string>();
  const direct = new Set<string>();
  const slots = new Map<string, boolean>();
  for (const a of accounts) {
    if (a.state !== "connected" || (a.tokenExpiresAt && a.tokenExpiresAt <= new Date())) continue;
    if (a.route === "service" && chosen.id && !chosen.practice && chosen.supports(a)) {
      const reach = reachOf(chosen.id, a.network);
      if (reach && !reach.gap) usable.add(a.id);
    }
    if (a.route === "direct" && a.credentialBox && openCredentials(a.id, a.credentialBox)) {
      const slot = a.network === "linkedin" ? (a.kind === "page" ? APP_SLOTS.linkedinPages : APP_SLOTS.linkedinProfiles)
        : ["facebook", "instagram", "threads"].includes(a.network) ? APP_SLOTS.meta : null;
      if (slot) {
        const name = `${slot.network}:${slot.scope}`;
        if (!slots.has(name)) slots.set(name, !!(await appOf(db, slot)) && (await appState(db, slot)).state !== "refused");
        if (!slots.get(name)) continue;
      }
      direct.add(NETWORKS[a.network].label);
      usable.add(a.id);
    }
  }
  const route = [chosen.id && SERVICES[chosen.id].name, direct.size && `Direct via ${[...direct].join(", ")}`, accounts.some((a) => a.route === "manual") && "By hand"].filter(Boolean).join(", ");
  return {
    posting: usable.size ? fact(true, route) : chosen.refused ? attention("Replace the refused posting key in Settings, Connections.")
      : fact(false, route ? `${route}. Connect a company account for automatic posting.` : undefined, chosen.practice),
    comments: fact(channels.some((c) => c.state === "reading" && usable.has(c.accountId))),
  };
}

async function adsFact(db: DbOrTx) {
  const [key] = await db.select().from(adPlatformApps).where(eq(adPlatformApps.platform, "zernio"));
  if (!key?.secretBox) return fact(false);
  if (key.state === "refused" || !openAppSecret(key.id, key.secretBox)) return attention("Replace the key in Settings, Connections.");
  const accounts = await db.select({ account: adAccounts, connection: adConnections }).from(adAccounts)
    .innerJoin(adConnections, eq(adAccounts.connectionId, adConnections.id))
    .where(and(eq(adConnections.platform, "zernio"), eq(adConnections.state, "connected"), ne(adAccounts.state, "removed")));
  const ok = accounts.some(({ account: a, connection: c }) => a.uses.length && (a.state === "ready" || a.state === "exclusions_only")
    && (!c.tokenExpiresAt || c.tokenExpiresAt > new Date()) && c.credentialBox && adCredentials(c.id, c.credentialBox));
  return fact(ok, ok ? SERVICES.zernio.name : `${SERVICES.zernio.name} key saved. Check the key and connect an eligible account under Ad accounts.`);
}

async function listeningFacts(db: DbOrTx) {
  const [sources, watched] = await Promise.all([
    db.select().from(listeningSources),
    watchedSources(db),
  ]);
  const read = async (id: string) => {
    const row = sources.find((s) => s.id === id);
    if (!row || !row.isOn) return fact(false);
    if (row.state === "unreadable" || (row.credentialBox && !openSourceSecrets(id, row.credentialBox))) {
      return attention("Reconnect the account in Listening, Sources.");
    }
    const state = stateOf(row, await setUpEnough(db, row));
    if (state === "needs_setup") return fact(false);
    if (!watched.has(id)) return fact(false, "Turn on a watch item with a term this source can search.");
    if (await sourceOf(id)?.failing?.(db)) return attention("Check the feed addresses in Listening, Sources.");
    if (state === "failing") return attention("The source did not answer. Check Listening, Sources.");
    return fact(true, state === "on" ? (row.lastReadAt ? "Read successfully." : "Waiting for the first read.") : "Waiting for the source’s next allowed read.", !!env().LISTENING_FAKE_DIR);
  };
  return {
    ...Object.fromEntries(await Promise.all(OPEN_SOURCES.map(async ({ id }) =>
      [id, await read(id)] as const))) as Record<OpenSourceId, Fact>,
    incoming: fact(sources.some((s) => s.kind === "push" && s.isOn && openSourceSecrets(s.id, s.credentialBox))),
  };
}

/** A local snapshot. No checks are started, no Settings values or personal details leave the product. */
async function installation(db: DbOrTx) {
  const [mail, sender, bounce, social, ads, boxes, uk, listening, studio, release, channels, domains, sites, countries, templates, socialFeeds, crm] = await Promise.all([
    servicesInUse(db), defaultSender(db), getMailbox(db), socialFacts(db), adsFact(db), mailboxChecks(db), companiesHouseDrawn(db),
    listeningFacts(db), getStudioSettings(db), releaseSettings(db),
    db.selectDistinct({ kind: destinations.kind }).from(destinations).where(eq(destinations.state, "on")),
    db.select({ id: pageDomains.id }).from(pageDomains).where(and(isNull(pageDomains.removedAt), eq(pageDomains.state, "ready"))).limit(1),
    db.select({ id: trackedSites.id }).from(trackedSites).where(and(isNull(trackedSites.archivedAt), isNotNull(trackedSites.lastHeardAt))).limit(1),
    stat(join(geoDir(), GEO_FILES.country)).then((f) => f.isFile() && f.size > 0).catch(() => false),
    db.select({ result: homeChecks.result }).from(homeChecks).where(eq(homeChecks.id, "culpeo:company")),
    db.select({ id: postFeeds.id }).from(postFeeds).where(eq(postFeeds.isOn, true)).limit(1),
    db.select({ answered: fennecLink.answeredAt, failed: fennecLink.errorAt }).from(fennecLink).where(eq(fennecLink.id, 1)),
  ]);
  const e = env();
  const suite = mailService();
  const routes = configuredRoutes(mail);
  const live = routes.filter((r) => !r.practice && (r.kind !== "suite" || suite.provider !== "captured"));
  const names = routes.map((r) => r.kind === "suite" ? PROVIDER_COPY[suite.provider] : KIND_WORDS[r.kind]);
  const active = boxes.filter((b) => !b.problem && b.provider !== "practice");
  const available = [oauthClientFor("google") && "Google", oauthClientFor("microsoft") && "Microsoft", "SMTP and IMAP"].filter(Boolean);
  const materials = sourceStates(studio).filter((s) => s.on && s.connected);
  const cape = capeLink(), culpeo = culpeoLink(), arctic = arcticLink();
  const facts: Record<ServiceId, Fact> = {
    email: fact(live.length > 0, names.join(", "), !live.length && !!routes.length),
    sender: fact(!!sender && !sender.domainRemoved, sender && sender.domainStatus !== "passing" ? "Check DNS before a larger send." : undefined),
    bounceMailbox: fact(bounce?.state === "reading", undefined, !!bounce?.practice),
    ...social, ads, ...listening,
    outreach: fact(!!active.length, active.length ? Array.from(new Set(active.map((b) => b.provider))).join(", ")
      : `Available here: ${available.join(", ")}. Verify a separate domain and connect a mailbox.`, !active.length && boxes.some((b) => !b.problem && b.provider === "practice")),
    outreachCalls: fact(!!cape, cape ? "Cape linked. Check calling separately." : undefined, !!cape?.practice),
    whatsapp: !culpeo ? fact(false) : templates[0]?.result === "no_template" ? attention("Get a template approved in Culpeo.")
      : templates[0]?.result === "failed" ? attention("Check the link to Culpeo.") : fact(templates[0]?.result === "answered", templates[0]?.result === "answered" ? "Culpeo reported an approved template." : "Culpeo linked. Check template availability from Home.", !!culpeo.practice),
    booking: fact(!!arctic, arctic ? "Arctic linked. Each owner needs a default link." : undefined, !!arctic?.practice),
    ukRegister: fact(uk),
    contacts: !fennecPeer() ? fact(false) : crm[0]?.failed && (!crm[0].answered || crm[0].failed > crm[0].answered)
      ? attention("The contact read failed. Check Settings, Connections.")
      : fact(!!crm[0]?.answered, crm[0]?.answered ? "Fennec answered the last read." : "Fennec linked. Request a contact read.", practiceFennec()),
    material: fact(!!materials.length, materials.map((s) => s.label).join(", "), !!e.LIBRARY_FAKE_DIR),
    releases: fact(!!corsacConnection() && templateChosen(release), undefined, !!e.CORSAC_FAKE_DIR),
    responses: fact(pampasLinked(), undefined, !!e.PAMPAS_FAKE_DIR),
    destinations: fact(!!channels.length, channels.map((d) => d.kind).join(", "), !!e.DESTINATIONS_FAKE_DIR),
    addresses: fact(pageDomainsOn() && !!domains.length),
    postFeeds: fact(!!socialFeeds.length),
    tracking: fact(!!sites.length),
    captcha: fact(!!e.CAPTCHA_PROVIDER, e.CAPTCHA_PROVIDER),
    countries: fact(countries),
    signin: fact(!!codefoxAuthConfig()),
    links: fact(adminConnected()),
    ai: fact(aiMode() === "gateway", undefined, aiMode() === "practice"),
  };
  return { facts, ownMail: live.some((r) => r.kind !== "suite") };
}

/** Mirror facts are limited to known ids and states. Admin checks its own AI models. */
export async function setupFacts(db: DbOrTx = getDb()): Promise<Record<string, string>> {
  // A local settings read must not take down the access mirror during a database upgrade.
  const snapshot = await installation(db).catch(() => null);
  if (!snapshot) return {};
  const { facts, ownMail } = snapshot;
  const saved: Record<string, string> = {};
  if (facts.email.status === "missing") saved["service:email"] = "missing";
  for (const id of ["posting", "ads"] as const) {
    if (facts[id].status === "misconfigured") saved[`service:${id}`] = "misconfigured";
  }
  if (ownMail) saved.GROWTH_MAIL_SERVICE = "saved";
  if (facts.posting.status === "ready") saved.GROWTH_POSTING = "saved";
  if (facts.ads.status === "ready") saved.GROWTH_ADS = "saved";
  for (const id of serviceIds) {
    if (!Object.hasOwn(SERVICE_CAPABILITIES, id)) continue;
    saved[`service:${id}`] = facts[id].practice ? "missing" : facts[id].status;
  }
  return saved;
}

export async function serviceGuide(db: DbOrTx, manage: boolean) {
  const { facts } = await installation(db);
  if (facts.ai.status === "ready") {
    const [best, fast, image] = await Promise.all([aiReady("best"), aiReady("fast"), aiReady("image")]);
    const models = [best && "Drafts", fast && "Summaries", image && "Images"].filter(Boolean);
    facts.ai = models.length ? fact(true, models.join(", ")) : attention("Ask the Owner to check AI providers and limits in Admin.");
  }
  return serviceIds.map((id) => {
    const requirement = REQUIREMENTS[id];
    const current = facts[id];
    const status = current.practice ? "Practice only" : current.status === "ready" ? "Configured"
      : current.status === "misconfigured" ? "Needs attention" : "Not configured";
    const href = requirement.manager && !manage ? null : requirement.href;
    return { ...requirement, id, label: serviceLabel(id), href, status, detail: current.detail || null };
  });
}
