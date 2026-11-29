import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod/v3";
import { jsonContent as json } from "../tool-kit";

/**
 * The CSV imports over MCP (FNC-529): every screen that takes a CSV has its
 * tool, each a thin call to the module's own `import…Csv`, the function the
 * screen's commit calls, so an agent and a person get the same rows made, the
 * same refusals and the same tally. Bound in `runtime.ts`; faked in the tests.
 *
 * The HTTP transport reads a request of at most 1 MB (`http-server.ts`), and
 * these tools are not among the two that may send more: each description says
 * so, and a larger file goes in parts, header row first in each.
 */

export interface ImportInput {
  csv: string;
  mapping?: Record<string, string>;
  /** Run the whole import, report what it would do, and keep nothing. */
  dryRun?: boolean;
}

/** import_deals' own: the file's words for a pipeline, stage or owner, as this instance names them. */
export interface DealImportInput extends ImportInput {
  values?: Partial<Record<"pipeline" | "stage" | "owner", Record<string, string>>>;
}

export interface ImportsLayer {
  importDeals(input: DealImportInput): Promise<unknown>;
  importNotes(input: ImportInput): Promise<unknown>;
  importTasks(input: ImportInput): Promise<unknown>;
  importContacts(input: ImportInput): Promise<unknown>;
  importCompanies(input: ImportInput): Promise<unknown>;
  importPartners(input: ImportInput): Promise<unknown>;
  importPartnerLeads(input: ImportInput): Promise<unknown>;
  importProducts(input: ImportInput & { priceListId?: string }): Promise<unknown>;
}

const WRITE = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false } as const;

/** What every import tool's description ends on: the shape of the call, and the transport's limit. */
export const IMPORT_LIMITS =
  "The CSV is comma or semicolon separated with its header row first, at most 10,000 rows; " +
  "over HTTP a request is at most 1 MB, so send a larger file in parts, each with the header row.";

const csv = () => z.string().min(1).max(2_000_000).describe("The CSV text, header row first (comma or semicolon separated)");
const mapping = (fields: string) =>
  z
    .record(z.string().max(200), z.string().max(200))
    .optional()
    .describe(
      `Headings to map yourself, as { "<heading in the file>": "<field>" }; any heading left out is guessed as the screen guesses it. ` +
        `A field is one of ${fields}, or skip to leave the column out`,
    );
const dryRun = () =>
  z
    .boolean()
    .optional()
    .describe(
      "true: run the whole import and answer with exactly what it would do (created, duplicates, refused with reasons, " +
        "dryRun: true) but keep nothing. Do this first on every file; the same call without it writes",
    );
const valueMap = (kind: string) =>
  z.record(z.string().max(200), z.string().max(200)).optional().describe(`The file's ${kind} => this instance's, e.g. { "Appointment Scheduled": "Discovery" }`);
const CUSTOM = ", or cf:<key> (or the label) of a custom field from list_fields";

