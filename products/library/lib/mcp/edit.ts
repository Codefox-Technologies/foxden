import type { McpToolResult } from "@codefox/shared/mcp/server.ts";
import { addsOnly, applyEdits, EDIT_OPS, type Edit } from "@/lib/doc/edits";
import type { PropertyValue } from "@/lib/doc/front-matter";
import { editPage, type EditRefused } from "@/lib/write/edit";
import type { McpCtx } from "./auth";
import { getDb } from "@/lib/db/client";
import { readWrite, type MentionTarget, type WriteText } from "@/lib/links/mentions";
import { getPage } from "@/lib/pages/queries";
import { actorOf, FLAGGED_FOR_AGENT, json, KEY_REFUSED, keyDescription, keyOf, NOT_FOUND_PAGE, pageUrl, refuse, str, viewerOf, WRITE, writeRefusal, type Tool } from "./answer";
import {
  answeredFrom,
  applyMentions,
  baseOf,
  blindFor,
  latestBaseOf,
  LINK_MENTIONS_PARAM,
  linkMentionsProblem,
  linksAnswer,
  mentionModeOf,
  sentLinkMentions,
  targetsFor,
  type Prepared,
} from "./link-feedback";
import { proposedAnswer } from "./propose";

/**
 * `edit_page` (design §12, release 3): a doc changed by small edits instead of resent whole, as
 * the field's servers do (exact replacements, appends, edits under a heading, front matter). lib/write/edit.ts makes
 * them into the doc under the page lock and writes it through the write path, so it lands, merges or is proposed
 * exactly where `save_page` would, as one version of one AI session.
 */

export const MAX_EDITS = 50;

type Args = Record<string, unknown>;

const FIELDS: Record<Edit["op"], string[]> = {
  replace: ["old", "new", "replace_all"],
  append: ["text", "section"],
  prepend: ["text", "section"],
  replace_section: ["section", "text"],
  insert_after_section: ["section", "text"],
  set_properties: ["properties"],
};

/** The edits as sent, checked one by one, or the sentence saying which is wrong and how. */
export function readEdits(raw: unknown): Edit[] | string {
  if (!Array.isArray(raw) || raw.length === 0) return "edits is a list of 1 to 50 edits, each an object with an op.";
  if (raw.length > MAX_EDITS) return `At most ${MAX_EDITS} edits a call: send the rest in another.`;
  const out: Edit[] = [];
  for (const [i, e] of raw.entries()) {
    const at = `edits[${i}]`;
    if (typeof e !== "object" || e === null || Array.isArray(e)) return `${at} is an object with an op.`;
    const o = e as Args;
    const op = (o.op ?? (o.old !== undefined ? "replace" : undefined)) as Edit["op"] | undefined;
    if (!op || !EDIT_OPS.includes(op)) return `${at}.op is one of ${EDIT_OPS.join(", ")}.`;
    const extra = Object.keys(o).filter((k) => k !== "op" && !FIELDS[op].includes(k));
    if (extra.length) return `${at}: ${op} takes ${FIELDS[op].join(", ")}, not ${extra.join(", ")}.`;
    const text = typeof o.text === "string" ? o.text : null;
    const section = typeof o.section === "string" && o.section.trim() ? o.section.trim() : null;
    if (o.section !== undefined && o.section !== null && !section) return `${at}.section names a section: its id from read_page's outline, or a heading path such as "Plan > Risks".`;
    switch (op) {
      case "replace":
        if (typeof o.old !== "string" || !o.old) return `${at}.old is the exact text to replace, copied from the page.`;
        if (typeof o.new !== "string") return `${at}.new is the text that takes its place ("" takes it out).`;
        if (o.replace_all !== undefined && typeof o.replace_all !== "boolean") return `${at}.replace_all is true or false.`;
        out.push({ op, old: o.old, new: o.new, ...(o.replace_all ? { replaceAll: true } : {}) });
        break;
      case "append":
      case "prepend":
      case "insert_after_section":
        if (!text?.trim()) return `${at}.text is the markdown to add.`;
        if (op === "insert_after_section" && !section) return `${at}.section names the section to add after.`;
        out.push(op === "insert_after_section" ? { op, section: section!, text } : { op, text, ...(section ? { section } : {}) });
        break;
      case "replace_section":
        if (!section) return `${at}.section names the section to replace.`;
        if (text === null) return `${at}.text is what goes under its heading ("" empties it).`;
        out.push({ op, section, text });
        break;
      case "set_properties": {
        const p = o.properties;
        if (typeof p !== "object" || p === null || Array.isArray(p) || !Object.keys(p).length) return `${at}.properties is an object of front matter keys and their values (null takes one out).`;
        out.push({ op, properties: p as Record<string, PropertyValue> });
        break;
      }
    }
  }
  return out;
}

