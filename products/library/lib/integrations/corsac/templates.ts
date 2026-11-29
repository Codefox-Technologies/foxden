/**
 * The templates the organisation shares in Corsac (design §11.4), as Library's settings
 * list them and a signing step chooses one: any template the service identity's key may see, which is
 * every one shared with the whole organisation (Corsac's `org` rung) and any it made itself. Nothing here
 * names a template: an NDA, an MSA and a DPA are whatever the organisation has shared.
 *
 * A template's roles are the people a document from it is sent to (one is the step's signatory, each other
 * is a person the step names), and its text fields are what the step's field map may fill.
 */
import { getTemplate, templatePage, type CorsacConnection, type CorsacDocument } from "./client";

export interface TemplateRole {
  roleName: string;
  /** Corsac's role: `signer`, `approver`, `viewer` or `cc`. Only a signer can be the step's signatory. */
  role: string;
}

export interface TemplateField {
  id: string;
  label: string | null;
  /** The role whose field it is. */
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

/** Every template the key may see, newest first, as Corsac lists them. */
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
