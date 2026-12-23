import { z } from "zod/v3";
import { centralDirectory } from "@codefox/shared/access/directory.ts";
import { peopleFromAdminIssues } from "@codefox/shared/access/people-master.ts";
import { codefoxConfigFromEnv } from "@codefox/shared/auth/codefox-client.ts";
import {
  accessFeedShape,
  appSecretShape,
  bugIntakeDestination,
  bugIntakeShape,
  emailBackendIssues,
  emailShape,
  entraOAuthShape,
  firstOwnerShape,
  googleOAuthShape,
  growthFennecShape,
  growthCapeShape,
  growthCulpeoShape,
  pairedPeer,
  peopleManagedByShape,
  resendShape,
  stripBlanks,
  withSuiteOrigins,
} from "@codefox/shared/env";
import { pampasGrowthShape } from "@codefox/shared/env";
import { applyRetiredKeys } from "@codefox/shared/env/retired.ts";

/**
 * Growth's environment, parsed once on first use, never at import, so `next build` loads every module with no
 * environment at all. The half every product shares is spread in from `@codefox/shared/env`, never declared here.
 */
export const schema = z
  .object({
    NODE_ENV: z.string().optional(),
    DATABASE_URL: z.string().url(),
    ...appSecretShape,
    /**
     * Secrets `APP_SECRET` replaced, a comma list, each at least 32 characters: a link signed under one still reads.
     * Dropping one from this list forgets the noes of erased people still kept under it (`erasedKeysOf` in
     * `lib/audience/erased-noes.ts`), except a key found again under it, which is kept again under `APP_SECRET`.
     */
    APP_SECRET_PREVIOUS: z
      .string()
      .optional()
      .transform((v) => (v ?? "").split(",").map((s) => s.trim()).filter(Boolean))
      .refine((list) => list.every((s) => s.length >= 32), "each of APP_SECRET_PREVIOUS must be at least 32 characters"),
    /** Where this app is served: every cookie's `secure`, every redirect, the Codefox redirect URI. */
    BASE_URL: z.string().url(),
    /**
     * The password first boot (`/setup`) opens only with this as `?token=`. Unset in production, it stays shut; on a dev
     * box or in a test any token does.
     */
    GROWTH_SETUP_TOKEN: z.string().min(16).optional(),
    ...accessFeedShape,
    CODEFOX_AUTH_ISSUER: z.string().url().optional(),
    ...peopleManagedByShape("growth"),
    ...firstOwnerShape,
    ...bugIntakeShape,
    /**
     * Where uploaded lists are kept while they import, when Growth runs alone; linked to Library, the bytes go there. The
     * app and the worker share it.
     */
    STORAGE_DIR: z.string().default("./data"),
    /**
     * The mail service: `EMAIL_BACKEND` (none by default), the key or URL it needs, and `EMAIL_FROM`, which Growth's own
     * senders replace for the mail it sends.
     */
    ...emailShape,
    /** The signing secret of the provider's delivery reports (`/api/hooks/email`): without it, reports are refused. */
    RESEND_WEBHOOK_SECRET: resendShape.RESEND_WEBHOOK_SECRET,
    /**
     * A test mailbox someone reads: with no mail service, what would have gone out is written here as JSON lines and
     * counts as sent.
     */
    EMAIL_FILE_DIR: z.string().optional(),
    /**
     * A captcha for subscribe forms, all three or none, under the names Pampas reads so one box's keys serve both. With
     * them a form switches one on by itself after a burst of submits.
     */
    CAPTCHA_PROVIDER: z.enum(["turnstile", "hcaptcha"]).optional(),
    CAPTCHA_SITE_KEY: z.string().optional(),
    CAPTCHA_SECRET: z.string().optional(),
    /**
     * The link to Fennec: the pair secret, the same on both, and Fennec's address. With both, Growth mirrors Fennec's
     * contacts and an unsubscribe in either stops both; without the secret nothing is read or written, whatever the apex
     * says.
     */
    ...growthFennecShape,
    FENNEC_ORIGIN: z.string().url().optional(),
    /**
     * The practice Fennec's folder: set, Growth is linked to a Fennec that lives in it, in Growth's own process. Never in
     * a deploy file; a box with a real link (`GROWTH_FENNEC_SECRET`) refuses it.
     */
    FENNEC_FAKE_DIR: z.string().optional(),
    /**
     * The secret that ends the address the box's front door asks before it fetches a certificate for a company's own
     * address (`/api/public/page-domains/ask/<key>`). `foxden` writes it only once the shared Caddy carries the same, so
     * it is also the switch: unset, the door answers nothing and pages live at Growth's own address only.
     */
    GROWTH_PAGE_DOMAINS_KEY: z
      .string()
      .regex(/^[A-Za-z0-9_-]{32,128}$/, "GROWTH_PAGE_DOMAINS_KEY is 32 to 128 letters, digits, - or _ (foxden writes 64 hex characters)")
      .optional(),
    /**
     * The link from Pampas: the pair secret, the same on both. Without it no Pampas response is taken, whatever the apex
     * says.
     */
    ...pampasGrowthShape,

    /**
     * The practice network's folder: set, an account may be on the `fake` route, which records each post here and
     * publishes nothing. Never in a deploy file: on a real box a practice account refuses to publish.
     */
    SOCIAL_FAKE_DIR: z.string().optional(),

    /**
     * Whether the studio reads material (calls from Cape, meetings from Arctic, pages from Library) at all. Off, nothing
     * is read, minted or subscribed to, and no screen, tool or guide line offers it. A customer's signed release in
     * Corsac reads no other product's content, so it stays outside this switch on purpose (`CORSAC_API_KEY` decides
     * that).
     */
    GROWTH_STUDIO_MATERIAL: z.enum(["on", "off"]).default("on"),
    /**
     * The studio's key for Corsac (the `growth->corsac` link, written by `foxden init` and `foxden link set`): with it
     * and Corsac's origin, a customer's agreement to be quoted can be a release they sign there. Unset, nothing of Corsac
     * shows.
     */
    CORSAC_API_KEY: z.string().min(1).optional(),
    /** The practice AI's folder (the preview, the demo; `lib/ai/practice.ts`): ignored, and said so, beside a real gateway. */
    AI_FAKE_DIR: z.string().optional(),

    /**
     * The practice ad platform's folder: set, an ad account may be on the `practice` platform, which records each sync,
     * send and spend read here and reaches no platform. Never in a deploy file: on a real box no practice account is
     * offered.
     */
    PAID_FAKE_DIR: z.string().optional(),

    /**
     * The practice receiver's folder: set, a post to `https://practice.destination.invalid/...` is written here and
     * answered 200, and reaches nobody. Never in a deploy file: on a real box every post goes out through the guard.
     */
    DESTINATIONS_FAKE_DIR: z.string().optional(),

    /**
     * The practice web's folder: set, the page watcher reads every page from the files there and from nowhere else. Never
     * in a deploy file.
     */
    WATCHING_FAKE_DIR: z.string().optional(),

    /**
     * The practice open sources' folder: set, Listening's open sources and feeds answer from the practice set, and no
     * request leaves the box. Never in a deploy file.
     */
    LISTENING_FAKE_DIR: z.string().optional(),

    /**
     * Where the monthly country file is fetched from: unset, DB-IP's own address. For a test or the preview; never a
     * deploy key.
     */
    GEO_SOURCE_URL: z.string().url().optional(),
    /**
     * Where the country file is kept: a folder on the data volume, so a new build finds the month's file; unset,
     * `<STORAGE_DIR>/geo`. A box without an outbound network has DB-IP's file dropped in here by hand.
     */
    GEO_DIR: z.string().optional(),

    /**
     * Calls in Cape: a sequence's call step puts the person on a call list Cape keeps, and Cape asks Growth before each
     * dial whether they are still in. One secret per pair (`foxden link set`, growth->cape); unset, a call step waits
     * saying Cape is not linked.
     */
    ...growthCapeShape,
    CAPE_ORIGIN: z.string().url().optional(),
    /** The practice Cape's folder (the preview, the demo; `lib/outbound/practice-cape.ts`), as `FENNEC_FAKE_DIR`. */
    CAPE_FAKE_DIR: z.string().optional(),
    /**
     * WhatsApp through Culpeo: a sequence's WhatsApp step asks Culpeo to send an approved template. The same pair hands a
     * mention to support and asks whether support is talking to someone. One secret per pair (growth->communications);
     * unset, a WhatsApp step waits, nothing is handed over and no email waits for support.
     */
    ...growthCulpeoShape,
    COMMUNICATIONS_ORIGIN: z.string().url().optional(),
    /** The practice Culpeo's folder (the preview, the demo; `lib/outbound/practice-culpeo.ts`), as `FENNEC_FAKE_DIR`. */
    CULPEO_FAKE_DIR: z.string().optional(),
    /**
     * The private hosts and ranges an operator lets outreach's mailboxes reach (a company's own mail relay). Off while
     * unset. `parsePrivateTargets` still refuses link-local and cloud metadata whatever it says.
     */
    OUTREACH_MAIL_PRIVATE_TARGETS: z.string().optional(),
    /**
     * The suite's one Google client and one Entra app: an outreach mailbox connects through them
     * (`lib/outbound/mail/oauth.ts`), returning through Admin's relay. Neither is a way to sign in to Growth. Off while
     * unset.
     */
    ...googleOAuthShape,
    ...entraOAuthShape,
    /** The pair secret with Arctic (`growth->arctic`): outreach's `{{booking_link}}`. Off while unset. */
    GROWTH_ARCTIC_SECRET: z.string().min(32).optional(),
    /** Where Arctic is (the suite writes it, or `CODEFOX_APEX` fills it): the other half of the pair. */
    RECALL_ORIGIN: z.string().url().optional(),
    /**
     * The practice Pampas, Arctic, Corsac and Library of a preview, each a folder answered inside Growth's own process.
     * Never deploy keys; each is refused beside its real link.
     */
    PAMPAS_FAKE_DIR: z.string().optional(),
    ARCTIC_FAKE_DIR: z.string().optional(),
    CORSAC_FAKE_DIR: z.string().optional(),
    LIBRARY_FAKE_DIR: z.string().optional(),

  })
  // Half of the feed pair is not an error: an apex fills Admin's origin on every box, and without the secret Growth is
  // simply not connected (`adminConnected`, the feed and the profiles all ask for both). An apex never turns anything on.
  .superRefine((v, ctx) => {
    const people = peopleFromAdminIssues(v);
    if (people) ctx.addIssue({ code: "custom", path: ["PEOPLE_MANAGED_BY"], message: people });
    for (const message of emailBackendIssues(v)) ctx.addIssue({ code: "custom", path: ["EMAIL_BACKEND"], message });
    const captcha = [v.CAPTCHA_PROVIDER, v.CAPTCHA_SITE_KEY, v.CAPTCHA_SECRET].filter((x) => x !== undefined).length;
    if (captcha !== 0 && captcha !== 3) ctx.addIssue({ code: "custom", path: ["CAPTCHA_PROVIDER"], message: "CAPTCHA_PROVIDER, CAPTCHA_SITE_KEY and CAPTCHA_SECRET must be set together" });
    if (v.FENNEC_FAKE_DIR && v.GROWTH_FENNEC_SECRET) ctx.addIssue({ code: "custom", path: ["FENNEC_FAKE_DIR"], message: "FENNEC_FAKE_DIR is the practice Fennec of a preview: it cannot be set beside a real link (GROWTH_FENNEC_SECRET)" });
    if (v.CAPE_FAKE_DIR && v.GROWTH_CAPE_SECRET) ctx.addIssue({ code: "custom", path: ["CAPE_FAKE_DIR"], message: "CAPE_FAKE_DIR is the practice Cape of a preview: it cannot be set beside a real link (GROWTH_CAPE_SECRET)" });
    if (v.CULPEO_FAKE_DIR && v.GROWTH_CULPEO_SECRET) ctx.addIssue({ code: "custom", path: ["CULPEO_FAKE_DIR"], message: "CULPEO_FAKE_DIR is the practice Culpeo of a preview: it cannot be set beside a real link (GROWTH_CULPEO_SECRET)" });
    if (v.PAMPAS_FAKE_DIR && v.GROWTH_PAMPAS_SECRET) ctx.addIssue({ code: "custom", path: ["PAMPAS_FAKE_DIR"], message: "PAMPAS_FAKE_DIR is the practice Pampas of a preview: it cannot be set beside a real link (GROWTH_PAMPAS_SECRET)" });
    if (v.ARCTIC_FAKE_DIR && v.GROWTH_ARCTIC_SECRET) ctx.addIssue({ code: "custom", path: ["ARCTIC_FAKE_DIR"], message: "ARCTIC_FAKE_DIR is the practice Arctic of a preview: it cannot be set beside a real link (GROWTH_ARCTIC_SECRET)" });
    if (v.CORSAC_FAKE_DIR && v.CORSAC_API_KEY) ctx.addIssue({ code: "custom", path: ["CORSAC_FAKE_DIR"], message: "CORSAC_FAKE_DIR is the practice Corsac of a preview: it cannot be set beside a real link (CORSAC_API_KEY)" });
    if (v.LIBRARY_FAKE_DIR && v.CODEFOX_AUTH_FEED_SECRET) ctx.addIssue({ code: "custom", path: ["LIBRARY_FAKE_DIR"], message: "LIBRARY_FAKE_DIR is the practice Library of a preview: it cannot be set while Foxden Admin is connected (CODEFOX_AUTH_FEED_SECRET), through which the real Library is read" });
  })
  .transform((v) => ({ ...v, BASE_URL: v.BASE_URL.replace(/\/+$/, "") }));

