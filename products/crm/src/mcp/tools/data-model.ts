import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod/v3";
import type { ListedObject } from "@/modules/data-model/service";
import { BOARD_LISTS, type BoardList } from "@/modules/boards/columns";
import { CALCS, type Calc } from "@/modules/totals/calc";
import { TOTAL_LISTS, type TotalList } from "@/modules/totals/service";

/**
 * The data model's MCP surface: a read every key gets, as Settings → Customize
 * is readable by every member. Bound in `runtime.ts`; faked in the tests.
 */
export interface DataModelLayer {
  /** `object` is checked by the binding, so a new record type is not a schema change. */
  listFields(input: { object?: string; withUsage?: boolean }): Promise<ListedObject[]>;
  /** The board's column counts (Corwin); `field` is checked by the binding against the list's fields. */
  countByField(input: {
    list: BoardList;
    field?: string;
    query?: string;
    region?: string;
    ownerId?: string;
    status?: string;
    leadSource?: string;
  }): Promise<unknown>;
  /** The totals under a list's columns (Corwin); columns and calculations are checked by the service. */
  columnTotals(input: {
    list: TotalList;
    columns: { column: string; calc: Calc }[];
    query?: string;
    region?: string;
    ownerId?: string;
    status?: string;
    leadSource?: string;
    pipeline?: string;
  }): Promise<unknown>;
}

