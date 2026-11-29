/**
 * Palette rows from a search tool's text answer.
 *
 * `SEARCH_TARGETS` (toolindex.ts) names the tools the palette's "search" op runs, and every one of them has a parser
 * here (search-rows.test.ts fails a target without one). Each answers with JSON text (sometimes followed by a second
 * text block, the untrusted-content note, which the gateway joins with a newline), and each product has its own page
 * for the record. This turns one answer into `{ label, hint?, href }` rows with an
 * absolute href into that product, or null when the text is not the shape the tool is known to answer with (the
 * palette then shows the raw text).
 *
 * Rows carry only short fields (a name or title, a kind, a status, a date). Anything a person typed at length (a
 * summary, a snippet, a message preview) is never read here, and a title is clipped. Nor is anything a row has no
 * need of: Admin's grants, Cape's recording and AI state.
 *
 * Routes, by product (each is the page the product's own palette or list opens for that record):
 * - Fennec: `/leads/:id` for a person who is still a lead, else `/contacts/:id` (crm-keys.tsx `personHref`);
 *   `/deals/:id`, `/companies/:id`, `/partners/:id`, `/tasks/:id`.
 * - Arctic: `/m/<slug>` from the tool's own `url`, else the legacy `/?meeting=<id>` that app/page.tsx still reads.
 * - Corsac: `/documents/:id`.
 * - Library: `/p/:id` (the tool's own `pageUrl`).
 * - Pulse: `/console/items/:id` (the staff route; `/portal/items/:id` is the client's).
 * - Culpeo: `/inbox?conversation=:id` (components/InboxWorkspace.tsx).
 * - Pampas: `/forms/:id/build` (the forms list's own link for a form; `/forms/:id` has no page).
 * - Cape: `/calls/:id` (the call page, the `pageUrl` its get_call answers with).
 * - Admin: `/people/:id` (the person's record page in this console).
 */

export type SearchRow = { label: string; hint?: string; href: string };

/** Rows kept per tool. */
export const MAX_ROWS = 8;

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * The first JSON value opening with `open` in the text (an object, or for Admin's people an array), tolerating
 * trailing text (a note block) and, for an object, leading words.
 */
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

/** One line, at most `max` characters. */
function clip(v: unknown, max = 80): string | undefined {
  const s = str(v)?.replace(/\s+/g, " ");
  if (!s) return undefined;
  return s.length > max ? `${s.slice(0, max - 3).trimEnd()}...` : s;
}

/** `2026-11-09` from an ISO timestamp, else nothing. */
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
      // No usable url: the legacy query form opens the same meeting.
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
    return id && label ? [{ label, hint: joinHint(clip(d.status, 20), day(d.createdAt)), href: `${base}/documents/${seg(id)}` }] : [];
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

function admin(people: Obj[], base: string): SearchRow[] {
  return people.flatMap((p) => {
    const id = str(p.id);
    const label = clip(p.name) ?? clip(p.email);
    if (!id || !label) return [];
    return [{ label, hint: joinHint(isObj(p.org) ? clip(p.org.name, 40) : undefined, clip(p.status, 20)), href: `${base}/people/${seg(id)}` }];
  });
}

type Parser = (text: string, base: string) => SearchRow[] | null;

/** A tool that answers with a JSON object. */
const fromObject =
  (parse: (o: Obj, base: string) => SearchRow[] | null): Parser =>
  (text, base) => {
    const o = firstJson(text, "{");
    return isObj(o) ? parse(o, base) : null;
  };

/**
 * A tool that answers with a JSON array of records (Admin's own tools, `toolText` of a list). The answer is the
 * array itself, so it must open the text: an array inside an object or a sentence is not that list.
 */
const fromArray =
  (parse: (rows: Obj[], base: string) => SearchRow[]): Parser =>
  (text, base) => {
    const a = text.trimStart().startsWith("[") ? firstJson(text, "[") : null;
    return Array.isArray(a) ? parse(a.filter(isObj), base) : null;
  };

const PARSERS: Record<string, Parser> = {
  fennec_search_records: fromObject(fennec),
  arctic_search_meetings: fromObject(arctic),
  corsac_search_documents: fromObject(corsac),
  library_search: fromObject(library),
  pulse_list_work_items: fromObject(pulse),
  culpeo_list_conversations: fromObject(culpeo),
  pampas_list_forms: fromObject(pampas),
  cape_list_calls: fromObject(cape),
  admin_list_people: fromArray(admin),
};

/**
 * Rows for one search tool's text answer, at most `MAX_ROWS`, hrefs absolute on `origin` (trailing slash tolerated).
 * Null when the tool is not a search target or the text is not its JSON shape.
 */
export function searchRows(tool: string, text: string, origin: string): SearchRow[] | null {
  const parse = PARSERS[tool];
  const base = origin.trim().replace(/\/+$/, "");
  if (!parse || !base) return null;
  return parse(text, base)?.slice(0, MAX_ROWS) ?? null;
}
