import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { OWN_IMAGE } from "@/lib/design/document";
import type { Db } from "@/lib/db/client";
import { forms, images, sites, type FormField } from "@/lib/db/schema";
import { formQuestions, type FormExtra } from "@/lib/forms/extras";
import { captchaPublic } from "@/lib/forms/guards";
import { honeypotName, startStamp } from "@/lib/forms/tokens";
import { PUBLIC_FORM_COPY } from "@/lib/forms/words";
import { guideViews } from "@/lib/guides/guides";
import { GUIDE_COPY, GUIDE_REQUEST_COPY } from "@/lib/guides/words";
import { pageSite } from "@/lib/pages/context";
import { formViews } from "@/lib/pages/findings";
import { pageColours } from "@/lib/pages/render";
import { rulesNow } from "@/lib/revenue/module";
import { SITE_MODULES, type SiteModule } from "./loader";
import { popupConfig, popupOf, popupProblem, type SitePopupConfig } from "./popup-rules";
import type { SiteRow } from "./sites";
import { wallsConfig, wallsOf, type SiteWallConfig } from "./walls";
import { surveysFor, surveyWords, type SiteSurveyData } from "@/lib/feedback/site-config";

export type { SitePopupConfig };

/**
 * A site's configuration, what its script reads before it draws anything. Data only: the script sets every word as
 * text. It names no other site's pieces, no file's place in the store, and no person's address. `tracking` is the
 * pinned `track` module's data for this origin, or null. A site whose own switch asks for a privacy notice shows
 * nothing while it has none.
 */

export interface SitePieceField {
  name: string;
  label: string;
  required: boolean;
  auto: string;
}

export interface SitePiece {
  kind: "form" | "guide";
  key: string;
  title: string;
  intro: string;
  button: string;
  fields: SitePieceField[];
  /**
   * Ticks a guide's newsletter form asks, never ticked for anyone, each with the hidden fields it posts beside it
   * (`lib/forms/extras.ts`). Absent: none.
   */
  questions?: ReadonlyArray<{ name: string; value: string; label: string; hidden: ReadonlyArray<FormExtra> }>;
  /** Unticked, never required; or null. */
  box?: string | null;
  /** A guide's newsletter that comes with it (the default): the line beside the button, or null. */
  also?: string | null;
  way?: string;
  /** Its width and height go too, so the page keeps its room. */
  cover?: string;
  coverSize?: [number, number] | null;
  after: string;
  /** Its frame passes them on from `location.search`. */
  keep?: string[];
  started: string;
  honeypot: string;
  captcha: { provider: string; siteKey: string } | null;
  state: "open" | "closed" | "archived";
}

export interface SiteConfig {
  v: 1;
  company: { name: string };
  colours: Record<string, string>;
  privacy: string;
  words: ReturnType<typeof siteWords> & { survey: ReturnType<typeof surveyWords> };
  pieces: SitePiece[];
  /** Only while it has a piece the site shows, a heading and a privacy notice; else null. */
  popup: SitePopupConfig | null;
  tracking: unknown;
  /** One with none that may be used now is left out. */
  walls: SiteWallConfig[];
  surveys: SiteSurveyData[];
  /**
   * A sign-up form's frame: the origin its messages are taken from, and the two kinds of message the contract has
   * (`pampasFrameMessageSchema`). Null while Pampas is not connected. The loader's text names no product, so the kinds
   * arrive here.
   */
  frames: { from: string; height: "pampas:height"; sent: "pampas:submitted" } | null;
}

const AUTOCOMPLETE: Record<string, string> = { first_name: "given-name", last_name: "family-name", company: "organization" };
const fieldOf = (f: FormField): SitePieceField => ({ name: f.field === "attribute" ? `attr:${f.key}` : f.field, label: f.label, required: f.required, auto: AUTOCOMPLETE[f.field] ?? "off" });