/** A miss as the agent acts on it: which edit, why, and the lines, the outline or the candidates, with the current version. */
function missRefusal(r: Extract<EditRefused, { reason: "edit-missed" }>): McpToolResult {
  const m = r.miss;
  const at = `edits[${m.edit}]`;
  const of = r.version === null ? "the page" : `version ${r.version}`;
  const later = m.edit > 0 ? " Lines count in the page as the edits before it left it." : "";
  const extra = { edit: m.edit, version: r.version, current_version: r.currentVersion };
  switch (m.reason) {
    case "no-match":
      return refuse(m.reason, `${at}: its old text is not in ${of}. Read the page again and copy the text exactly.${m.near.length ? " The lines in near say something like it." : ""}${later} Nothing was saved.`, { ...extra, count: 0, near: m.near });
    case "several-matches":
      return refuse(m.reason, `${at}: its old text occurs ${m.count} times in ${of}. Add words around it so it occurs once, or send replace_all true.${later} Nothing was saved.`, { ...extra, count: m.count, lines: m.lines });
    case "no-section":
      return refuse(m.reason, `${at}: ${of} has no section "${m.section}". Its sections are in outline: name one by its id or its heading path. Nothing was saved.`, { ...extra, section: m.section, outline: m.outline });
    case "several-sections":
      return refuse(m.reason, `${at}: "${m.section}" names ${m.candidates.length} sections. Name one by its id, or by its heading path. Nothing was saved.`, { ...extra, section: m.section, candidates: m.candidates });
    case "bad-property":
      return refuse("invalid-argument", `${at}: ${m.message} Nothing was saved.`, extra);
  }
}