export type Env = z.infer<typeof schema>;

/**
 * Parse an environment, with each retired key named for the operator. Blank means unset (compose passes an optional
 * key through as `${VAR:-}`), and a suite origin this deployment did not name resolves from `CODEFOX_APEX`.
 */
export function loadEnv(raw: Record<string, string | undefined>): { env: Env; warnings: string[] } {
  const { env: source, warnings } = applyRetiredKeys(raw, "growth");
  return { env: schema.parse(withSuiteOrigins(stripBlanks(source))), warnings };
}

export function parseEnv(raw: Record<string, string | undefined>): Env {
  return loadEnv(raw).env;
}

let cached: Env | undefined;
export function env(): Env {
  if (cached) return cached;
  const loaded = loadEnv(process.env);
  for (const warning of loaded.warnings) console.warn(`[env] ${warning}`);
  return (cached = loaded.env);
}

/**
 * Sign-in through Foxden Admin, or null while this install signs in alone. The redirect URI is derived from
 * `BASE_URL`, never a request's Host.
 */
export function codefoxAuthConfig(e: Env = env()): { issuer: string; clientId: string; redirectUri: string } | null {
  return codefoxConfigFromEnv("growth", e);
}

/** The feed pair signs every call between the two. */
export function adminConnected(e: Pick<Env, "CODEFOX_AUTH_ORIGIN" | "CODEFOX_AUTH_FEED_SECRET"> = env()): boolean {
  return Boolean(e.CODEFOX_AUTH_ORIGIN && e.CODEFOX_AUTH_FEED_SECRET);
}