export function siteWords() {
  const [checkBefore, checkAfter] = PUBLIC_FORM_COPY.check("\u0000").split("\u0000") as [string, string];
  return {
    email: PUBLIC_FORM_COPY.email,
    optional: "(optional)",
    choose: PUBLIC_FORM_COPY.choose,
    privacy: GUIDE_REQUEST_COPY.privacy,
    trap: "Leave this empty",
    form: {
      captcha: PUBLIC_FORM_COPY.captcha,
      tooMany: `${PUBLIC_FORM_COPY.tooMany.title}. ${PUBLIC_FORM_COPY.tooMany.body}`,
      checkTitle: PUBLIC_FORM_COPY.checkTitle,
      checkBefore,
      checkAfter,
      doneTitle: PUBLIC_FORM_COPY.doneTitle,
      closed: PUBLIC_FORM_COPY.closed,
      archived: PUBLIC_FORM_COPY.archived,
    },
    guide: {
      captcha: GUIDE_REQUEST_COPY.captcha,
      tooMany: GUIDE_REQUEST_COPY.tooMany,
      doneTitle: GUIDE_REQUEST_COPY.doneTitle,
      downloadNow: GUIDE_REQUEST_COPY.downloadNow,
      closed: { body: GUIDE_REQUEST_COPY.closed },
      archived: { body: GUIDE_REQUEST_COPY.archived },
    },
    // The pop-up's own two buttons: a close button named Close, and a plain decline no company can reword (D15).
    popup: { close: "Close", decline: "No thanks" },
  };
}

export function siteColours(companyAccent: string | null): Record<string, string> {
  const colours = pageColours({ accent: "brand", background: "white" }, companyAccent);
  return { accent: colours.accent, on: colours.onAccent, ink: colours.ink, muted: colours.muted, line: colours.line, field: colours.fieldLine, error: colours.error, surface: colours.surface, focus: colours.focus };
}

/** Null when this build has no such module. */
async function trackingOf(modules: readonly SiteModule[], origin: string): Promise<unknown> {
  const track = modules.find((m) => m.name === "track");
  if (!track) return null;
  return (await track.config(origin)) ?? null;
}

/**
 * The configuration a live site's script reads, for a request from one of its origins. `preview` is the site's own
 * page: every piece the site lists, whether or not it has a privacy notice yet, and no pop-up.
 */
