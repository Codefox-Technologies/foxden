import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod/v3";
import { TONES } from "@/common/tones";
import { CUSTOM_ENTITIES, CUSTOM_FIELD_TYPES, LINK_TARGETS } from "@/modules/custom-fields/values";

/**
 * Settings → Customize's own fields over MCP (Corwin): define a field on
 * leads, contacts, companies or opportunities, and change it. Both writes are
 * an admin's, like the screen: registered only for an admin's key and refused
 * by the binding too. The read is list_fields (every key's), and the values go
 * through `customFields` on the record tools. Bound in `runtime.ts`; faked in
 * the tests.
 */
export interface CustomFieldsLayer {
  createCustomField(input: {
    entity: (typeof CUSTOM_ENTITIES)[number];
    label: string;
    type: (typeof CUSTOM_FIELD_TYPES)[number];
    key?: string;
    options?: string[];
    inList?: boolean;
    target?: (typeof LINK_TARGETS)[number];
  }): Promise<unknown>;
  updateCustomField(input: {
    entity: (typeof CUSTOM_ENTITIES)[number];
    key: string;
    label?: string;
    after?: string | null;
    inList?: boolean;
    archived?: boolean;
    option?: { value?: string; add?: boolean; label?: string; tone?: (typeof TONES)[number]; after?: string | null; archived?: boolean };
  }): Promise<unknown>;
}

const json = (value: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(value) }] });
const ENTITY = z.enum(CUSTOM_ENTITIES).describe("lead, contact, company, deal (an opportunity), partner or partner_lead (a partnership lead)");

/** `partners` false on an instance without the Partners module: no pointer to its tools. */
export function registerCustomFieldTools(server: McpServer, layer: CustomFieldsLayer, isAdmin: boolean, partners = true): void {
  if (!isAdmin) return;

  server.registerTool(
    "create_custom_field",
    {
      title: "Add a custom field",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      description:
        "Add a field of your own to every lead, contact, company, opportunity, partner or partnership lead (managers only), " +
        "as Settings → Customize and each record page's Fields card do: it shows on each record page, in reports and dashboards (a dropdown, yes/no and text field can be grouped " +
        "by; a date bucketed; a number summed; money summed and averaged per currency), in the CSV export and in " +
        "list_fields. type is text, textarea (long text), number, date, checkbox (yes or no), select (a dropdown), " +
        "multiselect, url, email, phone, money (an amount with its currency, from the workspace's currencies) or " +
        "relation (a link to one lead, contact, company or opportunity, named by target; cleared when that record is " +
        "deleted or archived, moved to the keeper when companies merge). key is made " +
        "from the label unless sent, and never changes; it may not be a built-in field's key. A label may not repeat a " +
        "built-in field's. Write values with customFields on create_lead, update_lead, update_contact, update_company, " +
        `create_deal${partners ? ", update_deal, update_partner and update_partner_lead" : " and update_deal"}. Returns the field.`,
      inputSchema: {
        entity: ENTITY,
        label: z.string().min(1).max(60).describe("What people see, e.g. \"Budget band\""),
        type: z.enum(CUSTOM_FIELD_TYPES).describe(CUSTOM_FIELD_TYPES.join(", ")),
        key: z.string().max(40).optional().describe("lower_snake_case, starting with a letter; omit to make it from the label"),
        options: z.array(z.string().min(1).max(60)).max(100).optional().describe("A select's or multiselect's options, by label, in order"),
        inList: z.boolean().optional().describe("Show it as a column on the record type's list (leads, contacts, companies, partners, partnership leads)"),
        target: z.enum(LINK_TARGETS).optional().describe("A relation's record type: lead, contact, company or deal. Required for a relation, refused otherwise; never changes"),
      },
    },
    async (args) => json(await layer.createCustomField(args)),
  );

  server.registerTool(
    "update_custom_field",
    {
      title: "Change a custom field",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      description:
        "Change one of your own fields (managers only), named by its record type and key from list_fields: rename it " +
        "(label), move it (after: the key it goes after, or null for first), show it on its list or not (inList), " +
        "archive it (archived true: it leaves every page, list, CSV and report, and records keep their values) or " +
        "restore it (archived false). option changes one dropdown option: add one (add true with its label), or name " +
        "it by value to rename it, colour it (tone), move it (after) or archive or restore it (records keep an archived " +
        "option). Its key, type and a relation's target never change. Returns the field.",
      inputSchema: {
        entity: ENTITY,
        key: z.string().min(1).max(40).describe("The field's key, from list_fields (builtin false)"),
        label: z.string().min(1).max(60).optional(),
        after: z.string().max(40).nullable().optional().describe("Put it just after this field's key; null puts it first"),
        inList: z.boolean().optional(),
        archived: z.boolean().optional().describe("true archives it, false restores it"),
        option: z
          .object({
            value: z.string().max(60).optional().describe("The option's value, from list_fields' options"),
            add: z.boolean().optional().describe("Add a new option, named by label"),
            label: z.string().min(1).max(60).optional(),
            tone: z.enum(TONES).optional().describe(`Its colour: ${TONES.join(", ")}`),
            after: z.string().max(60).nullable().optional().describe("Put it just after this option's value; null puts it first"),
            archived: z.boolean().optional().describe("true archives the option, false restores it"),
          })
          .strict()
          .optional()
          .describe("One dropdown option to add or change"),
      },
    },
    async (args) => json(await layer.updateCustomField(args)),
  );
}
