import { randomUUID } from "node:crypto";
import { overCompanyBrand, type WorkspaceBrand } from "@codefox/shared/contracts/workspace-profile.ts";
import { checkLogo, logoDataUrl, parseDataUrl } from "@codefox/shared/files/logo.ts";
import { sql } from "drizzle-orm";
import type { StaffUser } from "@/lib/auth/types";
import { config } from "@/lib/config";
import type { Database } from "@/lib/db/client";
import { notFound } from "@/lib/domain/access";
import { AppError } from "@/lib/errors";
import { requireKnowledgeInbox } from "@/lib/knowledge/service";
import { contrastRatio, DEFAULT_ACCENT, inkFor, isHexColour } from "./accent";
import { embedOriginsMax } from "./config";
import { resolveCopy, validateCopy } from "./copy";
import { normaliseOrigin } from "./origins";
import { invalidatePolicy } from "./policy-cache";
import type { EmbedAppearance, EmbedSettings, EmbedSettingsInput, EmbedSettingsView } from "./types";
import { organisationName, workspaceBrand } from "@/lib/org";

export const EMBED_DEFAULTS = {
  greeting: "Let’s talk.",
  introHeading: "How can we help?",
  introBody: "Introduce yourself, then send a message. You can return to this conversation in this browser.",
  startLabel: "Start conversation",
  waitingLine: "Your message is with the team. Replies appear here.",
  resolvedLine: "Conversation resolved. Send a message to reopen it.",
  workingLine: "The agent is preparing a reply…",
  emailField: "optional" as const,
  launcherPosition: "right" as const,
};
const LIMITS = { title: 60, greeting: 120, introHeading: 80, introBody: 300, startLabel: 40, waitingLine: 160, resolvedLine: 160, workingLine: 160 } as const;
const MARK_TYPES = ["image/png", "image/jpeg", "image/webp"];
export const MARK_IMAGE_MAX_BYTES = 256 * 1024;
const COPY_FIELDS = ["greeting", "introHeading", "introBody", "startLabel", "waitingLine", "resolvedLine", "workingLine"] as const;

export function instanceOrigin(): string {
  return new URL(config().BASE_URL).origin;
}

export function snippetFor(slug: string): string {
  return `<script src="${instanceOrigin()}/embed.js" data-inbox="${slug}" async></script>`;
}

/**
 * What a visitor sees. The accent and the mark are the inbox's own where it set one, else the company's brand from
 * Codefox Admin, else Culpeo's accent and no mark. The company's
 * brand comes from memory (`workspaceBrand`), so Admin is on no request's path, and it is null running alone. The
 * company's mark is an address on Admin, where the inbox's own is a `data:` URL.
 */
export function appearanceOf(settings: EmbedSettings, organisation = organisationName(), company: WorkspaceBrand | null = workspaceBrand()): EmbedAppearance {
  const brand = overCompanyBrand({ accent: settings.accent, logoUrl: settings.markImage }, company);
  const accent = (brand.accent ?? DEFAULT_ACCENT).toUpperCase();
  return {
    title: settings.title ?? organisation, accent, ink: inkFor(accent), position: settings.launcherPosition,
    greeting: settings.greeting, introHeading: settings.introHeading, introBody: settings.introBody, startLabel: settings.startLabel,
    waitingLine: settings.waitingLine, resolvedLine: settings.resolvedLine, workingLine: settings.workingLine, emailField: settings.emailField, markImage: brand.logoUrl,
    copy: resolveCopy(settings.copy),
  };
}

export { launcherOf } from "./protocol";

// The hosted page for a slug that has no inbox still renders (the start form then reports the address is wrong).
export function defaultAppearance(): EmbedAppearance {
  return appearanceOf({ inboxId: "", revision: 0, allowedOrigins: [], title: null, accent: null, markImage: null, copy: {}, ...EMBED_DEFAULTS });
}

type Row = { inbox_id: string; revision: string | number; allowed_origins: string[]; title: string | null; greeting: string; intro_heading: string; intro_body: string; start_label: string; waiting_line: string; resolved_line: string; working_line: string; email_field: EmbedSettings["emailField"]; accent: string | null; launcher_position: EmbedSettings["launcherPosition"]; mark_image: string | null; copy: Record<string, string> };