export async function siteConfig(db: Db, site: SiteRow, origin: string, modules: readonly SiteModule[] = SITE_MODULES, now: Date = new Date(), opts: { preview?: boolean } = {}): Promise<SiteConfig> {
  // Shown without a privacy notice unless the site's own switch refuses to. The site's own notice, else Site
  // tracking's, held 30 seconds, so a visitor's request never waits on it.
  const privacy = site.privacyUrl || ((await rulesNow(db)).privacyUrl ?? "");
  const shows = privacy !== "" || !site.needsPrivacyNotice || opts.preview === true;
  const [page, formRows, guideRows, own, walls, surveys] = await Promise.all([
    pageSite(db),
    shows && site.formIds.length ? formViews(db, site.formIds) : Promise.resolve([]),
    shows && site.guideIds.length ? guideViews(db, site.guideIds, now) : Promise.resolve({}),
    trackingOf(modules, origin),
    // Walls ask for nobody's address, so they show without a privacy notice.
    wallsConfig(db, wallsOf(site.walls)),
    // An answer names nobody unless the visitor is someone we know.
    opts.preview ? Promise.resolve([]) : surveysFor(db, site.id, now),
  ]);
  const company = page.company.name;
  // And the other way round: Site tracking's card links to this site's notice while Site tracking has none of its own.
  const tracking = own && typeof own === "object" && "privacy" in own && !own.privacy && privacy ? { ...(own as object), privacy } : own;
  const pub = captchaPublic();
  const captcha = (on: boolean | undefined) => (on && pub ? { provider: pub.provider, siteKey: pub.siteKey } : null);
  const covers = Object.values(guideRows as Record<string, { cover: string }>)
    .map((g) => g.cover)
    .filter((c) => OWN_IMAGE.test(c))
    .map((c) => c.slice("/api/public/images/".length));
  const sizes = covers.length ? await db.select({ name: images.name, width: images.width, height: images.height }).from(images).where(inArray(images.name, covers)) : [];
  const sizeOf = (cover: string): [number, number] | null => {
    const found = sizes.find((x) => cover.endsWith(`/${x.name}`));
    return found ? [found.width, found.height] : null;
  };
  // Read once per form.
  const boxForms = [...new Set(Object.values(guideRows as Record<string, { topicBox: { formId: string } | null }>).flatMap((g) => (g.topicBox ? [g.topicBox.formId] : [])))];
  const boxRows = boxForms.length ? await db.select({ id: forms.id, asksAds: forms.asksAds }).from(forms).where(inArray(forms.id, boxForms)) : [];
  const guideQuestions = new Map(await Promise.all(boxRows.map(async (f) => [f.id, await formQuestions(db, f)] as const)));
  const pieces: SitePiece[] = [];
  const keys = new Map<string, string>();
  const keeps = formRows.length ? await db.select({ id: forms.id, addressFields: forms.addressFields, buttonLabel: forms.buttonLabel }).from(forms).where(inArray(forms.id, formRows.map((f) => f.id))).orderBy(asc(forms.id)) : [];
  for (const id of shows ? site.formIds : []) {
    const f = formRows.find((r) => r.id === id);
    if (!f) continue;
    keys.set(`form:${id}`, f.key);
    const own = keeps.find((k) => k.id === id);
    const keep = own?.addressFields.map((a) => a.param) ?? [];
    // What a guide's piece draws is a form's Pampas form's own: only the pop-up's opener on a phone wears the button's words.
    pieces.push({ kind: "form", key: f.key, title: f.title, intro: "", button: own?.buttonLabel || "Sign up", fields: [], ...(keep.length ? { keep } : {}), after: "", started: "", honeypot: "", captcha: null, state: f.state });
  }
  for (const id of shows ? site.guideIds : []) {
    const g = (guideRows as Record<string, Awaited<ReturnType<typeof guideViews>>[string]>)[id];
    if (!g) continue;
    keys.set(`guide:${id}`, g.key);
    pieces.push({
      kind: "guide",
      key: g.key,
      title: g.title,
      intro: g.description,
      button: g.buttonLabel,
      fields: g.fields.filter((f) => f.field !== "attribute").map(fieldOf),
      box: g.topicBox && g.newsletterAsk === "box" ? g.topicBox.wording : null,
      // The guide's newsletter is its form's sign-up: that form's ticks (the question about ads) are asked here too.
      ...(g.topicBox && guideQuestions.get(g.topicBox.formId)?.length ? { questions: guideQuestions.get(g.topicBox.formId) } : {}),
      also: g.topicBox && g.newsletterAsk !== "box" ? GUIDE_COPY.alsoGet(g.topicBox.topics) : null,
      way: GUIDE_COPY.deliveryNote[g.delivery],
      cover: OWN_IMAGE.test(g.cover) ? g.cover : "",
      coverSize: OWN_IMAGE.test(g.cover) ? sizeOf(g.cover) : null,
      after: g.afterMessage,
      started: startStamp(g.id, now.getTime()),
      honeypot: honeypotName(g.id),
      captcha: captcha(g.captcha),
      state: g.state,
    });
  }
  const pop = popupOf(site.popup);
  const popKey = pop.piece ? keys.get(`${pop.piece.kind}:${pop.piece.id}`) : undefined;
  let popup: SitePopupConfig | null = null;
  if (!opts.preview && site.popupOn && pop.piece && popKey && !popupProblem(pop, { ...site, privacyUrl: privacy })) {
    let size: [number, number] | null = null;
    if (pop.image) {
      const [img] = await db.select({ width: images.width, height: images.height }).from(images).where(inArray(images.name, [pop.image.slice("/api/public/images/".length)]));
      size = img ? [img.width, img.height] : null;
    }
    popup = popupConfig(pop, pop.piece.kind, popKey, size);
  }
  return {
    v: 1,
    company: { name: company },
    colours: siteColours(page.companyAccent),
    privacy,
    words: { ...siteWords(), survey: surveyWords(company) },
    pieces,
    popup,
    tracking,
    walls,
    surveys,
    frames: page.pampasOrigin ? { from: page.pampasOrigin, height: "pampas:height", sent: "pampas:submitted" } : null,
  };
}

/**
 * Note that the configuration answered this origin, at most once an hour per site and origin, so "Seen from your
 * site" says the paste worked. Held in memory between writes, and checked again in the update.
 */
const noted = new Map<string, number>();
export async function noteSeenFrom(db: Db, site: Pick<SiteRow, "id">, origin: string, now: Date = new Date()): Promise<void> {
  const key = `${site.id} ${origin}`;
  if (now.getTime() - (noted.get(key) ?? 0) < 3_600_000) return;
  noted.set(key, now.getTime());
  const at = now.toISOString();
  await db
    .update(sites)
    .set({ lastSeen: sql`${sites.lastSeen} || jsonb_build_object(${origin}::text, ${at}::text)` })
    .where(and(eq(sites.id, site.id), sql`((${sites.lastSeen} ->> ${origin}::text) IS NULL OR (${sites.lastSeen} ->> ${origin}::text)::timestamptz < ${at}::timestamptz - interval '1 hour')`));
}

/** For tests. */
export function forgetSeenNotes(): void {
  noted.clear();
}
