/**
 * Any template the service identity's key may see: every one shared with the whole organisation and any it
 * made itself. None is named here. A template's roles are the people a document from it is sent to, and
 * its text fields are what the step's field map may fill.
 */
import { getTemplate, templatePage, type CorsacConnection, type CorsacDocument } from "./client";

interface TemplateRole {
  roleName: string;
  role: string;
}

interface TemplateField {
  id: string;
  label: string | null;
  roleName: string | null;
  page: number;
}

export interface TemplateSummary {
  id: string;
  title: string;
  testMode: boolean;
  roles: TemplateRole[];
}

export interface TemplateDetail extends TemplateSummary {
  /** The fields a field map may fill: Corsac prefills text fields (and ticks checkboxes, which a step does not). */
  fields: TemplateField[];
}

/** How many pages of a hundred templates are read: enough for any organisation's shared paper. */
const MAX_PAGES = 10;

const rolesOf = (t: CorsacDocument): TemplateRole[] =>
  (t.recipients ?? []).flatMap((r) => (r.roleName ? [{ roleName: r.roleName, role: r.role }] : []));

export async function sharedTemplates(conn: CorsacConnection, opts: { signal?: AbortSignal } = {}): Promise<TemplateSummary[]> {
  const out: TemplateSummary[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    const { data, nextCursor }: { data: CorsacDocument[]; nextCursor: string | null } = await templatePage(conn, cursor, opts);
    for (const t of data) if (t.kind === "template") out.push({ id: t.id, title: t.title, testMode: t.testMode, roles: rolesOf(t) });
    if (!nextCursor) break;
    cursor = nextCursor;
  }
  return out;
}

/** One template with its roles and the fields a step may fill. Throws Corsac's 404 for one the key may not see. */
export async function templateDetail(conn: CorsacConnection, id: string, opts: { signal?: AbortSignal } = {}): Promise<TemplateDetail> {
  const t = await getTemplate(conn, id, opts);
  const roleOf = new Map((t.recipients ?? []).map((r) => [r.id, r.roleName]));
  return {
    id: t.id,
    title: t.title,
    testMode: t.testMode,
    roles: rolesOf(t),
    fields: (t.fields ?? []).filter((f) => f.type === "text").map((f) => ({ id: f.id, label: f.label, roleName: roleOf.get(f.recipientId) ?? null, page: f.page })),
  };
}