// Defaults apply when no row exists; revision 0 then, so the first write expects 0 (the ai_policies shape).
export async function embedSettingsRow(db: Database, inboxId: string): Promise<EmbedSettings> {
  const rows = await db.execute(sql`
    select i.id as inbox_id, coalesce(e.revision, 0) as revision, coalesce(e.allowed_origins, '{}') as allowed_origins, e.title,
      coalesce(e.greeting, ${EMBED_DEFAULTS.greeting}) as greeting, coalesce(e.intro_heading, ${EMBED_DEFAULTS.introHeading}) as intro_heading,
      coalesce(e.intro_body, ${EMBED_DEFAULTS.introBody}) as intro_body, coalesce(e.start_label, ${EMBED_DEFAULTS.startLabel}) as start_label,
      coalesce(e.waiting_line, ${EMBED_DEFAULTS.waitingLine}) as waiting_line, coalesce(e.resolved_line, ${EMBED_DEFAULTS.resolvedLine}) as resolved_line,
      coalesce(e.working_line, ${EMBED_DEFAULTS.workingLine}) as working_line, coalesce(e.email_field, 'optional') as email_field, e.accent, coalesce(e.launcher_position, 'right') as launcher_position, e.mark_image,
      coalesce(e.copy, '{}'::jsonb) as copy
    from inboxes i left join embed_settings e on e.inbox_id = i.id where i.id = ${inboxId} limit 1`);
  const row = rows[0] as Row | undefined;
  if (!row) throw notFound();
  return {
    inboxId: row.inbox_id, revision: Number(row.revision), allowedOrigins: row.allowed_origins, title: row.title, greeting: row.greeting,
    introHeading: row.intro_heading, introBody: row.intro_body, startLabel: row.start_label, waitingLine: row.waiting_line,
    resolvedLine: row.resolved_line, workingLine: row.working_line, emailField: row.email_field, accent: row.accent, launcherPosition: row.launcher_position, markImage: row.mark_image,
    copy: row.copy,
  };
}

// The frames and the hosted page resolve an inbox by slug with no actor; null when the inbox does not exist.
export async function embedForSlug(db: Database, slug: string): Promise<{ inboxId: string; slug: string; settings: EmbedSettings; appearance: EmbedAppearance } | null> {
  const rows = await db.execute(sql`select id, slug from inboxes where slug = ${slug.trim().toLowerCase()} limit 1`);
  const inbox = rows[0] as { id: string; slug: string } | undefined;
  if (!inbox) return null;
  const settings = await embedSettingsRow(db, inbox.id);
  return { inboxId: inbox.id, slug: inbox.slug, settings, appearance: appearanceOf(settings) };
}

async function slugOf(db: Database, inboxId: string): Promise<string> {
  const rows = await db.execute(sql`select slug from inboxes where id = ${inboxId}`);
  return String(rows[0]!.slug);
}

async function view(db: Database, inboxId: string): Promise<EmbedSettingsView> {
  const settings = await embedSettingsRow(db, inboxId);
  const slug = await slugOf(db, inboxId);
  const company = workspaceBrand();
  const appearance = appearanceOf(settings, organisationName(), company);
  return {
    ...settings, appearance, companyBrand: { accent: company?.accent?.toUpperCase() ?? null, markImage: company?.logoUrl ?? null },
    instanceOrigin: instanceOrigin(), snippet: snippetFor(slug), previewPath: `/embed/${slug}/preview`,
    contrastRatio: Math.round(contrastRatio(appearance.accent, appearance.ink) * 100) / 100, originsMax: embedOriginsMax(), embeddable: settings.allowedOrigins.length > 0,
  };
}

export async function getEmbedSettings(db: Database, actor: StaffUser, inboxId: string): Promise<EmbedSettingsView> {
  await requireKnowledgeInbox(db, actor, inboxId);
  return view(db, inboxId);
}

function invalid(message: string): AppError {
  return new AppError("invalid_embed_settings", 400, message);
}

// The suite's one logo check (`@codefox/shared/files/logo.ts`): the type is read from the bytes, so an SVG labelled
// image/png is refused, and the stored data: URL is labelled with what the bytes really are.
function markImage(value: string): string {
  const parsed = parseDataUrl(value);
  if (!parsed || !MARK_TYPES.includes(parsed.claimed)) throw invalid("The mark must be a PNG, JPEG or WebP image.");
  const checked = checkLogo(parsed.bytes, { maxBytes: MARK_IMAGE_MAX_BYTES });
  if (!checked.ok && checked.reason === "too_large") throw invalid("The mark is at most 256 KB.");
  if (!checked.ok) throw invalid("The mark must be a PNG, JPEG or WebP image.");
  return logoDataUrl(parsed.bytes, checked.type);
}