export function registerImportTools(server: McpServer, layer: ImportsLayer, isAdmin: boolean): void {
  server.registerTool(
    "import_deals",
    {
      title: "Import opportunities from CSV",
      annotations: WRITE,
      description:
        "Create many opportunities, open, won or lost, from a CSV's text, as the Import opportunities screen does. Each row " +
        "names a title, the contact (name with email or mobile: found by them, else made) and optionally pipeline and stage " +
        "(by name or key, any case; blank is the default pipeline and its first open stage), owner (a user's name or email), " +
        "value, currency, close date, opened on, closed on, lost reason, region, company and any opportunity custom field. A won or lost " +
        "row is history: opened on its Opened on day (the export's Created, else the day it closed) and closed on its Closed on day " +
        "(else its close date), with no automation, prediction or Pulse handoff, so it never counts as opened or won today; one " +
        "the instance would still refuse to win (no owner, no company the won stage needs) is refused with that reason. An unknown pipeline, stage, owner, currency or region refuses the row (values maps the file's words onto yours first). " +
        "An opportunity of the same title for the same contact in the same pipeline is reported in duplicates, not made twice. " +
        "The Opportunities export imports straight back. Returns created, duplicates and refused (each with row, name and reason). " +
        IMPORT_LIMITS,
      inputSchema: {
        csv: csv(),
        dryRun: dryRun(),
        mapping: mapping("title, pipeline, stage, owner, value, currency, expectedClose, openedOn, closedOn, lostReason, location, fullName, firstName, lastName, email, phone, companyName" + CUSTOM),
        values: z
          .object({ pipeline: valueMap("pipeline names"), stage: valueMap("stage names"), owner: valueMap("owner names or emails") })
          .optional()
          .describe(
            "Translate the file's pipeline, stage and owner words into this instance's, by pipeline (stage names are read in " +
              "the row's pipeline). A value you do not list is read as it stands; one that still matches nothing refuses the row, " +
              "so a stage is never made up",
          ),
      },
    },
    async (args) => json(await layer.importDeals(args)),
  );

  server.registerTool(
    "import_notes",
    {
      title: "Import notes from CSV",
      annotations: WRITE,
      description:
        "Log many notes from a CSV's text, as the Import notes screen does: each row a note (its text, and a title or Note), " +
        "dated the day it says (YYYY-MM-DD or DD/MM/YYYY, never in the future), on the opportunity it names by title (the " +
        "contact's email or the company telling two apart), else the contact by email or name, else the company by name. " +
        "A record not found, or two sharing the name, refuses the row; nothing is created to hold a note. The same note on " +
        "the same record and day is reported in duplicates. Returns created, duplicates and refused. " +
        IMPORT_LIMITS,
      inputSchema: { csv: csv(), dryRun: dryRun(), mapping: mapping("date, title, body, contactEmail, contactName, companyName, dealTitle") },
    },
    async (args) => json(await layer.importNotes(args)),
  );

  server.registerTool(
    "import_tasks",
    {
      title: "Import tasks from CSV",
      annotations: WRITE,
      description:
        "Create many tasks, open or done, from a CSV's text, as the Import tasks screen does: a title, notes, due date, owner " +
        "(an active user's name or email; blank is you), kind (call, email or blank), status (open or done) and done on, on an " +
        "opportunity (by title), a contact (by email or name), a company (by name) or nothing. A done row is completed on its " +
        "done on day (today without one). An unknown owner, kind, status or record refuses the row. The same title on the same " +
        "record due at the same time is reported in duplicates. The Tasks export imports straight back. Returns created, " +
        "duplicates and refused. " +
        IMPORT_LIMITS,
      inputSchema: { csv: csv(), dryRun: dryRun(), mapping: mapping("title, body, dueAt, owner, kind, status, doneOn, contactEmail, contactName, companyName, dealTitle") },
    },
    async (args) => json(await layer.importTasks(args)),
  );

  server.registerTool(
    "import_contacts",
    {
      title: "Import contacts from CSV",
      annotations: WRITE,
      description:
        "Create many contacts from a CSV's text, as the Import contacts screen does: a name (full, or first and last) and an " +
        "email or mobile, with job title, company, phones, LinkedIn, lead source, region, notes, do not call and any contact " +
        "custom field. A person already here (same email, mobile, or the same person at a matching company) is skipped and " +
        "listed in skippedDuplicates; a blank required field refuses the row. Returns created, merged, skipped, " +
        "skippedDuplicates and refused. To bring in people to work as leads, use import_leads. " +
        IMPORT_LIMITS,
      inputSchema: {
        csv: csv(),
        dryRun: dryRun(),
        mapping: mapping("firstName, lastName, fullName, email, phone, hqPhone, directPhone, jobTitle, linkedinUrl, companyName, leadSource, vertical, companySize, location, notes, doNotCall" + CUSTOM),
      },
    },
    async (args) => json(await layer.importContacts(args)),
  );

  server.registerTool(
    "import_companies",
    {
      title: "Import companies from CSV",
      annotations: WRITE,
      description:
        "Create many companies from a CSV's text, as the Import companies screen does: a name, with website, phone, notes and " +
        "any company custom field. A company already here by name or alias is merged: only its empty fields are filled. " +
        "Returns created, merged, skipped and refused. " +
        IMPORT_LIMITS,
      inputSchema: { csv: csv(), dryRun: dryRun(), mapping: mapping("name, website, phone, notes" + CUSTOM) },
    },
    async (args) => json(await layer.importCompanies(args)),
  );

  server.registerTool(
    "import_partners",
    {
      title: "Import partners from CSV",
      annotations: WRITE,
      description:
        "Create many partners from a CSV's text, as the Import partners screen does: each row's person (name with email or " +
        "mobile) found or made, then a partner for them, with partnership name, kind, commission %, nature, region, start date " +
        "and payment details read by heading. A person who already has a partner is counted in deduped. Returns created, " +
        "skipped and deduped. " +
        IMPORT_LIMITS,
      inputSchema: {
        csv: csv(),
        dryRun: dryRun(),
        mapping: mapping("firstName, lastName, fullName, email, phone, jobTitle, linkedinUrl, companyName, notes (the person's columns; the partnership's are read by heading)"),
      },
    },
    async (args) => json(await layer.importPartners(args)),
  );

  server.registerTool(
    "import_partner_leads",
    {
      title: "Import partnership leads from CSV",
      annotations: WRITE,
      description:
        "Create many partnership leads from a CSV's text, as the Import partnership leads screen does: each row's person " +
        "(name with email or mobile) found or made, then a partnership lead you own, its notes as the message. A person " +
        "who already has one is counted in deduped. Returns created, skipped and deduped. " +
        IMPORT_LIMITS,
      inputSchema: {
        csv: csv(),
        dryRun: dryRun(),
        mapping: mapping("firstName, lastName, fullName, email, phone, jobTitle, linkedinUrl, companyName, notes"),
      },
    },
    async (args) => json(await layer.importPartnerLeads(args)),
  );

  // The catalogue is an admin's, like the other catalogue writes.
  if (!isAdmin) return;
  server.registerTool(
    "import_products",
    {
      title: "Import products from CSV",
      annotations: WRITE,
      description:
        "Create or update many products from a CSV's text (managers only), as Settings → Catalogue's import does: code (sku), " +
        "name, description, unit and price. A product already here (by its code, or by name for a row with no code) has its " +
        "empty fields filled; a " +
        "price overwrites the one on priceListId, and a price column with no price list is refused. Returns created, " +
        "updated, priced and skipped. " +
        IMPORT_LIMITS,
      inputSchema: {
        csv: csv(),
        dryRun: dryRun(),
        mapping: mapping("sku, name, description, unit, price"),
        priceListId: z.string().max(64).optional().describe("The price list a price column lands on, from list_price_lists"),
      },
    },
    async (args) => json(await layer.importProducts(args)),
  );
}
