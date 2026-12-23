/**
 * Every tool in `SEARCH_TARGETS` (discover.ts) has a parser here, to `{ label, hint?, href }` rows; null when
 * the text is not the tool's known shape, and the palette then shows the raw text. The JSON may be followed by
 * an untrusted-content note.
 * Rows carry only short fields (a name, a kind, a status, a date). Anything a person typed at length is never
 * read here, nor is Admin's grants or Cape's recording and AI state.
 * Each href is the page the product's own palette or list opens: Fennec's lead or contact page by which the
 * person is, `/console/items/:id` in Pulse (`/portal/items/:id` is the client's), `/forms/:id/build` in Pampas
 * (`/forms/:id` has no page).
 */

/**
 * `later` marks a row the product put after its live ones (an archived record): ranked under every row of the
 * same standing. Absent means an ordinary row.
 */
export type SearchRow = { label: string; hint?: string; href: string; later?: true };

export const MAX_ROWS = 8;

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

/** Tolerates trailing text (a note block) and, for an object, leading words. */
function firstJson(text: string, open: "{" | "["): unknown {
  const start = text.indexOf(open);
  if (start < 0) return null;
  let depth = 0;
  let inString = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      if (c === "\\") i++;
      else if (c === '"') inString = false;
    } else if (c === '"') inString = true;
    else if (c === "{" || c === "[") depth++;
    else if ((c === "}" || c === "]") && --depth === 0) {
      try {
        return JSON.parse(text.slice(start, i + 1)) as unknown;
      } catch {
        return null;
      }
    }
  }
  return null;
}

const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : undefined);

function clip(v: unknown, max = 80): string | undefined {
  const s = str(v)?.replace(/\s+/g, " ");
  if (!s) return undefined;
  return s.length > max ? `${s.slice(0, max - 3).trimEnd()}...` : s;
}

const day = (v: unknown): string | undefined => str(v)?.match(/^\d{4}-\d{2}-\d{2}/)?.[0];

const joinHint = (...parts: Array<string | undefined>): string | undefined => parts.filter(Boolean).join(" · ") || undefined;

const list = (o: Obj, key: string): Obj[] | null => {
  const v = o[key];
  return Array.isArray(v) ? v.filter(isObj) : null;
};

const seg = (id: string) => encodeURIComponent(id);

function fennec(o: Obj, base: string): SearchRow[] | null {
  const keys = ["people", "deals", "companies", "partners", "tasks"] as const;
  if (!keys.some((k) => Array.isArray(o[k]))) return null;
  const rows: SearchRow[] = [];
  const push = (r: SearchRow | null) => r && rows.push(r);
  for (const p of list(o, "people") ?? []) {
    const id = str(p.id);
    const label = clip(p.name);
    if (!id || !label) continue;
    const lead = p.converted !== true && str(p.leadId);
    push({
      label,
      hint: joinHint(lead ? "Lead" : "Contact", clip(p.companyName, 40) ?? clip(p.jobTitle, 40)),
      href: lead ? `${base}/leads/${seg(lead)}` : `${base}/contacts/${seg(id)}`,
    });
  }
  for (const d of list(o, "deals") ?? []) {
    const id = str(d.id);
    const label = clip(d.title);
    if (id && label) push({ label, hint: joinHint("Deal", clip(d.stageName, 40), clip(d.companyName, 40)), href: `${base}/deals/${seg(id)}` });
  }
  for (const c of list(o, "companies") ?? []) {
    const id = str(c.id);
    const label = clip(c.name);
    if (id && label) push({ label, hint: joinHint("Company", clip(c.location, 40)), href: `${base}/companies/${seg(id)}` });
  }
  for (const p of list(o, "partners") ?? []) {
    const id = str(p.id);
    const label = clip(p.name);
    if (id && label) push({ label, hint: joinHint("Partner", clip(p.status, 20)), href: `${base}/partners/${seg(id)}` });
  }
  for (const t of list(o, "tasks") ?? []) {
    const id = str(t.id);
    const label = clip(t.title);
    if (id && label) push({ label, hint: joinHint("Task", day(t.dueAt) && `due ${day(t.dueAt)}`), href: `${base}/tasks/${seg(id)}` });
  }
  return rows;
}

function arctic(o: Obj, base: string): SearchRow[] | null {
  const results = list(o, "results");
  if (!results) return null;
  return results.flatMap((r) => {
    const id = str(r.id);
    const label = clip(r.title);
    if (!id || !label) return [];
    let href = `${base}/?meeting=${seg(id)}`;
    try {
      const path = new URL(str(r.url) ?? "").pathname;
      if (/^\/m\/[^/]+$/.test(path)) href = `${base}${path}`;
    } catch {
      // The legacy query form opens the same meeting.
    }
    return [{ label, hint: day(r.startedAt), href }];
  });
}

