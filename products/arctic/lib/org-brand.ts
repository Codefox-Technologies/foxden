import "server-only";
import { overCompanyBrand, type WorkspaceBrand } from "@codefox/shared/contracts/workspace-profile.ts";
import { checkLogo, logoDataUrl, parseDataUrl, type RasterLogoType } from "@codefox/shared/files/logo.ts";
import { getDb } from "./db";
import { config } from "./app-config";
import { resolveAssistant } from "./assistant";
import { brand, type BrandIdentity } from "./brand";
import { PLAYGROUND_NOTETAKER_REFUSAL, PlaygroundClosedError, playgroundOn } from "./playground";
import { defaultOrgId, getOrgRecord } from "./tenancy";
import { companyBrand, companyName } from "./workspace-profile";

/**
 * One org's name, picture and logo over the install's own (`lib/brand.ts`). The accent colour is not an org's
 * to choose: focus ring and selection are measured for contrast against their surfaces. The chat handle
 * follows a renamed workspace, by the rule bot-service uses too (`handleForBrand` in
 * bot-service/src/brand.ts). Without DATABASE_URL a process Map stands in.
 */

/** Meet and Teams cut a name well past this. */
export const ORG_BOT_NAME_MAX = 60;

/** Decoded bytes. The image rides inline in the dispatch to bot-service, which shares no disk with the app. */
export const ORG_BOT_IMAGE_MAX_BYTES = 512 * 1024;

/** No SVG: this image is drawn into a live call, and an SVG can carry script. */
export const ORG_BOT_IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;

/** It has to fit beside the logo in a 260px sidebar, so a longer one is refused rather than cut. */
export const ORG_PRODUCT_NAME_MAX = 32;

export const ORG_BYLINE_MAX = 48;

/** NULL inherits, this value hides, anything else replaces. The settings form sends it; nobody types it. */
export const ORG_BYLINE_NONE = "none";

/** Decoded bytes. It rides in the HTML of every page as a data: URL, so this is a page-weight limit. */
export const ORG_MARK_IMAGE_MAX_BYTES = 256 * 1024;

/** No SVG, for the tile's reason. Not shared with the tile's list: the two only happen to agree. */
export const ORG_MARK_IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;

export interface OrgBrandingRow {
  /** Null: the install's default name. */
  botName: string | null;
  /** Null: the install's tile. */
  botImage: string | null;
  /** Null: the install's name (`BRAND_NAME`). */
  productName?: string | null;
  /** A data: URL. Null: the install's mark. */
  markImage?: string | null;
  /** Null inherits, `ORG_BYLINE_NONE` hides, anything else replaces. */
  byline?: string | null;
  updatedAt?: string | null;
  updatedBy?: string | null;
}

export interface OrgBotIdentity {
  /** Never empty. */
  botName: string;
  /** A data: URL, or null for the shipped tile. */
  botImage: string | null;
  custom: { botName: boolean; botImage: boolean };
  defaultBotName: string;
}

export type Validated<T> = { ok: true; value: T } | { ok: false; error: string };

const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