export function peopleManagedBy(e: Pick<Env, "PEOPLE_MANAGED_BY"> = env()): "admin" | "growth" {
  return e.PEOPLE_MANAGED_BY;
}

/** The boot refuses `admin` without Admin. */
export function adminPeopleUrl(e: Env = env()): string | null {
  if (peopleManagedBy(e) !== "admin") return null;
  return centralDirectory({ CODEFOX_AUTH_ISSUER: e.CODEFOX_AUTH_ISSUER, CODEFOX_AUTH_ORIGIN: e.CODEFOX_AUTH_ORIGIN })?.adminUrl ?? null;
}

/** Null: the rail draws no button and the route answers 503. */
export function bugReportDestination(e: Env = env()): { origin: string; secret: string } | null {
  return bugIntakeDestination(e as unknown as Record<string, string | undefined>);
}

/** Null while Growth runs without Cape. */
export function capePeer(e: Env = env()): { origin: string; secret: string } | null {
  const peer = pairedPeer("cape", "GROWTH_CAPE_SECRET", e as unknown as Record<string, string | undefined>);
  return peer ? { origin: peer.origin.replace(/\/+$/, ""), secret: peer.secret } : null;
}

/** Null while Growth runs without Culpeo. */
export function culpeoPeer(e: Env = env()): { origin: string; secret: string } | null {
  const peer = pairedPeer("communications", "GROWTH_CULPEO_SECRET", e as unknown as Record<string, string | undefined>);
  return peer ? { origin: peer.origin.replace(/\/+$/, ""), secret: peer.secret } : null;
}