function corsac(o: Obj, base: string): SearchRow[] | null {
  const documents = list(o, "documents");
  if (!documents) return null;
  return documents.flatMap((d) => {
    const id = str(d.id);
    const label = clip(d.title);
    // A match by a person names them: the first recipient whose name or address held the words.
    const who = (list(d, "recipients") ?? [])[0];
    return id && label ? [{ label, hint: joinHint(clip(d.statusLabel ?? d.status, 20), who && (clip(who.name, 40) ?? clip(who.email, 40)), day(d.createdAt)), href: `${base}/documents/${seg(id)}` }] : [];
  });
}

function library(o: Obj, base: string): SearchRow[] | null {
  const results = list(o, "results");
  if (!results) return null;
  const hits = new Map<string, Obj>();
  for (const h of list(o, "hits") ?? []) {
    const id = str(h.page_id);
    if (id) hits.set(id, h);
  }
  return results.flatMap((r) => {
    const id = str(r.id);
    const label = clip(r.title);
    if (!id || !label) return [];
    const hit = hits.get(id);
    const space = hit && isObj(hit.space) ? clip(hit.space.name, 40) : undefined;
    return [{ label, hint: joinHint(clip(hit?.kind, 20), space), href: `${base}/p/${seg(id)}` }];
  });
}

function pulse(o: Obj, base: string): SearchRow[] | null {
  const items = list(o, "items");
  if (!items) return null;
  return items.flatMap((i) => {
    const id = str(i.id);
    const title = clip(i.title, 100);
    if (!id || !title) return [];
    const ref = clip(i.ref, 20);
    return [{ label: ref ? `${ref} ${title}` : title, hint: joinHint(clip(i.stage, 20), clip(i.workstreamName, 40)), href: `${base}/console/items/${seg(id)}` }];
  });
}

function culpeo(o: Obj, base: string): SearchRow[] | null {
  const items = list(o, "items");
  if (!items) return null;
  return items.flatMap((c) => {
    const id = str(c.id);
    const who = clip(c.contactName, 40);
    const label = clip(c.subject) ?? who;
    if (!id || !label) return [];
    return [{ label, hint: joinHint(label === who ? undefined : who, clip(c.status, 20)), href: `${base}/inbox?conversation=${seg(id)}` }];
  });
}

function pampas(o: Obj, base: string): SearchRow[] | null {
  const forms = list(o, "forms");
  if (!forms) return null;
  return forms.flatMap((f) => {
    const id = str(f.id);
    const label = clip(f.name);
    if (!id || !label) return [];
    return [{ label, hint: joinHint(clip(f.status, 20), f.testMode === true ? "test mode" : undefined, day(f.updatedAt)), href: `${base}/forms/${seg(id)}/build` }];
  });
}

function sechura(o: Obj, base: string): SearchRow[] | null {
  const hits = list(o, "hits");
  if (!hits) return null;
  return hits.flatMap((hit) => {
    const id = str(hit.id);
    const label = clip(hit.title) ?? clip(hit.displayId);
    if (!id || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id) || !label) return [];
    return [{ label, hint: joinHint(clip(hit.displayId, 32), clip(hit.board, 40)), href: `${base}/records/${seg(id)}` }];
  });
}

function cape(o: Obj, base: string): SearchRow[] | null {
  const calls = list(o, "calls");
  if (!calls) return null;
  return calls.flatMap((c) => {
    const id = str(c.interactionId);
    if (!id) return [];
    // The name Fennec has on the number, else the number as the Calls page shows it.
    const known = isObj(c.contact) ? list(c.contact, "people")?.[0] : undefined;
    const label = clip(known?.name, 60) ?? clip(c.otherParty, 40) ?? (c.direction === "outbound" ? "Outbound call" : "Call");
    return [{ label, hint: joinHint(clip(c.clientLabel, 40), day(c.startedAt)), href: `${base}/calls/${seg(id)}` }];
  });
}

// Growth: `/contacts/:id` (a contact of the audience, from its Contacts list); a record found by name opens the
//   page its answer names when that is a plain `/<section>/<id>` path, else its kind's own page: `/campaigns/:id`,
//   `/templates/:id`, `/journeys/:id`, `/posts/:id`, `/pages/:id`, `/forms/:id`, `/blog/:id`, `/outreach/:id`
//   (a sequence), `/segments/:id`.
function growth(o: Obj, base: string): SearchRow[] | null {
  const found = list(o, "contacts");
  if (!found) return null;
  return found.flatMap((c) => {
    const id = str(c.contact_id);
    const label = clip(c.name, 60) ?? clip(c.email, 60);
    if (!id || !label) return [];
    return [{ label, hint: joinHint(label === clip(c.email, 60) ? undefined : clip(c.email, 60), clip(c.company, 40), c.do_not_mail ? "do not mail" : undefined), href: `${base}/contacts/${seg(id)}` }];
  });
}

