import "server-only";
import { checkLogo, logoDataUrl, parseDataUrl, type RasterLogoType } from "@codefox/shared/files/logo.ts";
import { getDb } from "./db";
import { config } from "./app-config";
import { resolveAssistant } from "./assistant";
import { brand, type BrandIdentity } from "./brand";
import { PLAYGROUND_NOTETAKER_REFUSAL, PlaygroundClosedError, playgroundOn } from "./playground";
import { defaultOrgId, getOrgRecord } from "./tenancy";
import { companyName } from "./workspace-profile";

/**
 * Per-org identity — the multi-tenant half of `lib/brand.ts`.
 *
 * `brand()` resolves the INSTALL's identity from env, which is right for a
 * white-labelled deployment and wrong for a shared one: on meet.codefox.ai
 * every tenant gets the same "Arctic" wordmark and the same "Arctic Notetaker"
 * in their attendee list, because both are baked into the container. This
 * module is the override layer — one row per org, edited from Settings by an
 * org admin, falling back to the env identity for every org that has never
 * touched it.
 *
 * Two halves, and they are separate settings pages because they are separate
 * audiences:
 *
 *  - **The notetaker** (`botName`, `botImage`) — what a participant on the
 *    other side of a call sees: the roster entry and the camera tile.
 *  - **The workspace** (`productName`, `markImage`, `byline`) — what the org's
 *    own people see: the wordmark and logo in the app chrome, the tab title,
 *    the favicon, and the header of every share email that leaves the install.
 *
 * What stays install-level, deliberately:
 *
 *  - **The chat handle's install default** (`BRAND_HANDLE`). An org that
 *    renames its workspace is addressed by that name in its calls ("Acme meet"
 *    answers to "@acmemeet"): bot-service derives the handle from the
 *    dispatched `brandName` (`handleForBrand` in bot-service/src/brand.ts),
 *    and `resolveOrgBrand` derives the same one here for the app's own chat
 *    replies. "@arctic" and the install's handle keep working in every call.
 *  - **The accent colour.** Arctic's focus ring and selection bar are measured
 *    against the surfaces they sit on (see AGENTS.md's contrast contract, and
 *    lib/focus-ring.test.ts); a tenant-chosen hue would walk straight past
 *    those gates. A palette needs its own contrast pass, not a colour picker.
 *
 * Storage lives in `org_branding` (lib/schema.pg.sql). With no DATABASE_URL
 * the values are held in a process Map, matching how `lib/db.ts` degrades: the
 * app still works end-to-end with zero setup, it just forgets on restart.
 */

/**
 * Longest bot name we'll accept. Meet/Teams name fields truncate well past
 * this; the cap exists so a roster entry stays readable, not to fit a column.
 */
export const ORG_BOT_NAME_MAX = 60;

/**
 * Largest tenant tile image, in bytes of DECODED image data.
 *
 * The image is not stored as a file: it rides inline (as a data: URL) in the
 * dispatch payload to bot-service, which shares no filesystem with the app.
 * 512 KB is far more than a tile render needs at 640x360 and small enough that
 * an ordinary POST body carries it without ceremony.
 */
export const ORG_BOT_IMAGE_MAX_BYTES = 512 * 1024;

/**
 * Raster formats a canvas can draw and every browser can preview. No SVG: the
 * tile draws this image into a canvas that is then captureStream'd into a live
 * call, and SVG is a script-bearing document, not a picture.
 */
export const ORG_BOT_IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;

/**
 * Longest workspace name we'll accept.
 *
 * Shorter than the bot's cap because this one has to survive the chrome: it is
 * the wordmark beside the logo in a 260px sidebar and the leading half of the
 * tab title. Names past this don't get truncated somewhere ugly — they get
 * refused at the field, which is the honest answer.
 */
export const ORG_PRODUCT_NAME_MAX = 32;

/** Longest attribution line. One short phrase — "by Northwind", not a tagline. */
export const ORG_BYLINE_MAX = 48;