/** Typed into the meeting's name field, where a newline could submit it half-typed. */
export function validateBotName(input: unknown): Validated<string | null> {
  if (input === null) return { ok: true, value: null };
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
 * A data: URL only, never an address to fetch, so nothing rendered later comes from an origin a tenant can
 * change. The decoded bytes are measured, not the string.
 */
function validateRasterDataUrl(
  input: unknown,
  field: string,
  types: readonly string[],
  maxBytes: number
): Validated<string | null> {
  if (input === null) return { ok: true, value: null };
  if (typeof input !== "string") return { ok: false, error: `${field} must be a string or null` };
  const value = input.trim();
  if (!value) return { ok: true, value: null };
  const parsed = parseDataUrl(value);
  if (!parsed) return { ok: false, error: `${field} must be a base64 data: URL` };
  if (!types.includes(parsed.claimed)) {
    return { ok: false, error: `${field} must be one of: ${types.join(", ")}` };
  }
  // The type is read from the bytes, so an SVG labelled image/png is refused.
  const checked = checkLogo(parsed.bytes, { types: types as readonly RasterLogoType[], maxBytes });
  if (!checked.ok) {
    if (checked.reason === "empty") return { ok: false, error: `${field} is empty` };
    if (checked.reason === "too_large") return { ok: false, error: `${field} must be under ${Math.round(maxBytes / 1024)} KB` };
    return { ok: false, error: `${field} must be one of: ${types.join(", ")}` };
  }
  return { ok: true, value: logoDataUrl(parsed.bytes, checked.type) };
}

export function validateBotImage(input: unknown): Validated<string | null> {
  return validateRasterDataUrl(input, "botImage", ORG_BOT_IMAGE_TYPES, ORG_BOT_IMAGE_MAX_BYTES);
}

export function validateMarkImage(input: unknown): Validated<string | null> {
  return validateRasterDataUrl(input, "markImage", ORG_MARK_IMAGE_TYPES, ORG_MARK_IMAGE_MAX_BYTES);
}

/** Single-line: it is the document title too. */
export function validateProductName(input: unknown): Validated<string | null> {
  if (input === null) return { ok: true, value: null };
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
 * Null or empty inherits, `ORG_BYLINE_NONE` hides. An org's text never gets the parent orange: `splitByline`
 * (lib/brand.ts) gives it only to the word "Codefox".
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

function resolveOrgBotIdentity(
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

/** An org that renamed only its workspace must not send "Arctic Notetaker" into its customer's call. */
function orgDefaultBotName(row: OrgBrandingRow | null, base: BrandIdentity): string {
  return row?.productName ? `${row.productName} Notetaker` : base.botName;
}

/**
 * The shipped lockups have "ARCTIC MEET" in their paths, so an org with its own name drops them and the
 * descriptor. `handle` follows the rename as bot-service derives it, so chat replies name the trigger that
 * works in the call.
 */
function resolveOrgBrand(
  row: OrgBrandingRow | null,
  base: BrandIdentity,
  company: WorkspaceBrand | null = null
): BrandIdentity {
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
    mark: orgMark(row, company) ?? base.mark,
    lockupLight: renamed ? null : base.lockupLight,
    lockupDark: renamed ? null : base.lockupDark,
  };
}

/**
 * The org's own upload, else the company's from Codefox Admin (the home organization only), else null for the
 * install's mark.
 */
function orgMark(row: OrgBrandingRow | null, company: WorkspaceBrand | null): string | null {
  return overCompanyBrand({ logoUrl: row?.markImage }, company).logoUrl;
}

type BylineMode = "default" | "custom" | "none";

export interface OrgWorkspaceView {
  productName: string;
  /** null when it shows the install's mark. */
  markImage: string | null;
  /** Empty when hidden. */
  byline: string;
  bylineMode: BylineMode;
  custom: { productName: boolean; markImage: boolean; byline: boolean };
  /** `markFromCompany`: the default logo is the company's, from Codefox Admin. */
  defaults: { productName: string; byline: string; mark: string; markFromCompany: boolean };
}

export function resolveOrgWorkspace(
  row: OrgBrandingRow | null,
  base: BrandIdentity,
  company: WorkspaceBrand | null = null
): OrgWorkspaceView {
  const identity = resolveOrgBrand(row, base, company);
  const companyMark = orgMark(null, company);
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
    defaults: {
      productName: base.name,
      byline: base.byline,
      mark: companyMark ?? base.mark,
      markFromCompany: companyMark !== null,
    },
  };
}

// Shared across route bundles and hot reloads; single process.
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
  // The playground has no branding: a row written by any path must never reach a call.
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

/** `undefined` leaves a field alone, `null` clears it: merged, saving one field would reset the others. */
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

/** Without an `orgId` (an old meeting) the install's default. */
export async function orgBotIdentity(orgId?: string | null): Promise<OrgBotIdentity> {
  const row = await getOrgBranding(orgId || defaultOrgId()).catch(() => null);
  return resolveOrgBotIdentity(row, orgDefaultBotName(row, brand()));
}

/**
 * With no org (before sign-in) it is the install's home org, the first `ALLOWED_EMAIL_DOMAINS` entry: a
 * single-client install brands itself in Settings, not in env.
 */
export async function orgBrand(orgId?: string | null): Promise<BrandIdentity> {
  const id = orgId || defaultOrgId();
  const row = await getOrgBranding(id).catch(() => null);
  let orgName: string | undefined;
  try {
    orgName = (await getOrgRecord(id))?.name || undefined;
  } catch {
    /* No org row yet: callers fall back to "your organization". */
  }
  // With Codefox Admin connected the home org's name is Admin's.
  orgName = companyName(id, orgName);
  // For the whole install; absent unless an operator set them.
  const assistant = resolveAssistant(config);
  return {
    ...resolveOrgBrand(row, brand(), companyBrand(id)),
    orgName,
    ...(assistant.name ? { assistantName: assistant.name } : {}),
    ...(assistant.chatUrl ? { assistantChatUrl: assistant.chatUrl } : {}),
  };
}