export const PRACTICE_FENNEC_ORIGIN = "https://practice-fennec.invalid";

export const practiceFennec = (e: Pick<Env, "FENNEC_FAKE_DIR"> = env()): boolean => Boolean(e.FENNEC_FAKE_DIR);

/** Each a folder, never a deploy key; any one set makes this a practice install. */
export const PRACTICE_SWITCHES = [
  "EMAIL_FILE_DIR",
  "SOCIAL_FAKE_DIR",
  "PAID_FAKE_DIR",
  "DESTINATIONS_FAKE_DIR",
  "FENNEC_FAKE_DIR",
  "WATCHING_FAKE_DIR",
  "LISTENING_FAKE_DIR",
  "AI_FAKE_DIR",
  "CAPE_FAKE_DIR",
  "CULPEO_FAKE_DIR",
  "PAMPAS_FAKE_DIR",
  "ARCTIC_FAKE_DIR",
  "CORSAC_FAKE_DIR",
  "LIBRARY_FAKE_DIR",
] as const;

/** The practice guard then holds every outward connection (`lib/practice-guard`). */
export const practiceInstall = (e: Partial<Record<(typeof PRACTICE_SWITCHES)[number], string | undefined>> = env()): boolean =>
  PRACTICE_SWITCHES.some((k) => Boolean(e[k]));

/**
 * Fennec, when the link is on; null while Growth runs alone. The practice Fennec is a link too, to an address nothing
 * answers.
 */
export function fennecPeer(e: Env = env()): { origin: string; secret: string } | null {
  if (practiceFennec(e)) return { origin: PRACTICE_FENNEC_ORIGIN, secret: "practice-fennec-signs-nothing-that-leaves" };
  const peer = pairedPeer("fennec", "GROWTH_FENNEC_SECRET", e as unknown as Record<string, string | undefined>);
  return peer ? { origin: peer.origin.replace(/\/+$/, ""), secret: peer.secret } : null;
}
