import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

export type TemplateBadge = "logic" | "piping" | "hidden-fields" | "uploads" | "addressed";
export type SuggestedDestination = "email_notify" | "webhook" | "fennec" | null;

export interface TemplateMeta {
  id: string;
  file: string;
  name: string;
  description: string;
  badges: TemplateBadge[];
  suggestedDestination: SuggestedDestination;
}

export interface TemplateQuestion {
  label: string;
  type: string;
  required: boolean;
}

export interface TemplatePreviewPage {
  title: string | null;
  questions: TemplateQuestion[];
}

export interface TemplateGalleryItem extends TemplateMeta {
  fieldCount: number;
  /** Ordered field types, for the gallery's spine strip (raw strings — the
   * UI guards unknown types; templates are validated at import, not here). */
  fieldTypes: string[];
  /** The actual questions, page by page — what the gallery shows once a card is
   * picked. A count and a badge strip say how big a template is; only the real
   * labels say whether it is the RIGHT one. */
  preview: TemplatePreviewPage[];
}

export interface SampleResponse {
  answers: Record<string, unknown>;
  submittedAgoDays?: number;
}

const TEMPLATE_DIR = resolve(process.cwd(), "templates");
const BADGES = new Set<TemplateBadge>(["logic", "piping", "hidden-fields", "uploads", "addressed"]);
const DESTINATIONS = new Set<Exclude<SuggestedDestination, null>>(["email_notify", "webhook", "fennec"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseMeta(value: unknown, index: number): TemplateMeta {
  if (!isRecord(value)) throw new Error(`templates/index.json entry ${index} must be an object`);
  const { id, file, name, description, badges, suggestedDestination } = value;
  if (typeof id !== "string" || !/^[a-z][a-z0-9-]*$/.test(id)) throw new Error(`template entry ${index} has an invalid id`);
  if (typeof file !== "string" || file !== `${id}.json`) throw new Error(`template ${id} must use file ${id}.json`);
  if (typeof name !== "string" || name.length === 0) throw new Error(`template ${id} has no name`);
  if (typeof description !== "string" || description.length === 0) throw new Error(`template ${id} has no description`);
  if (!Array.isArray(badges) || badges.some((badge) => typeof badge !== "string" || !BADGES.has(badge as TemplateBadge))) {
    throw new Error(`template ${id} has invalid badges`);
  }
  if (suggestedDestination !== null && (typeof suggestedDestination !== "string" || !DESTINATIONS.has(suggestedDestination as Exclude<SuggestedDestination, null>))) {
    throw new Error(`template ${id} has an invalid suggested destination`);
  }
  return { id, file, name, description, badges: badges as TemplateBadge[], suggestedDestination: suggestedDestination as SuggestedDestination };
}

function parseSamples(value: unknown, id: string): SampleResponse[] {
  if (!Array.isArray(value)) throw new Error(`sample responses for ${id} must be an array`);
  return value.map((sample, index) => {
    if (!isRecord(sample) || !isRecord(sample.answers)) throw new Error(`${id} sample ${index} must contain an answers object`);
    if (sample.submittedAgoDays !== undefined && (!Number.isInteger(sample.submittedAgoDays) || (sample.submittedAgoDays as number) < 0)) {
      throw new Error(`${id} sample ${index} has an invalid submittedAgoDays`);
    }
    return { answers: sample.answers, ...(sample.submittedAgoDays === undefined ? {} : { submittedAgoDays: sample.submittedAgoDays as number }) };
  });
}

export async function listTemplates(): Promise<TemplateMeta[]> {
  const raw: unknown = JSON.parse(await readFile(resolve(TEMPLATE_DIR, "index.json"), "utf8"));
  if (!Array.isArray(raw)) throw new Error("templates/index.json must be an array");
  const templates = raw.map(parseMeta);
  if (new Set(templates.map((template) => template.id)).size !== templates.length) throw new Error("template ids must be unique");
  return templates;
}

async function readDefinition(meta: TemplateMeta): Promise<unknown> {
  return JSON.parse(await readFile(resolve(TEMPLATE_DIR, meta.file), "utf8"));
}

export async function listTemplateGallery(): Promise<TemplateGalleryItem[]> {
  const templates = await listTemplates();
  return Promise.all(templates.map(async (template) => {
    const definition = await readDefinition(template);
    if (!isRecord(definition) || !Array.isArray(definition.fields)) {
      throw new Error(`template ${template.id} must contain a fields array`);
    }
    return {
      ...template,
      fieldCount: definition.fields.length,
      fieldTypes: definition.fields.map((field) =>
        isRecord(field) && typeof field.type === "string" ? field.type : "short_text",
      ),
      preview: previewPages(definition),
    };
  }));
}

/** Group a template's fields under their pages, in definition order. Tolerant by
 * design: the gallery renders unvalidated template JSON, so anything unreadable
 * degrades to a sensible label rather than throwing the whole list away. */
function previewPages(definition: Record<string, unknown>): TemplatePreviewPage[] {
  const fields = (definition.fields as unknown[]).filter(isRecord);
  const pages = Array.isArray(definition.pages) ? definition.pages.filter(isRecord) : [];
  const byPage = new Map<string, TemplateQuestion[]>();
  for (const field of fields) {
    const question: TemplateQuestion = {
      label: typeof field.label === "string" && field.label ? field.label : "Untitled question",
      type: typeof field.type === "string" ? field.type : "short_text",
      required: field.required === true,
    };
    const pageId = typeof field.pageId === "string" ? field.pageId : "";
    const existing = byPage.get(pageId);
    if (existing) existing.push(question);
    else byPage.set(pageId, [question]);
  }
  const ordered = pages.map((page, index) => ({
    title: typeof page.title === "string" && page.title ? page.title : null,
    questions: byPage.get(typeof page.id === "string" ? page.id : `#${index}`) ?? [],
  }));
  // fields whose pageId matches no page still belong to the reader
  const claimed = new Set(pages.map((page) => (typeof page.id === "string" ? page.id : "")));
  const orphans = [...byPage].filter(([pageId]) => !claimed.has(pageId)).flatMap(([, list]) => list);
  return orphans.length ? [...ordered, { title: null, questions: orphans }] : ordered;
}

export async function loadTemplate(id: string): Promise<{ definition: unknown; samples: SampleResponse[] | null }> {
  const meta = (await listTemplates()).find((template) => template.id === id);
  if (!meta) throw new Error(`unknown template: ${id}`);
  const definition = await readDefinition(meta);
  try {
    const rawSamples: unknown = JSON.parse(await readFile(resolve(TEMPLATE_DIR, "sample-responses", `${id}.json`), "utf8"));
    return { definition, samples: parseSamples(rawSamples, id) };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { definition, samples: null };
    throw error;
  }
}