export const editPageTool: Tool = {
  def: {
    name: "edit_page",
    title: "Edit part of a page",
    description:
      "Change part of a doc without sending it whole: a list of edits, applied in order, all or none, saved as one new version (an AI write, as save_page's are). " +
      'Each edit has an op. "replace": old, exact text that must occur once (or replace_all), and new. "append" and "prepend": text at the end, or at the top after the front matter; with section, at the end of that section or under its heading. ' +
      '"replace_section": everything under the section\'s heading. "insert_after_section": text after the section. "set_properties": front matter keys (null takes one out). ' +
      "section is an id from read_page's outline mode, or a heading path such as \"Plan > Risks\". " +
      "Send base_version, the version you read; edits that only add text may leave it out and apply to the page as it is now. " +
      "A missed match is refused with how often it occurs, the lines and the current version. It lands, merges into a live session or is filed as a proposal exactly where save_page would. " +
      "The answer's links say what the doc links, which [[links]] name no page yet, and which known pages your edits name without a link (with the link to write); link_mentions true links those in this same version.",
    inputSchema: {
      type: "object",
      properties: {
        page_id: { type: "string", description: "The doc to edit." },
        base_version: { type: "integer", minimum: 1, description: "The version you read (read_page's latest_version). Leave out only when every edit adds text." },
        edits: {
          type: "array",
          minItems: 1,
          maxItems: MAX_EDITS,
          description: `1 to ${MAX_EDITS} edits, applied in order, each to the text the one before left.`,
          items: {
            type: "object",
            properties: {
              op: { type: "string", enum: [...EDIT_OPS], description: "What the edit does (default replace)." },
              old: { type: "string", description: "replace: the exact text to find." },
              new: { type: "string", description: 'replace: what takes its place ("" takes it out).' },
              replace_all: { type: "boolean", description: "replace: every occurrence, not just one." },
              text: { type: "string", description: "The markdown to add, or a section's new text." },
              section: { type: "string", description: 'A section: its id from the outline, or a heading path such as "Plan > Risks".' },
              properties: { type: "object", description: "set_properties: keys and values (a string, number, true or false, a list, or null to take the key out)." },
            },
            additionalProperties: false,
          },
        },
        note: { type: "string", description: "A short note on the version: what changed and why." },
        idempotency_key: { type: "string", description: keyDescription },
        link_mentions: LINK_MENTIONS_PARAM,
      },
      required: ["page_id", "edits", "idempotency_key"],
      additionalProperties: false,
    },
    annotations: WRITE,
  },
  handler: async (ctx: McpCtx, args) => {
    const key = keyOf(args);
    if (!key) return KEY_REFUSED();
    const pageId = str(args.page_id);
    if (!pageId) return refuse("invalid-argument", "Send page_id: the doc to edit.");
    const base = args.base_version ?? null;
    if (base !== null && (typeof base !== "number" || !Number.isInteger(base) || base < 1)) return refuse("invalid-argument", "base_version is a version number: read_page's latest_version.");
    const edits = readEdits(args.edits);
    if (typeof edits === "string") return refuse("invalid-argument", edits);
    if (base === null && !addsOnly(edits)) {
      return refuse("invalid-argument", "Send base_version, the version you read (read_page's latest_version): only edits that add text (append, prepend, insert_after_section) may leave it out.");
    }
    const badLinkMentions = linkMentionsProblem(args.link_mentions);
    if (badLinkMentions) return refuse("invalid-argument", badLinkMentions);

    // H18: the known pages the edits may name are looked for before the page lock, from the edits applied to the version
    // they are based on, so nothing waits on the lock for them (they are feedback, never the write). Under it the edits
    // are applied to the page as it is, and linked from what was found where asked or set: a rewrite, and no query.
    const page = await getPage(getDb(), viewerOf(ctx), pageId);
    const mode = page ? mentionModeOf(args.link_mentions, page.space) : "off";
    let targets: MentionTarget[] | null = [];
    let previewed: { text: WriteText; base: string } | null = null;
    if (page && mode !== "off") {
      const preview = typeof base === "number" ? await baseOf(pageId, base) : await latestBaseOf(pageId);
      const edited = blindFor(ctx, preview?.flagged ?? false) ? null : applyEdits(preview?.markdown ?? "", edits);
      if (edited?.ok) {
        previewed = { text: readWrite(edited.markdown, preview?.markdown ?? null), base: preview?.markdown ?? "" };
        targets = await targetsFor(ctx, { spaceId: page.spaceId, pageId, title: page.title, text: previewed.text }, mode, false);
      }
    }
    // The doc is read once: the preview's, where the page had not moved by the time the lock was taken.
    const mentionsOf = (edited: string, text: string, flagged: boolean): Prepared => {
      const read = previewed && previewed.text.markdown === edited && previewed.base === text ? previewed.text : readWrite(edited, text);
      return applyMentions({ mode, spaceId: page!.spaceId, text: read, before: text, targets, blind: blindFor(ctx, flagged) });
    };
    let linkedUnderLock: Prepared | null = null;
    let written: { edited: string; text: string; flagged: boolean } | null = null;
    const prepare = page
      ? (edited: string, text: string, flagged: boolean) => {
          written = { edited, text, flagged };
          if (mode !== "link") return edited;
          linkedUnderLock = mentionsOf(edited, text, flagged);
          return linkedUnderLock.markdown;
        }
      : undefined;
    const r = await editPage({
      actor: actorOf(ctx),
      organisationId: ctx.user.organisationId,
      pageId,
      baseVersion: base as number | null,
      edits,
      idempotencyKey: key,
      mcpSessionId: ctx.sessionId,
      note: str(args.note) || null,
      prepare,
      linkMentions: sentLinkMentions(args.link_mentions),
    });
    if (!r.ok) {
      if (r.reason === "edit-missed") return missRefusal(r);
      if (r.reason === "flagged") return FLAGGED_FOR_AGENT();
      if (r.reason === "not-found") return NOT_FOUND_PAGE();
      if (r.reason === "base-needed") return refuse("invalid-argument", r.message);
      return writeRefusal(r);
    }
    const applied = r.applied ? { applied: r.applied } : {};
    // The suggestions, now the lock is let go; a retry answered from its receipt applied nothing now, so its links are
    // those of the text the first call kept.
    const w = written as { edited: string; text: string; flagged: boolean } | null;
    let done = (linkedUnderLock as Prepared | null) ?? (w ? mentionsOf(w.edited, w.text, w.flagged) : null);
    if (!done && page && r.replayed) {
      const before = await baseOf(pageId, r.outcome === "proposed" ? r.baseVersion : r.version - 1);
      done = await answeredFrom(mentionsOf("", before?.markdown ?? "", before?.flagged ?? false), r.outcome === "proposed" ? { replayed: true, pageId, proposalId: r.proposalId } : { replayed: true, pageId, version: r.version });
    }
    const links = done ? { links: await linksAnswer(ctx, done, { pageId: r.pageId, flagged: r.credentialFlagged }) } : {};
    if (r.outcome === "proposed") return json({ ...proposedAnswer(r, ctx), ...applied, ...links });
    const said = [
      r.outcome === "merged" ? "Merged into the session people have open." : null,
      r.outcome === "clash" ? "Saved, and it clashes with unsaved live edits: a person resolves the clash in the editor." : null,
      r.credentialFlagged ? "The text holds a credential-shaped value: the version is saved and flagged, and cannot leave Vulpes until the value is removed. Rotate that credential." : null,
    ].filter(Boolean);
    return json({
      page_id: r.pageId,
      version: r.version,
      outcome: r.outcome,
      ...(r.appliedTo !== undefined && r.applied ? { base_version: r.appliedTo } : {}),
      ...applied,
      ...(r.clashIds.length ? { clash_ids: r.clashIds } : {}),
      credential_flagged: r.credentialFlagged,
      replayed: r.replayed,
      url: pageUrl(r.pageId),
      session_id: ctx.sessionId,
      ...(said.length ? { message: said.join(" ") } : {}),
      ...links,
    });
  },
};