// Every field is validated here, in one sentence per failure; the row's check constraints are the last line of defence.
function merge(current: EmbedSettings, input: EmbedSettingsInput): { next: EmbedSettings; fields: string[] } {
  const next: EmbedSettings = { ...current, allowedOrigins: [...current.allowedOrigins], copy: { ...current.copy } };
  const fields: string[] = [];
  if (input.allowedOrigins !== undefined) {
    const max = embedOriginsMax();
    if (input.allowedOrigins.length > max) throw invalid(`List at most ${max} origins.`);
    next.allowedOrigins = [...new Set(input.allowedOrigins.map(normaliseOrigin))];
    fields.push("allowedOrigins");
  }
  if (input.title !== undefined) {
    const title = input.title?.trim() ?? null;
    if (title !== null && (title.length < 1 || title.length > LIMITS.title)) throw invalid(`The title is up to ${LIMITS.title} characters, or empty to use the organisation name.`);
    next.title = title || null;
    fields.push("title");
  }
  for (const field of COPY_FIELDS) {
    const value = input[field];
    if (value === undefined) continue;
    const trimmed = value.trim();
    if (trimmed.length < 1 || trimmed.length > LIMITS[field]) throw invalid(`The ${field.replace(/([A-Z])/g, " $1").toLowerCase()} is 1 to ${LIMITS[field]} characters.`);
    next[field] = trimmed;
    fields.push(field);
  }
  if (input.emailField !== undefined) {
    if (!["optional", "required", "hidden"].includes(input.emailField)) throw invalid("The email field is optional, required or hidden.");
    next.emailField = input.emailField;
    fields.push("emailField");
  }
  if (input.accent !== undefined) {
    if (input.accent !== null && !isHexColour(input.accent)) throw invalid("The accent is a six-digit hex colour such as #8F6295, or empty for the product accent.");
    next.accent = input.accent === null ? null : input.accent.toUpperCase();
    fields.push("accent");
  }
  if (input.launcherPosition !== undefined) {
    if (input.launcherPosition !== "right" && input.launcherPosition !== "left") throw invalid("The launcher sits on the right or the left.");
    next.launcherPosition = input.launcherPosition;
    fields.push("launcherPosition");
  }
  if (input.markImage !== undefined) {
    next.markImage = input.markImage === null ? null : markImage(input.markImage);
    fields.push("markImage");
  }
  if (input.copy !== undefined) {
    // The map is replaced whole: a key absent from the input goes back to its default.
    next.copy = validateCopy(input.copy);
    fields.push("copy");
  }
  return { next, fields };
}

export async function setEmbedSettings(db: Database, actor: StaffUser, input: EmbedSettingsInput): Promise<EmbedSettingsView> {
  if (!Number.isInteger(input.expectedRevision) || input.expectedRevision < 0) throw invalid("Supply the revision you last read.");
  await db.transaction(async (tx) => {
    await tx.execute(sql`select id from inboxes where id = ${input.inboxId} for update`);
    const live = await requireKnowledgeInbox(tx, actor, input.inboxId, true);
    const current = await embedSettingsRow(tx, input.inboxId);
    if (current.revision !== input.expectedRevision) throw new AppError("embed_settings_changed", 409, "Widget settings changed. Refresh and try again.");
    const { next, fields } = merge(current, input);
    await tx.execute(sql`
      insert into embed_settings (inbox_id, revision, allowed_origins, title, greeting, intro_heading, intro_body, start_label, waiting_line, resolved_line, working_line, email_field, accent, launcher_position, mark_image, copy, updated_at)
      values (${input.inboxId}, 1, ${sql.param(next.allowedOrigins)}::text[], ${next.title}, ${next.greeting}, ${next.introHeading}, ${next.introBody}, ${next.startLabel}, ${next.waitingLine}, ${next.resolvedLine}, ${next.workingLine}, ${next.emailField}, ${next.accent}, ${next.launcherPosition}, ${next.markImage}, ${JSON.stringify(next.copy)}::jsonb, now())
      on conflict (inbox_id) do update set revision = embed_settings.revision + 1, allowed_origins = excluded.allowed_origins, title = excluded.title,
        greeting = excluded.greeting, intro_heading = excluded.intro_heading, intro_body = excluded.intro_body, start_label = excluded.start_label,
        waiting_line = excluded.waiting_line, resolved_line = excluded.resolved_line, working_line = excluded.working_line, email_field = excluded.email_field, accent = excluded.accent,
        launcher_position = excluded.launcher_position, mark_image = excluded.mark_image, copy = excluded.copy, updated_at = now()`);
    await tx.execute(sql`insert into audit_events (id, inbox_id, actor_user_id, action, details)
      values (${randomUUID()}, ${input.inboxId}, ${live.id}, 'embed_settings_changed', ${JSON.stringify({ fields })}::jsonb)`);
  });
  // The proxy serves this process; the new origin list reaches the header on the next request.
  invalidatePolicy(await slugOf(db, input.inboxId));
  return view(db, input.inboxId);
}
