import { strArg, withUntrustedNote } from "@codefox/shared/mcp/tool-kit.ts";
import { isRefused } from "@/lib/access/manage";
import { discardImport, getImport, importLists, importName, importsPage } from "@/lib/audience/imports";
import { IMPORT_LIMITS, readUploads, ROW_REASON_COPY, type RowReason } from "@/lib/audience/lists";
import { LIMITS } from "@/lib/audience/words";
import { getDb } from "@/lib/db/client";
import { ADD, answer, CHANGE, READ, refuse, type Tool } from "./kit";

/**
 * The file comes as text, or as base64 (a `foxden-file:<id>` handle becomes the file's base64 on the way, so its
 * bytes never pass through the model), with the caller's confirmation that these people agreed, recorded as the
 * caller.
 */

const MAX_BASE64 = Math.ceil((IMPORT_LIMITS.bytes / 3) * 4) + 16;

function filesOf(args: Record<string, unknown>): Array<{ name: string; bytes: Uint8Array }> | string {
  const out: Array<{ name: string; bytes: Uint8Array }> = [];
  if (typeof args.csv === "string" && args.csv.trim()) out.push({ name: "contacts.csv", bytes: Buffer.from(args.csv, "utf8") });
  if (args.files !== undefined) {
    if (!Array.isArray(args.files)) return "files must be a list of { file_name, content_base64 }.";
    for (const f of args.files as Array<Record<string, unknown>>) {
      const name = strArg(f?.file_name);
      const b64 = typeof f?.content_base64 === "string" ? f.content_base64.replace(/\s+/g, "") : "";
      if (!name || !b64) return "Each file needs its file_name and its content_base64 (or a foxden-file:<id> handle).";
      if (b64.length > MAX_BASE64) return `An import takes at most ${IMPORT_LIMITS.bytes / (1024 * 1024)} MB of files.`;
      if (!/^[A-Za-z0-9+/]*={0,2}$/.test(b64) || b64.length % 4 === 1) return `${name}'s content_base64 is not base64.`;
      out.push({ name, bytes: Buffer.from(b64, "base64") });
    }
  }
  if (out.length === 0) return "Give the list: csv (its text), or files (each its file_name and content_base64, or a foxden-file:<id> handle).";
  return out;
}

const importContacts: Tool = {
  def: {
    name: "import_contacts",
    title: "Import contacts from a list",
    description:
      "Bring a list in, as Import on Contacts does: CSV files, or Mailchimp's audience export (its zip, or its subscribed, " +
      "unsubscribed and cleaned CSV files: recognised and read without a mapping). Each column is guessed from its heading; " +
      "mapping overrides a guess. source_statement (where the list came from) and consent_confirmed (that these people " +
      "agreed to hear from the company, recorded as you) are required. preview: true answers what the mapping screen shows " +
      "and keeps nothing. Re-importing updates by address; an address on the do-not-mail list stays there. The worker runs " +
      "it in the background: get_import follows it. Returns { import_id, state, rows }.",
    inputSchema: {
      type: "object",
      properties: {
        csv: { type: "string", description: "The list as CSV text, heading row first (comma or semicolon separated)" },
        files: {
          type: "array",
          maxItems: IMPORT_LIMITS.files,
          description: "The files instead: each its file_name and content_base64; a foxden-file:<id> handle works as content_base64",
          items: {
            type: "object",
            properties: {
              file_name: { type: "string", description: "The file's name with its extension, e.g. subscribed_members_export.csv or audience.zip" },
              content_base64: { type: "string", description: "The file's bytes as base64, or a foxden-file:<id> handle" },
            },
            required: ["file_name", "content_base64"],
          },
        },
        mapping: {
          type: "object",
          additionalProperties: { type: "string" },
          description:
            'Headings to map yourself, { "<heading>": "<field>" }; a field is email, first_name, last_name, full_name, company, ' +
            "tags, do_not_mail, attribute, skip, or topic:<topic_id> (the column holds that topic's state). Others are guessed",
        },
        topic_id: { type: "string", description: "The topic everyone it brings in is subscribed to (list_topics); none leaves subscriptions alone" },
        source_statement: { type: "string", maxLength: LIMITS.statement, description: "Where the list came from, in a sentence; kept with every contact it brings in" },
        consent_confirmed: { type: "boolean", description: "true: you confirm these people agreed to hear from the company. Required" },
        preview: { type: "boolean", description: "true: read the files and answer what each column would be, keeping nothing" },
      },
      required: ["source_statement", "consent_confirmed"],
    },
    annotations: ADD,
  },
  handler: async (ctx, args) => {
    const files = filesOf(args);
    if (typeof files === "string") return refuse(files);
    const read = readUploads(files);
    if ("error" in read) return refuse(read.error);
    const mapping = typeof args.mapping === "object" && args.mapping !== null ? (args.mapping as Record<string, string>) : undefined;
    const done = await importLists(getDb(), ctx.user, read, {
      via: "tool",
      mapping,
      topicId: strArg(args.topic_id) || null,
      statement: typeof args.source_statement === "string" ? args.source_statement : "",
      consent: args.consent_confirmed === true,
      preview: args.preview === true,
    });
    if (isRefused(done)) return refuse(done.error);
    if ("preview" in done) {
      return withUntrustedNote(
        answer({
          preview: true,
          kind: done.kind,
          rows: done.rows,
          files: done.files.map((f) => ({ name: f.name, part: f.part ?? null, rows: f.rows, headings: f.headers, first_rows: f.preview ?? [] })),
          mapping: done.mapping,
          note: "Nothing was kept. Call again without preview to import it.",
        }),
      );
    }
    return answer({ import_id: done.id, state: done.state, rows: done.rows, note: "The worker imports it a page at a time: get_import follows it." });
  },
};

