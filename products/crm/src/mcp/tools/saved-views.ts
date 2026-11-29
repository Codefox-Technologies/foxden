import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod/v3";
import { VIEW_LISTS, VIEW_LIST_KEYS, type ViewList } from "@/modules/saved-views/query";
import { columnsOf, hideable, LIST_NAMES, type ListName } from "@/modules/settings/columns";

/**
 * Saved views, and favourites, over MCP (Corwin): every key's, acting as its owner, so an
 * agent can open "my overdue website leads" by name. Sharing a view with
 * everyone, and deleting someone else's shared one, is an admin's, as on the
 * lists' Views menu; the service refuses the rest. Bound in `runtime.ts`;
 * faked in the tests.
 */
export interface SavedViewsLayer {
  listSavedViews(input: { list?: ViewList }): Promise<unknown>;
  saveView(input: { viewId?: string; list?: string; name?: string; query?: string; visibility?: string; position?: number; board?: { group?: string; fields?: string[]; total?: string | null } }): Promise<unknown>;
  deleteView(input: { viewId: string }): Promise<unknown>;
  pinView(input: { viewId: string; pinned?: boolean }): Promise<unknown>;
  /** The key owner's starred records (Corwin): the sidebar's Favourites. */
  listFavourites(): Promise<unknown>;
  setFavourite(input: { recordId: string; favourite?: boolean; position?: number }): Promise<unknown>;
  /** The key owner's own columns per list (Corwin): what each list's Options menu saves. */
  listColumns(): Promise<unknown>;
  setListColumns(input: { list: ListName; order?: string[]; off?: string[]; widths?: Record<string, number>; reset?: boolean }): Promise<unknown>;
}

const json = (value: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(value) }] });
const LIST = z.enum(VIEW_LIST_KEYS as [ViewList, ...ViewList[]]);
const viewId = z.string().min(1).max(64).describe("The view's id (vw_…), from list_saved_views");
const PARAMS = VIEW_LIST_KEYS.map((list) => `${list}: ${VIEW_LISTS[list].params.join(", ")}`).join("; ");

