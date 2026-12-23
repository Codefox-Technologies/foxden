import type { ToolServer as McpServer } from "../registry";
import { z } from "zod/v3";
import { ToolInputError } from "../errors";
import { jsonContent as json } from "../tool-kit";

export interface ImportInput {
  csv: string;
  mapping?: Record<string, string>;
  /** Run the whole import, report what it would do, and keep nothing. */
  dryRun?: boolean;
}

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

const IMPORT_LIMITS =
  "The CSV is comma or semicolon separated with its header row first, at most 10,000 rows; " +
  "over HTTP a request is at most 1 MB, so send a larger file in parts, each with the header row.";

const FIELDS = {
  leads: "read by heading as the screen reads them: name or first and last, email, mobile, company, job title, lead source, vertical, company size, region, notes, and any lead custom field. mapping is not taken",
  contacts: "firstName, lastName, fullName, email, phone, hqPhone, directPhone, jobTitle, linkedinUrl, companyName, leadSource, vertical, companySize, location, notes, doNotCall, or cf:<key>",
  companies: "name, website, phone, notes, or cf:<key>",
  deals: "title, pipeline, stage, owner, value, currency, expectedClose, openedOn, closedOn, lostReason, location, fullName, firstName, lastName, email, phone, companyName, or cf:<key>",
  tasks: "title, body, dueAt, owner, kind, status, doneOn, contactEmail, contactName, companyName, dealTitle",
  notes: "date, title, body, contactEmail, contactName, companyName, dealTitle",
  partners: "firstName, lastName, fullName, email, phone, jobTitle, linkedinUrl, companyName, notes (the partnership's own columns are read by heading)",
  partner_leads: "firstName, lastName, fullName, email, phone, jobTitle, linkedinUrl, companyName, notes",
  products: "sku, name, description, unit, price",
} as const;
type ImportType = keyof typeof FIELDS;
const TYPES = Object.keys(FIELDS) as [ImportType, ...ImportType[]];

const words = (kind: string) =>
  z.record(z.string().max(200), z.string().max(200)).optional().describe(`The file's ${kind} => this instance's, e.g. { "Appointment Scheduled": "Discovery" }`);

export function registerImportTools(
  server: McpServer,
  layer: ImportsLayer,
  { isAdmin, partners, catalogue, importLeads }: { isAdmin: boolean; partners: boolean; catalogue: boolean; importLeads: (input: { csv: string; onDuplicate?: "skip" | "fill_blanks" }) => Promise<unknown> },
): void {
  // A module that is off has no import, and the catalogue is a manager's.
  const types = TYPES.filter((type) => (type === "products" ? catalogue && isAdmin : type === "partners" || type === "partner_leads" ? partners : true)) as [ImportType, ...ImportType[]];
  server.registerTool(
    "import_records",
    {
      title: "Import a CSV",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      description:
        "Create many records from a CSV's text, as the Import screen does. Send dryRun true first (every type but leads takes it): it answers with " +
        "exactly what the file would do and keeps nothing. Nothing is made twice: a record already here is reported (a company's, " +
        "a product's and, with onDuplicate fill_blanks, a lead's empty fields are filled), and a row the instance refuses comes " +
        "back with its reason. A won, lost or done row is history, dated by its own columns, with no automation. A note or a task " +
        "names a record that exists; nothing is created to hold it. " +
        IMPORT_LIMITS +
        ` Columns by type. ${types.map((type) => `${type}: ${FIELDS[type]}`).join(". ")}.`,
      inputSchema: {
        type: z.enum(types).describe("What each row is"),
        csv: z.string().min(1).max(2_000_000).describe("The CSV text, header row first (comma or semicolon separated)"),
        dryRun: z.boolean().optional().describe("true: say what the import would do and keep nothing"),
        mapping: z
          .record(z.string().max(200), z.string().max(200))
          .optional()
          .describe('Headings to map yourself, as { "<heading in the file>": "<field>" }, or skip to leave a column out; the rest are guessed as the screen guesses them'),
        values: z
          .object({ pipeline: words("pipeline names"), stage: words("stage names"), owner: words("owner names or emails") })
          .optional()
          .describe("deals only: translate the file's pipeline, stage and owner words into this instance's. One that still matches nothing refuses the row"),
        priceListId: z.string().max(64).optional().describe("products only: the price list a price column lands on, from list_price_lists"),
        onDuplicate: z.enum(["skip", "fill_blanks"]).optional().describe("leads only, when someone is already here: skip (the default) or fill_blanks"),
      },
    },
    async ({ type, csv, dryRun, mapping, values, priceListId, onDuplicate }) => {
      const input = { csv, dryRun, mapping };
      switch (type) {
        case "leads":
          // Said rather than ignored: a dry run that wrote would be the worst answer.
          if (dryRun || mapping) throw new ToolInputError("Importing leads takes no dryRun or mapping. Send csv, and onDuplicate if you want blanks filled.");
          return json(await importLeads({ csv, onDuplicate }));
        case "contacts":
          return json(await layer.importContacts(input));
        case "companies":
          return json(await layer.importCompanies(input));
        case "deals":
          return json(await layer.importDeals({ ...input, values }));
        case "tasks":
          return json(await layer.importTasks(input));
        case "notes":
          return json(await layer.importNotes(input));
        case "partners":
          return json(await layer.importPartners(input));
        case "partner_leads":
          return json(await layer.importPartnerLeads(input));
        case "products":
          return json(await layer.importProducts({ ...input, priceListId }));
      }
    },
  );
}