/**
 * The literal that hides attribution entirely, mirroring `BRAND_BYLINE=none`.
 *
 * One convention for the env layer and the org layer: NULL inherits, this
 * value hides, anything else replaces. Nobody types it — the settings form
 * sends it when the admin picks "Don't show one".
 */
export const ORG_BYLINE_NONE = "none";

/**
 * Largest workspace logo, in bytes of DECODED image data.
 *
 * Half the bot tile's cap, and for the opposite reason: the tile is drawn at
 * 640x360 into a video stream, while this renders at 24-40 CSS pixels of
 * chrome and as a favicon. 256 KB is a generous 4x raster of the largest
 * placement, and it rides in the HTML of every page (it is a data: URL held in
 * the brand context), so the cap is a page-weight decision as much as a
 * storage one.
 */
export const ORG_MARK_IMAGE_MAX_BYTES = 256 * 1024;

/**
 * Raster only, same as the tile and for the same reason: an uploaded SVG is a
 * document, not a picture. Kept as its own list rather than shared with the
 * tile — the two limits happen to agree today, and nothing says a logo and a
 * video-frame render must keep agreeing.
 */
export const ORG_MARK_IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;

export interface OrgBrandingRow {
  /** Null = this org has never renamed the bot; use the install default. */
  botName: string | null;
  /** Null = this org ships no art; the bot uses the install's tile renders. */
  botImage: string | null;
  /** Null = this org runs under the install's name (env `BRAND_NAME`). */
  productName?: string | null;
  /** Uploaded logo as a data: URL. Null = the install's mark. */
  markImage?: string | null;
  /** Null inherits, `ORG_BYLINE_NONE` hides, anything else replaces. */
  byline?: string | null;
  updatedAt?: string | null;
  updatedBy?: string | null;
}

export interface OrgBotIdentity {
  /** The name the bot joins calls with, for this org. Always a real string. */
  botName: string;
  /** Tenant tile art as a data: URL, or null for the shipped Arctic renders. */
  botImage: string | null;
  /** What this org has actually overridden — what Settings renders as "custom". */
  custom: { botName: boolean; botImage: boolean };
  /** The install-wide name, so the UI can say what "reset" goes back to. */
  defaultBotName: string;
}

export type Validated<T> = { ok: true; value: T } | { ok: false; error: string };

/** Control characters, which a single-line roster name may not contain. */
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

/**
 * A roster name is typed into a live meeting's name field, so it is single-line
 * text and nothing else: a newline would either be swallowed by the field or
 * submit it half-typed.
 */
export function validateBotName(input: unknown): Validated<string | null> {
  if (input === null) return { ok: true, value: null }; // explicit "back to default"
  if (typeof input !== "string") return { ok: false, error: "botName must be a string or null" };
  const value = input.trim();
  if (!value) return { ok: true, value: null };
  if (value.length > ORG_BOT_NAME_MAX) {
    return { ok: false, error: `botName must be ${ORG_BOT_NAME_MAX} characters or fewer` };
  }
  if (CONTROL_CHARS.test(value)) {
    return { ok: false, error: "botName must be a single line of plain text" };
  }
  return { ok: true, value };
}

/**
 * Accept a data: URL of an allowed raster type, under the size cap.
 *
 * A data: URL, not an http one, and that is the security-relevant half: the
 * bytes are decided here, once, by an authenticated admin — nothing the app or
 * the bot later renders is fetched from an origin a tenant can point somewhere
 * else. Base64 is re-decoded rather than trusted: the declared length of a
 * string is not the size of the image inside it.
 */