export function registerSavedViewTools(server: McpServer, layer: SavedViewsLayer): void {
  server.registerTool(
    "list_saved_views",
    {
      title: "List saved views",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "List the saved views of the Leads, Opportunities (deals), Contacts, Companies, Tasks, Partnership Leads " +
        "(partnerLeads) and Partners lists that you can see: your own and the ones shared with everyone, in the menu's " +
        "order (the ones their owner placed first, then A to Z). Each has its id, list, name, query (the list's own " +
        "URL params), href (the link path that opens it, e.g. /leads?owner=usr_…&leadSource=website), visibility (private " +
        "or org), ownerName, mine, pinned (in your sidebar), canEdit and canDelete. A person opens a view at its " +
        "href; its query says what it filters.",
      inputSchema: { list: LIST.optional().describe("One list; omit for every list") },
    },
    async (args) => json(await layer.listSavedViews(args)),
  );

  server.registerTool(
    "save_view",
    {
      title: "Save a view",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      description:
        "Save a list's filters, sort and layout as a named view, or change one of your own (viewId). A new view needs " +
        "list; without a name it is named from what it filters, as the lists' Save as new view does (\"Owner: Sam · Status: Contacted\"); query is the list's URL params (\"status=&owner=usr_…&sort=createdAt&dir=desc\"; empty is " +
        `the list as it opens). Each list keeps only its own params, and any other is refused: ${PARAMS}; leads, contacts, ` +
        "companies, deals, partners and partnerLeads also keep cf.<key>=<value>, their own fields as list_* fields filters them, " +
        "a key or value the field cannot take refused. page is " +
        "dropped, since a view opens on page one. visibility is private (just you, the default) or org (everyone, " +
        "managers only). position moves one of yours to that place among your views of its list (1 is first). board " +
        "makes it a board (leads, contacts, companies, deals) as the board's Edit does: group (a count_by_field field; on " +
        "deals stage, owner, brand, source or cf.<key> of an own dropdown or yes/no field, its columns read-only), " +
        "fields (the card's fields in order, the list's column keys and cf.<key>; on deals value, expectedClose, health, " +
        "contact and cf.<key>; [] for none) and total (a money or number column added up under each column, null for " +
        "only the count; not on deals, whose columns already total their value). Only the person who saved a view changes " +
        "it. Returns the view as list_saved_views shows it.",
      inputSchema: {
        viewId: z.string().min(1).max(64).optional().describe("Change this view of yours (vw_…, from list_saved_views); omit to save a new one"),
        list: LIST.optional().describe("The list the view is of; needed for a new view"),
        name: z.string().min(1).max(60).optional().describe("What it is called, e.g. \"My overdue website leads\"; a new view without one is named from its filters"),
        query: z.string().max(2000).optional().describe("The list's own URL params, without the path"),
        visibility: z.enum(["private", "org"]).optional().describe("private (just you) or org (everyone, managers only)"),
        position: z.number().int().min(1).max(1000).optional().describe("Changing a view: its place among your views of its list, 1 first"),
        board: z
          .object({
            group: z.string().min(1).max(80).optional().describe("The field the board groups by"),
            fields: z.array(z.string().min(1).max(90)).max(40).optional().describe("The card's fields in order; [] for none"),
            total: z.string().min(1).max(90).nullable().optional().describe("The column added up under each column; null for only the count"),
          })
          .optional()
          .describe("Make it a board, with its card fields and column total"),
      },
    },
    async (args) => json(await layer.saveView(args)),
  );

  server.registerTool(
    "delete_view",
    {
      title: "Delete a saved view",
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
      description:
        "Delete a saved view: your own, or as a manager one shared with everyone. Everyone who pinned it loses it from " +
        "their sidebar. The audit trail keeps its name and query.",
      inputSchema: { viewId },
    },
    async (args) => json(await layer.deleteView(args)),
  );

  server.registerTool(
    "pin_view",
    {
      title: "Pin a saved view",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description:
        "Pin a saved view you can see to your sidebar, under its list, or unpin it (pinned false). Pins are yours " +
        "alone. Returns the view as list_saved_views shows it.",
      inputSchema: { viewId, pinned: z.boolean().optional().describe("true (the default) pins it, false unpins it") },
    },
    async (args) => json(await layer.pinView(args)),
  );

  server.registerTool(
    "list_favourites",
    {
      title: "List favourites",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "List your favourites: the leads, contacts, companies, opportunities and partners you starred, at the top of " +
        "your sidebar, in your order. Each has recordId, kind (lead, contact, company, deal, partner), name and href " +
        "(the record's page). A deleted record or an archived person is left out.",
      inputSchema: {},
    },
    async () => json(await layer.listFavourites()),
  );

  server.registerTool(
    "set_favourite",
    {
      title: "Set a favourite",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description:
        "Add a record to your favourites (favourite true, the default), take it off (false), or move it to position " +
        "among your favourites (1 is first). recordId is a lead (lead_…), contact (cnt_…), company (cmp_…), opportunity " +
        "(dl_…) or partner (prt_…) id. Favourites are yours alone. Returns your favourites as list_favourites shows them.",
      inputSchema: {
        recordId: z.string().min(1).max(64).describe("The record's id (lead_…, cnt_…, cmp_…, dl_… or prt_…), from search_records, list_leads, list_contacts, list_companies or list_deals"),
        favourite: z.boolean().optional().describe("true (the default) stars it, false takes it off"),
        position: z.number().int().min(1).max(1000).optional().describe("Its place among your favourites, 1 first"),
      },
    },
    async (args) => json(await layer.setFavourite(args)),
  );

  server.registerTool(
    "set_list_columns",
    {
      title: "Set your list columns",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description:
        "Set the columns you see on a list, their order and widths, as the list's Options menu and column headers do " +
        "(a heading dragged to move it, its edge dragged to resize it): yours alone, on every machine. order lists " +
        "column keys in the order you want them (a column left out keeps its place after them), off the columns to " +
        "hide, widths each column's width in pixels ({ \"location\": 180 }; {} gives every column its own width back); " +
        "each replaces that part of what you keep now, and reset true goes back to the list's own columns. A list's " +
        "filters are its address: save one with save_view's query, as a heading's Filter writes it. Keys are the list's own (" +
        LIST_NAMES.map((list) => `${list}: ${columnsOf(list).filter(hideable).join(", ")}`).join("; ") +
        ") and a manager's own field as cf.<key> from list_fields (leads, contacts, companies, deals, partners, partnerLeads). The first column, which " +
        "links to the record, never moves or hides. A column a manager hid for everyone (set_setting hidden_columns or " +
        "hidden_fields) stays hidden whatever this says. describe_configuration reads yours. Returns the list's choice, " +
        "null after reset.",
      inputSchema: {
        list: z.enum(LIST_NAMES as [ListName, ...ListName[]]).describe(LIST_NAMES.join(", ")),
        order: z.array(z.string().min(1).max(90)).max(80).optional().describe("Column keys in the order to show them"),
        off: z.array(z.string().min(1).max(90)).max(80).optional().describe("Column keys to hide; [] shows them all"),
        widths: z.record(z.string().min(1).max(90), z.number().int().min(64).max(800)).optional().describe("Column key to width in pixels, 64 to 800; {} back to the list's own widths"),
        reset: z.boolean().optional().describe("Drop your own choice and see the list's own columns again"),
      },
    },
    async (args) => json({ list: args.list, columns: await layer.setListColumns(args) }),
  );
}