const GROWTH_KINDS: Readonly<Record<string, { word: string; route?: string }>> = {
  campaign: { word: "Campaign", route: "/campaigns" },
  template: { word: "Template", route: "/templates" },
  journey: { word: "Journey", route: "/journeys" },
  post: { word: "Post", route: "/posts" },
  page: { word: "Page", route: "/pages" },
  form: { word: "Form", route: "/forms" },
  blog_post: { word: "Blog post", route: "/blog" },
  sequence: { word: "Sequence", route: "/outreach" },
  segment: { word: "Segment", route: "/segments" },
  plan: { word: "Plan" },
};

/** One section and one id: nothing absolute, no `..`, no query. */
const GROWTH_PATH = /^\/[a-z][a-z-]*\/[A-Za-z0-9_-]+$/;

const words = (v: unknown, max: number): string | undefined => clip(str(v)?.replace(/_/g, " "), max);

/** Only the name, kind, state and day are read, never a subject, body or text. */
function growthRecords(o: Obj, base: string): SearchRow[] | null {
  const records = list(o, "records");
  if (!records) return null;
  return records.flatMap((r) => {
    const id = str(r.id);
    const label = clip(r.name, 60);
    const kind = str(r.kind);
    if (!id || !label || !kind) return [];
    const known = GROWTH_KINDS[kind];
    const path = str(r.path);
    const trusted = path && GROWTH_PATH.test(path) ? path : undefined;
    const href = trusted ? `${base}${trusted}` : known?.route ? `${base}${known.route}/${seg(id)}` : undefined;
    if (!href) return [];
    const word = known?.word ?? words(kind.charAt(0).toUpperCase() + kind.slice(1), 30);
    const row: SearchRow = { label, hint: joinHint(word, words(r.state, 30), day(r.day)), href };
    return [r.archived === true ? { ...row, later: true as const } : row];
  });
}

function admin(people: Obj[], base: string): SearchRow[] {
  return people.flatMap((p) => {
    const id = str(p.id);
    const label = clip(p.name) ?? clip(p.email);
    if (!id || !label) return [];
    return [{ label, hint: joinHint(isObj(p.org) ? clip(p.org.name, 40) : undefined, clip(p.status, 20)), href: `${base}/people/${seg(id)}` }];
  });
}

type Parser = (text: string, base: string) => SearchRow[] | null;

const fromObject =
  (parse: (o: Obj, base: string) => SearchRow[] | null): Parser =>
  (text, base) => {
    const o = firstJson(text, "{");
    return isObj(o) ? parse(o, base) : null;
  };

/** The array must open the text: one inside an object or a sentence is not that list. */
const fromArray =
  (parse: (rows: Obj[], base: string) => SearchRow[]): Parser =>
  (text, base) => {
    const a = text.trimStart().startsWith("[") ? firstJson(text, "[") : null;
    return Array.isArray(a) ? parse(a.filter(isObj), base) : null;
  };

/** Pampas wraps what a respondent typed as `{ source, content }`. */
const respondent = (v: unknown): unknown => (isObj(v) ? v.content : v);

function pampasResponses(o: Obj, base: string): SearchRow[] | null {
  const responses = list(o, "responses");
  if (!responses) return null;
  return responses.flatMap((r) => {
    const id = str(r.id);
    const formId = str(r.formId);
    if (!id || !formId) return [];
    const recipient = isObj(r.recipient) ? r.recipient : {};
    const label = clip(recipient.name, 60) ?? clip(respondent(r.verifiedEmail), 60) ?? clip(recipient.email, 60) ?? "A response";
    return [{ label, hint: joinHint("Response", clip(r.formName, 40), day(r.submittedAt)), href: `${base}/forms/${seg(formId)}/responses/${seg(id)}` }];
  });
}

const PARSERS: Record<string, Parser> = {
  fennec_search_records: fromObject(fennec),
  arctic_search_meetings: fromObject(arctic),
  corsac_search_documents: fromObject(corsac),
  library_search: fromObject(library),
  pulse_list_work_items: fromObject(pulse),
  culpeo_list_conversations: fromObject(culpeo),
  pampas_list_forms: fromObject(pampas),
  pampas_find_responses: fromObject(pampasResponses),
  sechura_search: fromObject(sechura),
  cape_list_calls: fromObject(cape),
  admin_list_people: fromArray(admin),
  growth_list_contacts: fromObject(growth),
  growth_find_records: fromObject(growthRecords),
};

/** Null when the tool is not a search target or the text is not its JSON shape. */
export function searchRows(tool: string, text: string, origin: string): SearchRow[] | null {
  const parse = PARSERS[tool];
  const base = origin.trim().replace(/\/+$/, "");
  if (!parse || !base) return null;
  return parse(text, base)?.slice(0, MAX_ROWS) ?? null;
}