function validateRasterDataUrl(
  input: unknown,
  field: string,
  types: readonly string[],
  maxBytes: number
): Validated<string | null> {
  if (input === null) return { ok: true, value: null }; // explicit "back to the default"
  if (typeof input !== "string") return { ok: false, error: `${field} must be a string or null` };
  const value = input.trim();
  if (!value) return { ok: true, value: null };
  const parsed = parseDataUrl(value);
  if (!parsed) return { ok: false, error: `${field} must be a base64 data: URL` };
  if (!types.includes(parsed.claimed)) {
    return { ok: false, error: `${field} must be one of: ${types.join(", ")}` };
  }
  // The suite's one logo check (`@codefox/shared/files/logo.ts`): the type is read from the bytes, so an SVG
  // labelled image/png is refused, and the stored URL is labelled with what the bytes really are.
  const checked = checkLogo(parsed.bytes, { types: types as readonly RasterLogoType[], maxBytes });
  if (!checked.ok) {
    if (checked.reason === "empty") return { ok: false, error: `${field} is empty` };
    if (checked.reason === "too_large") return { ok: false, error: `${field} must be under ${Math.round(maxBytes / 1024)} KB` };
    return { ok: false, error: `${field} must be one of: ${types.join(", ")}` };
  }
  return { ok: true, value: logoDataUrl(parsed.bytes, checked.type) };
}

/** The bot's camera-tile art. */
export function validateBotImage(input: unknown): Validated<string | null> {
  return validateRasterDataUrl(input, "botImage", ORG_BOT_IMAGE_TYPES, ORG_BOT_IMAGE_MAX_BYTES);
}

/** The workspace logo — app chrome, favicon, share-email header. */
export function validateMarkImage(input: unknown): Validated<string | null> {
  return validateRasterDataUrl(input, "markImage", ORG_MARK_IMAGE_TYPES, ORG_MARK_IMAGE_MAX_BYTES);
}

/**
 * The workspace name. Single-line for the same reason the bot's is: it is set
 * as the document title and rendered inline beside the logo.
 */
export function validateProductName(input: unknown): Validated<string | null> {
  if (input === null) return { ok: true, value: null }; // explicit "back to the install name"
  if (typeof input !== "string") return { ok: false, error: "productName must be a string or null" };
  const value = input.trim();
  if (!value) return { ok: true, value: null };
  if (value.length > ORG_PRODUCT_NAME_MAX) {
    return { ok: false, error: `productName must be ${ORG_PRODUCT_NAME_MAX} characters or fewer` };
  }
  if (CONTROL_CHARS.test(value)) {
    return { ok: false, error: "productName must be a single line of plain text" };
  }
  return { ok: true, value };
}

/**
 * The attribution line. Three states, matching `BRAND_BYLINE`: null/empty
 * inherits the install's, `ORG_BYLINE_NONE` hides it, anything else replaces
 * it.
 *
 * Note what an org CAN'T do here: borrow the parent orange. `splitByline`
 * (lib/brand.ts) hands that colour only to the literal word "Codefox", because
 * it is a single reviewed 2.5:1 exception — every other attribution renders in
 * the surface's own ink, which is a contrast decision, not a styling one.
 */
export function validateOrgByline(input: unknown): Validated<string | null> {
  if (input === null) return { ok: true, value: null };
  if (typeof input !== "string") return { ok: false, error: "byline must be a string or null" };
  const value = input.trim();
  if (!value) return { ok: true, value: null };
  if (value.toLowerCase() === ORG_BYLINE_NONE) return { ok: true, value: ORG_BYLINE_NONE };
  if (value.length > ORG_BYLINE_MAX) {
    return { ok: false, error: `byline must be ${ORG_BYLINE_MAX} characters or fewer` };
  }
  if (CONTROL_CHARS.test(value)) {
    return { ok: false, error: "byline must be a single line of plain text" };
  }
  return { ok: true, value };
}

/** Row + install default → the identity a dispatch and the UI both read. */
export function resolveOrgBotIdentity(
  row: OrgBrandingRow | null,
  defaultBotName: string
): OrgBotIdentity {
  return {
    botName: row?.botName || defaultBotName,
    botImage: row?.botImage || null,
    custom: { botName: !!row?.botName, botImage: !!row?.botImage },
    defaultBotName,
  };
}

/**
 * What the bot is called for an org that has NOT named it.
 *
 * An org that renamed the workspace to "Northwind" and never opened the
 * notetaker page should not send "Arctic Notetaker" into its customer's call.
 * `resolveBrand` already derives `"<name> Notetaker"` from `BRAND_NAME` at the
 * env layer; this is the same derivation one level down.
 */
