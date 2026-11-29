/**
 * The organisation's brand (design §10): its own name, logo, accent and paper size, which its PDFs wear,
 * and (phase 2's rooms) a room's default look. It is the organisation's, never Codefox's: one with
 * nothing set prints in Library's own look, its name the organisation's. Only an admin changes it
 * (Settings, Brand), and each change is audited.
 */
import { checkLogo } from "@codefox/shared/files/logo.ts";
import { and, eq, isNull } from "drizzle-orm";
import { env } from "@/lib/config/env";
import type { DbOrTx } from "@/lib/db/client";
import { audit, brands, organisations, users, type LogoType, type Paper } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { companyName } from "@/lib/settings/company";
import type { Viewer } from "@/lib/spaces/access";

export const PAPERS: readonly Paper[] = ["A4", "Letter"];
export const LOGO_TYPES: readonly LogoType[] = ["image/png", "image/jpeg", "image/webp"];
const ACCENT = /^#[0-9a-f]{6}$/;

export interface Brand {
  /** What the PDFs name: the brand's own, else the organisation's. */
  name: string;
  /** Set by an admin, or null (then the PDFs name the organisation). */
  ownName: string | null;
  organisationName: string;
  /** `#rrggbb`, or null for Library's own accent. */
  accent: string | null;
  paper: Paper;
  logo: { type: LogoType; sha256: string } | null;
}

/** A refusal written for the admin who made it. */
export class BrandRefusal extends Error {}

export const logoMaxBytes = () => env().LIBRARY_BRAND_LOGO_KB * 1024;

export type LogoRead = { ok: true; type: LogoType; sha256: string } | { ok: false; message: string };

/**
 * The one check every logo passes, wherever it is set (the brand, a room, a space, a record's brand kit): a PNG,
 * JPEG or WebP read by its own bytes, never by what it says it is, up to LIBRARY_BRAND_LOGO_KB. Never an SVG: a
 * logo is drawn in PDFs, rooms and rows, where an image that carries script has no business.
 */
export async function readLogo(bytes: Buffer): Promise<LogoRead> {
  // The suite's one logo check (`@codefox/shared/files/logo.ts`): the type read from the bytes, the cap the operator set.
  const checked = checkLogo(bytes, { types: LOGO_TYPES, maxBytes: logoMaxBytes() });
  if (checked.ok) return { ok: true, type: checked.type as LogoType, sha256: checked.sha256 };
  if (checked.reason === "empty") return { ok: false, message: "Choose an image for the logo." };
  if (checked.reason === "too_large") return { ok: false, message: `A logo is at most ${env().LIBRARY_BRAND_LOGO_KB} KB.` };
  return { ok: false, message: "A logo is a PNG, JPEG or WebP image." };
}

/** The organisation's brand, with Library's defaults for whatever it has not set. */
export async function brandOf(db: DbOrTx, organisationId: string): Promise<Brand> {
  const [row] = await db
    .select({ name: brands.name, accent: brands.accent, paper: brands.paper, logoType: brands.logoType, logoSha256: brands.logoSha256 })
    .from(organisations)
    .leftJoin(brands, eq(brands.organisationId, organisations.id))
    .where(eq(organisations.id, organisationId));
  // The company's one name (Admin's while connected), so Settings, Brand and a PDF say what Company says.
  const company = await companyName(db, organisationId);
  return {
    name: row?.name ?? company,
    ownName: row?.name ?? null,
    organisationName: company,
    accent: row?.accent ?? null,
    paper: row?.paper ?? "A4",
    logo: row?.logoType && row.logoSha256 ? { type: row.logoType, sha256: row.logoSha256 } : null,
  };
}

/** The logo's bytes, for a PDF and for Settings' preview (`/api/brand/logo`). */
export async function brandLogo(db: DbOrTx, organisationId: string): Promise<{ bytes: Buffer; type: LogoType; sha256: string } | null> {
  const [row] = await db.select({ logo: brands.logo, type: brands.logoType, sha256: brands.logoSha256 }).from(brands).where(eq(brands.organisationId, organisationId));
  return row?.logo && row.type && row.sha256 ? { bytes: Buffer.from(row.logo), type: row.type, sha256: row.sha256 } : null;
}

/** The brand as a data URL for a page the renderer prints: it reaches nothing, so nothing is linked. */
export async function logoDataUrl(db: DbOrTx, organisationId: string): Promise<string | null> {
  const logo = await brandLogo(db, organisationId);
  return logo ? `data:${logo.type};base64,${logo.bytes.toString("base64")}` : null;
}

async function requireAdmin(tx: DbOrTx, viewer: Viewer): Promise<void> {
  // Asked of the row, not the session: a role changed since the page was drawn counts.
  const [me] = await tx.select({ role: users.role }).from(users).where(and(eq(users.id, viewer.id), eq(users.organisationId, viewer.organisationId), eq(users.kind, "person"), isNull(users.deactivatedAt)));
  if (me?.role !== "admin") throw new BrandRefusal("Only a manager changes the organisation's brand.");
}

export interface BrandInput {
  name: string | null;
  accent: string | null;
  paper: string;
}

/** The name, accent and paper, as an admin set them: blank is unset. */
export function parseBrand(input: BrandInput): { name: string | null; accent: string | null; paper: Paper } {
  const name = input.name?.replace(/\s+/g, " ").trim() || null;
  if (name && name.length > 120) throw new BrandRefusal("A brand name is at most 120 characters.");
  const accent = input.accent?.trim().toLowerCase() || null;
  if (accent && !ACCENT.test(accent)) throw new BrandRefusal("The accent is a colour written #rrggbb, such as #832d46.");
  const paper = PAPERS.find((p) => p === input.paper);
  if (!paper) throw new BrandRefusal("The paper size is A4 or Letter.");
  return { name, accent, paper };
}

async function upsert(db: DbOrTx, viewer: Viewer, set: Partial<typeof brands.$inferInsert>, action: string, detail: Record<string, unknown>): Promise<void> {
  await db.transaction(async (tx) => {
    await requireAdmin(tx, viewer);
    await tx
      .insert(brands)
      .values({ organisationId: viewer.organisationId, ...set, updatedBy: viewer.id })
      .onConflictDoUpdate({ target: brands.organisationId, set: { ...set, updatedBy: viewer.id, updatedAt: new Date() } });
    await tx.insert(audit).values({ id: newId("aud"), organisationId: viewer.organisationId, actorId: viewer.id, action, subjectKind: "organisation", subjectId: viewer.organisationId, detail });
  });
}

/** An admin's name, accent and paper for the organisation. */
export async function setBrand(db: DbOrTx, viewer: Viewer, input: BrandInput): Promise<void> {
  const parsed = parseBrand(input);
  await upsert(db, viewer, parsed, "brand.set", parsed);
}

/**
 * An admin's logo (a PNG, JPEG or WebP, read by its bytes, up to LIBRARY_BRAND_LOGO_KB), or null to
 * remove it. Never an SVG: a logo is drawn in PDFs and rooms, where an image that carries script has no
 * business.
 */
export async function setBrandLogo(db: DbOrTx, viewer: Viewer, bytes: Buffer | null): Promise<void> {
  if (bytes === null) return upsert(db, viewer, { logo: null, logoType: null, logoSha256: null }, "brand.logo_removed", {});
  const read = await readLogo(bytes);
  if (!read.ok) throw new BrandRefusal(read.message);
  await upsert(db, viewer, { logo: bytes, logoType: read.type, logoSha256: read.sha256 }, "brand.logo_set", { type: read.type, size: bytes.length, sha256: read.sha256 });
}