export function registerDataModelTools(server: McpServer, layer: DataModelLayer): void {
  server.registerTool(
    "list_fields",
    {
      title: "List the fields of every record type",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "Describe this instance's data model: each record type (lead, contact, company, deal; an " +
        "opportunity: task, call, activity, meeting, touch) and its fields, in the order Settings → Customize shows " +
        "them. A field has a `key` (what filters and the other tools call it; it never changes), a " +
        "`label` (what people see, in the instance's word for a lead), a `type`, and for a dropdown " +
        "the option list behind it (`list`) or its fixed `values`. A `note` explains a field people " +
        "mix up, such as the channel (`source`: how a record reached the CRM) against `leadSource` " +
        "(where it came from). A field's `report` says what run_report can do with it: group by it, " +
        "filter by it, sum or average it (`measure`), or range and bucket by it (`date`). withUsage adds " +
        "each type's `total` records and how many hold a value in each field (`filled`). A switched-off " +
        "module's fields are left out. A built-in field a manager may hide says `hideable`; one hidden says `hidden` " +
        "(off the record pages, forms and lists; its values are kept, and every tool reads and writes it as before). " +
        "A field a manager may require says `requirable` (every custom field may be); one required says `required` " +
        "{from, stage}: from null on every record, else the lead stage or opportunity stage id it holds from, and a " +
        "create, an edit, a stage move or a conversion that leaves it blank is refused naming it (set with set_setting " +
        "required_fields). " +
        "After the built-in fields (`builtin` true) come the fields a manager added on " +
        "leads, contacts, companies and deals (`builtin` false): a dropdown's `options` ({value, label, tone, " +
        "archived}), `inList` (a column on its list), `archived` (hidden everywhere, values kept), a relation's " +
        "`target` (the record type its value is the id of) and a money field's `currencies` (the default first). Their values are " +
        "each record's `customFields` on get_lead, get_contact, get_company and get_deal, and are written with " +
        "customFields on create_lead, update_lead, update_contact, update_company, create_deal and update_deal.",
      inputSchema: {
        object: z
          .string()
          .max(20)
          .optional()
          .describe("One record type: lead, contact, company, deal, task, call or activity. Omit for all of them"),
        withUsage: z
          .boolean()
          .optional()
          .describe("Also count each type's records and how many hold a value in each field (one scan per type)"),
      },
    },
    // Plain data, no bigint or Date, so a plain stringify is the whole answer.
    async (args) => ({ content: [{ type: "text" as const, text: JSON.stringify(await layer.listFields(args)) }] }),
  );

  server.registerTool(
    "count_by_field",
    {
      title: "Count records by one field",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "Count the leads, contacts or companies holding each value of one field, as the board view of their list " +
        "heads its columns (Group by). field is a key list_fields gives: leads group by status, leadSource, " +
        "companySize or ownerId; contacts by leadSource or companySize; companies by companySize or accountOwnerId; " +
        "each also by its yes/no and dropdown custom fields. Omit field for the list's first. groups come in the " +
        "field's own order (the picklist's, the stage ladder's, owners A to Z), each with value, label and count; an " +
        "archived option or a disabled owner only while records hold it, then value null (no value) last. Filters " +
        "narrow it as on the list: query (search), region, and for leads ownerId, status (one stage, or to_work for " +
        "the start and attempted stages; omitted, the bucket: every stage but the meeting-booked and meeting-held ones, which are on the " +
        "Opportunities board) and leadSource. Contacts are the converted people the Contacts list shows. To move a " +
        "record to another group, use update_lead, advance_lead_status, assign_leads, update_contact or update_company.",
      inputSchema: {
        list: z.enum(BOARD_LISTS).describe("leads, contacts or companies"),
        field: z.string().max(64).optional().describe("The field's key, from list_fields; omit for the list's first"),
        query: z.string().max(200).optional().describe("Search, as the list's search box"),
        region: z.string().max(200).optional().describe("One region"),
        ownerId: z.string().max(64).optional().describe("Leads only: one owner (usr_…, from list_users)"),
        status: z.string().max(40).optional().describe("Leads only: one stage, or to_work"),
        leadSource: z.string().max(200).optional().describe("Leads only: one lead source, or - for none"),
      },
    },
    async (args) => ({ content: [{ type: "text" as const, text: JSON.stringify(await layer.countByField(args)) }] }),
  );

  server.registerTool(
    "column_totals",
    {
      title: "Total a list's columns",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "Summarise a list's columns as the totals it shows under them (Calculate), over every record its filters match, not one " +
        "page: leads, contacts, companies or deals (opportunities). Each of columns names a column and a calc: count, " +
        "empty, notEmpty or percentEmpty on any column; sum, average, min or max on a number (a number custom field, " +
        "contacts' deals, companies' contacts and openDeals) or on deals' value; earliest or latest on a date (createdAt, " +
        "leads' lastContacted, deals' expectedClose and lastActivity, a date custom field). Columns are the list's own " +
        "keys (leads: name, jobTitle, company, leadSource, source, status, location, owner, createdAt, lastContacted; " +
        "contacts: name, company, location, emailPhone, source, deals, owner, createdAt; companies: name, website, " +
        "contacts, openDeals, location, createdAt; deals: company, stage, value, expectedClose, owner, lastActivity), and " +
        "a manager's own field as cf.<key> from list_fields. Each answer is {column, calc, value} as text (a count, a " +
        "percentage to one place, a decimal, an ISO date); deals' value answers in currencies instead, one {currency, " +
        "value} per currency in minor units, never added across currencies. Filters narrow it as on the list: query, " +
        "region (not deals), and for leads ownerId, status (one stage or to_work; omitted, the bucket without the two " +
        "discovery stages) and leadSource; for deals pipeline (a slug from list_pipelines; omitted, the first), status " +
        "(open, won or lost) and ownerId. Contacts are the converted people the Contacts list shows.",
      inputSchema: {
        list: z.enum(TOTAL_LISTS).describe("leads, contacts, companies or deals"),
        columns: z
          .array(z.object({ column: z.string().max(90), calc: z.enum(CALCS) }))
          .min(1)
          .max(30)
          .describe("The columns to total and how, e.g. [{column: \"location\", calc: \"percentEmpty\"}]"),
        query: z.string().max(200).optional().describe("Search, as the list's search box"),
        region: z.string().max(200).optional().describe("One region (not deals)"),
        ownerId: z.string().max(64).optional().describe("Leads and deals: one owner (usr_…, from list_users)"),
        status: z.string().max(40).optional().describe("Leads: one stage, or to_work. Deals: open, won or lost"),
        leadSource: z.string().max(200).optional().describe("Leads only: one lead source, or - for none"),
        pipeline: z.string().max(80).optional().describe("Deals only: a pipeline slug; omit for the first"),
      },
    },
    async (args) => ({ content: [{ type: "text" as const, text: JSON.stringify(await layer.columnTotals(args)) }] }),
  );
}