export function orgDefaultBotName(row: OrgBrandingRow | null, base: BrandIdentity): string {
  return row?.productName ? `${row.productName} Notetaker` : base.botName;
}

/**
 * Install identity + one org's overrides → the identity to render for that org.
 *
 * The rename rule is lifted straight from `resolveBrand`: the shipped lockup
 * SVGs have "ARCTIC MEET" drawn into their paths, so an org that takes its own
 * name drops the lockup art (chrome then renders the logo plus live text) and
 * drops the descriptor with it. Rendering someone else's word next to a
 * tenant's name is worse than rendering no word.
 *
 * `handle` follows a rename the same way bot-service derives it from the
 * dispatched `brandName` (lowercased, spaces dropped), so the app's chat
 * replies name the trigger the call actually shows.
 */
export function resolveOrgBrand(row: OrgBrandingRow | null, base: BrandIdentity): BrandIdentity {
  const renamed = !!row?.productName;
  const name = row?.productName || base.name;
  const byline =
    row?.byline == null ? base.byline : row.byline === ORG_BYLINE_NONE ? "" : row.byline;
  return {
    ...base,
    name,
    descriptor: renamed ? "" : base.descriptor,
    handle: renamed && name !== base.name ? name.toLowerCase().replace(/\s+/g, "") : base.handle,
    botName: row?.botName || orgDefaultBotName(row, base),
    byline,
    mark: row?.markImage || base.mark,
    lockupLight: renamed ? null : base.lockupLight,
    lockupDark: renamed ? null : base.lockupDark,
  };
}

/** How an org's attribution is set, which is what the settings form binds to. */
export type BylineMode = "default" | "custom" | "none";

/** The workspace half of a row, shaped for the settings page. */
export interface OrgWorkspaceView {
  /** Effective name — the org's own, or the install's. */
  productName: string;
  /** The org's own logo, or null when it renders the install's mark. */
  markImage: string | null;
  /** The org's attribution text. Empty when hidden or inherited-and-hidden. */
  byline: string;
  bylineMode: BylineMode;
  custom: { productName: boolean; markImage: boolean; byline: boolean };
  /** What "use the default" goes back to, so the UI can name it. */
  defaults: { productName: string; byline: string; mark: string };
}

export function resolveOrgWorkspace(
  row: OrgBrandingRow | null,
  base: BrandIdentity
): OrgWorkspaceView {
  const identity = resolveOrgBrand(row, base);
  return {
    productName: identity.name,
    markImage: row?.markImage || null,
    byline: identity.byline,
    bylineMode: row?.byline == null ? "default" : row.byline === ORG_BYLINE_NONE ? "none" : "custom",
    custom: {
      productName: !!row?.productName,
      markImage: !!row?.markImage,
      byline: row?.byline != null,
    },
    defaults: { productName: base.name, byline: base.byline, mark: base.mark },
  };
}

// Mirrors lib/db.ts's in-memory fallback: shared across route bundles and
// surviving HMR, non-persistent, single process.
const globalForMem = globalThis as unknown as { __recallOrgBrand?: Map<string, OrgBrandingRow> };
const mem: Map<string, OrgBrandingRow> =
  globalForMem.__recallOrgBrand ?? (globalForMem.__recallOrgBrand = new Map());

interface Row {
  bot_name: string | null;
  bot_image: string | null;
  product_name: string | null;
  mark_image: string | null;
  byline: string | null;
  updated_at: string | null;
  updated_by: string | null;
}

export async function getOrgBranding(orgId: string): Promise<OrgBrandingRow | null> {
  // The playground (lib/playground.ts) has no branding: whatever a row says, the notetaker and the workspace read as the
  // install's own, so a row written before the mode was on, or by any path, never reaches a call.
  if (playgroundOn()) return null;
  const db = getDb();
  if (!db) return mem.get(orgId) ?? null;
  const [row] = await db<Row[]>`
    select bot_name, bot_image, product_name, mark_image, byline, updated_at, updated_by
      from org_branding where org_id = ${orgId}`;
  if (!row) return null;
  return {
    botName: row.bot_name,
    botImage: row.bot_image,
    productName: row.product_name,
    markImage: row.mark_image,
    byline: row.byline,
    updatedAt: row.updated_at,
    updatedBy: row.updated_by,
  };
}