const listImportsTool: Tool = {
  def: {
    name: "list_imports",
    title: "List imports",
    description:
      "List the lists brought in, newest first: each import's import_id, its files, its state " +
      "(draft, queued, running, done, failed), its rows, and how many contacts it added, updated, left unchanged, kept " +
      "on the do-not-mail list and skipped. A page at a time: pass next_cursor back as cursor for older ones.",
    inputSchema: {
      type: "object",
      properties: {
        limit: { type: "integer", minimum: 1, maximum: 50, description: "How many, default 50" },
        cursor: { type: "string", description: "next_cursor from the previous page" },
      },
    },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    const page = await importsPage(getDb(), { limit: typeof args.limit === "number" ? Math.min(50, Math.max(1, Math.trunc(args.limit))) : 50, after: typeof args.cursor === "string" ? args.cursor : null });
    const rows = page.rows;
    return answer({
      imports: rows.map((r) => ({
        import_id: r.id,
        name: importName(r),
        kind: r.kind,
        state: r.state,
        rows: r.totalRows,
        rows_read: r.nextRow,
        added: r.added,
        updated: r.updated,
        unchanged: r.unchanged,
        suppressed: r.suppressed,
        skipped: r.skipped,
        subscribed: r.subscribed,
        started_by: r.byName,
        created_at: r.createdAt.toISOString(),
        finished_at: r.finishedAt?.toISOString() ?? null,
      })),
      next_cursor: page.next,
    });
  },
};

const getImportTool: Tool = {
  def: {
    name: "get_import",
    title: "Get an import",
    description:
      "Read one import as its page shows it: its state and progress, its counts (added, updated, unchanged, suppressed, " +
      "skipped with each reason, subscribed), where the list came from and who confirmed it, its topic, its column " +
      "mapping, and the rows it could not take (up to 1,000, each with its line, problem and cells).",
    inputSchema: { type: "object", properties: { import_id: { type: "string", description: "An import_id from list_imports or import_contacts" } }, required: ["import_id"] },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    const imp = await getImport(getDb(), strArg(args.import_id), { problems: 1000 });
    if (!imp) return refuse("No import has that id: list_imports names them.");
    return withUntrustedNote(
      answer({
        import_id: imp.id,
        name: importName(imp),
        kind: imp.kind,
        state: imp.state,
        rows: imp.totalRows,
        rows_read: imp.nextRow,
        added: imp.added,
        updated: imp.updated,
        unchanged: imp.unchanged,
        suppressed: imp.suppressed,
        skipped: imp.skipped,
        skipped_reasons: imp.skippedReasons,
        subscribed: imp.subscribed,
        topic: imp.topic ? { topic_id: imp.topic.id, name: imp.topic.name } : null,
        source_statement: imp.sourceStatement,
        confirmed_by: imp.confirmedByName,
        confirmed_at: imp.confirmedAt?.toISOString() ?? null,
        files: imp.files.map((f) => ({ name: f.name, part: f.part ?? null, rows: f.rows, headings: f.headers })),
        mapping: imp.mapping,
        error: imp.error,
        problems: imp.problems.map((p) => ({ file: imp.files[p.fileIndex]?.name ?? null, line: p.line, problem: ROW_REASON_COPY[p.reason as RowReason] ?? p.reason, cells: p.cells })),
      }),
    );
  },
};

const discardImportTool: Tool = {
  def: {
    name: "discard_import",
    title: "Discard an import that has not started",
    description:
      "Throw away an uploaded list that was never started, with its files, as its page's Discard does. An import that has " +
      "started cannot be discarded. Returns { discarded }.",
    inputSchema: { type: "object", properties: { import_id: { type: "string", description: "An import_id from list_imports, in state draft" } }, required: ["import_id"] },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const done = await discardImport(getDb(), ctx.user, strArg(args.import_id));
    if (isRefused(done)) return refuse(done.error);
    return answer(done);
  },
};

export const importTools: readonly Tool[] = [importContacts, listImportsTool, getImportTool, discardImportTool];