/**
 * Write one org's overrides. `undefined` on a field leaves it alone, `null`
 * clears it — the two are different requests ("I only changed the picture" vs
 * "put the name back"), and collapsing them would make every save of one field
 * silently reset the other.
 */
export async function setOrgBranding(
  orgId: string,
  patch: {
    botName?: string | null;
    botImage?: string | null;
    productName?: string | null;
    markImage?: string | null;
    byline?: string | null;
  },
  updatedBy: string
): Promise<OrgBrandingRow> {
  if (playgroundOn()) throw new PlaygroundClosedError(PLAYGROUND_NOTETAKER_REFUSAL);
  const current = (await getOrgBranding(orgId)) ?? { botName: null, botImage: null };
  const keep = <T>(patched: T | undefined, existing: T): T => (patched === undefined ? existing : patched);
  const next: OrgBrandingRow = {
    botName: keep(patch.botName, current.botName),
    botImage: keep(patch.botImage, current.botImage),
    productName: keep(patch.productName, current.productName ?? null),
    markImage: keep(patch.markImage, current.markImage ?? null),
    byline: keep(patch.byline, current.byline ?? null),
    updatedAt: new Date().toISOString(),
    updatedBy,
  };
  const db = getDb();
  if (!db) {
    mem.set(orgId, next);
    return next;
  }
  await db`
    insert into org_branding (org_id, bot_name, bot_image, product_name, mark_image, byline, updated_at, updated_by)
    values (${orgId}, ${next.botName}, ${next.botImage}, ${next.productName ?? null}, ${next.markImage ?? null},
            ${next.byline ?? null}, ${next.updatedAt ?? null}, ${updatedBy})
    on conflict (org_id) do update set
      bot_name = excluded.bot_name,
      bot_image = excluded.bot_image,
      product_name = excluded.product_name,
      mark_image = excluded.mark_image,
      byline = excluded.byline,
      updated_at = excluded.updated_at,
      updated_by = excluded.updated_by`;
  return next;
}

/**
 * The identity to join a call with, for one org. `orgId` is optional because
 * some dispatch paths (a legacy meeting row with no org) genuinely don't have
 * one — those get the install default, which is the pre-existing behaviour.
 */
export async function orgBotIdentity(orgId?: string | null): Promise<OrgBotIdentity> {
  const row = await getOrgBranding(orgId || defaultOrgId()).catch(() => null);
  return resolveOrgBotIdentity(row, orgDefaultBotName(row, brand()));
}

/**
 * The full identity to render for one org — env brand with this org's
 * overrides on top.
 *
 * No org (the pre-sign-in shell: /signin, a public share link, OAuth consent)
 * resolves to the install's home org — the first `ALLOWED_EMAIL_DOMAINS`
 * entry. A single-client install brands itself in Settings, not in env, so
 * falling back to bare env here put "Arctic" and "by Codefox" on its sign-in
 * page. An install whose home org never set branding is unchanged.
 */
export async function orgBrand(orgId?: string | null): Promise<BrandIdentity> {
  const id = orgId || defaultOrgId();
  const row = await getOrgBranding(id).catch(() => null);
  let orgName: string | undefined;
  try {
    orgName = (await getOrgRecord(id))?.name || undefined;
  } catch {
    /* no org row yet — callers fall back to "your organization" */
  }
  // With Codefox Admin connected the home org's name is Admin's
  // (lib/workspace-profile.ts); the stored one stays underneath.
  orgName = companyName(id, orgName);
  // Install-wide, not per org: both settings are absent unless an operator set
  // them, and absent keys leave the identity exactly as it was.
  const assistant = resolveAssistant(config);
  return {
    ...resolveOrgBrand(row, brand()),
    orgName,
    ...(assistant.name ? { assistantName: assistant.name } : {}),
    ...(assistant.chatUrl ? { assistantChatUrl: assistant.chatUrl } : {}),
  };
}
