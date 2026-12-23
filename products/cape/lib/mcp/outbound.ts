import { z } from "zod/v3";
import * as campaigns from "@/app/api/admin/campaigns/route";
import * as campaign from "@/app/api/admin/campaigns/[id]/route";
import * as campaignLeads from "@/app/api/admin/campaigns/[id]/leads/route";
import * as campaignLead from "@/app/api/admin/campaigns/[id]/leads/[leadId]/route";
import * as campaignListsRoute from "@/app/api/admin/campaigns/[id]/lists/route";
import * as campaignStateRoute from "@/app/api/admin/campaigns/[id]/state/route";
import * as lists from "@/app/api/admin/lists/route";
import * as list from "@/app/api/admin/lists/[id]/route";
import * as listArchive from "@/app/api/admin/lists/[id]/archive/route";
import * as listMapping from "@/app/api/admin/lists/[id]/mapping/route";
import * as listRejected from "@/app/api/admin/lists/[id]/rejected/route";
import * as listRows from "@/app/api/admin/lists/[id]/rows/route";
import * as listUpload from "@/app/api/admin/lists/upload/route";
import * as outcomeSets from "@/app/api/admin/outcome-sets/route";
import * as outcomeSet from "@/app/api/admin/outcome-sets/[id]/route";
import * as suppression from "@/app/api/admin/suppression/route";
import { campaignInput, campaignLists, campaignPatch, campaignState, leadPatch, outcomeSetPatch, outcomeSetPost } from "@/lib/campaigns/validate";
import { mappingPut } from "@/lib/lists/admin";
import { suppressionPost } from "@/lib/outbound/suppression";
import { CUSTOMERS } from "@/lib/place-names";
import { DESTROY, READ, SET, WRITE, id, tool } from "./define";

const campaignId = { id: { arg: "campaignId", describe: id("campaign (cmp_…)", "list_campaigns") } };
const listId = { id: { arg: "listId", describe: id("list (lst_…)", "list_call_lists") } };
const setId = { id: { arg: "outcomeSetId", describe: "The id of a set of call outcomes, from list_outcome_sets." } };
const [dncAdd, dncRemove] = suppressionPost.options;

/** Call lists, the campaigns that say how each is called, call outcomes and do not call: who outbound calls go to, under which rules. */
export const outboundTools = [
  tool({ name: "list_campaigns", title: "List campaigns", screen: "/outreach", route: campaigns, method: "GET", path: "/api/admin/campaigns", hints: READ,
    description: "Every campaign with its counts of people, plus what a new one can use: outbound call outcomes, clients and their numbers, the call lists that can join, the outcomes a rule can name, limits and defaults." }),
  tool({ name: "get_campaign", title: "Get a campaign", screen: "/outreach", route: campaign, method: "GET", path: "/api/admin/campaigns/[id]", params: campaignId, hints: READ,
    description: "One campaign's detail: its rules, call lists, caller ID, call outcomes and `version` (send it back on every change)." }),
  tool({ name: "create_campaign", title: "Create a campaign", screen: "/outreach", route: campaigns, method: "POST", path: "/api/admin/campaigns", body: campaignInput, hints: WRITE,
    description: "Create a campaign as a draft. It dials nothing until it holds call lists and is moved to active (set_campaign_state). Kept in the Activity log." }),
  tool({ name: "update_campaign", title: "Update a campaign", screen: "/outreach", route: campaign, method: "PATCH", path: "/api/admin/campaigns/[id]", params: campaignId,
    body: campaignPatch, hints: SET, description: "Change a campaign's name, rules, caller ID or call outcomes. Send the `version` from get_campaign; a stale one is refused. Kept in the Activity log." }),
  tool({ name: "set_campaign_lists", title: "Set a campaign's call lists", screen: "/outreach", route: campaignListsRoute, method: "PUT", path: "/api/admin/campaigns/[id]/lists",
    params: campaignId, body: campaignLists, hints: SET,
    description: "Replace the call lists a campaign holds, each this client's, with this reason for the call, not archived, in no other campaign. A list leaves only while none of its people is in flight." }),
  tool({ name: "set_campaign_state", title: "Start, pause or archive a campaign", screen: "/outreach", route: campaignStateRoute, method: "POST", path: "/api/admin/campaigns/[id]/state",
    params: campaignId, body: campaignState, hints: { ...DESTROY, openWorld: true }, confirm: "campaignId",
    description: "Move a campaign draft → active ⇄ paused, or to archived (final). Active means its people are offered to agents to call. Kept in the Activity log." }),
  tool({ name: "list_campaign_leads", outside: true, title: "A campaign's people", screen: "/outreach", route: campaignLeads, method: "GET", path: "/api/admin/campaigns/[id]/leads", params: campaignId,
    query: z.object({ state: z.enum(["new", "previewing", "resting", "blocked", "done"]).optional(), page: z.number().int().min(1).optional().describe("100 a page.") }), hints: READ,
    description: "A campaign's people, 100 a page, with where its retry rules left each (when, which number, why held or closed). Names: kept in the Activity log." }),
  tool({ name: "update_campaign_lead", outside: true, title: "Update a person on a campaign", screen: "/outreach", route: campaignLead, method: "PATCH", path: "/api/admin/campaigns/[id]/leads/[leadId]",
    params: { ...campaignId, leadId: { arg: "leadId", describe: id("person (led_…)", "list_campaign_leads") } }, body: leadPatch, hints: SET,
    description: "Set a person's own caller ID (null removes it), and/or release a person held for one agent, with a reason. Kept in the Activity log." }),
  tool({ name: "list_outcome_sets", title: "Call outcomes", screen: "/admin/calling", route: outcomeSets, method: "GET", path: "/api/admin/outcome-sets", hints: READ,
    description: "The sets of call outcomes (the two built-ins first, then this instance's own) that a call's after-call form chooses from." }),
  tool({ name: "get_outcome_set", title: "Get a set of call outcomes", screen: "/admin/calling", route: outcomeSet, method: "GET", path: "/api/admin/outcome-sets/[id]", params: setId, hints: READ,
    description: "One set of call outcomes: its current definition, every version, and the campaigns that use it." }),
  tool({ name: "create_outcome_set", title: "Create a set of call outcomes", screen: "/admin/calling", route: outcomeSets, method: "POST", path: "/api/admin/outcome-sets", body: outcomeSetPost, hints: WRITE,
    description: "Create a set of call outcomes (version 1), from a definition or as a copy of `fromSetId`. Kept in the Activity log." }),
  tool({ name: "update_outcome_set", title: "Update a set of call outcomes", screen: "/admin/calling", route: outcomeSet, method: "PATCH", path: "/api/admin/outcome-sets/[id]", params: setId,
    body: outcomeSetPatch, hints: SET, description: "Save the next version of a set of call outcomes (send the current `version`). Built-ins cannot change; a campaign's rules may not lose an outcome they name." }),
  tool({ name: "list_call_lists", title: "List call lists", screen: "/outreach", route: lists, method: "GET", path: "/api/admin/lists", hints: READ,
    description: "The lists of people to call, saved column templates, the clients and their numbers, and the upload's limits." }),
  tool({ name: "get_call_list", outside: true, title: "Get a call list", screen: "/outreach", route: list, method: "GET", path: "/api/admin/lists/[id]", params: listId, hints: READ,
    description: "One list's header, state and first rows (names and numbers, so the read is kept in the Activity log)." }),
  tool({ name: "get_call_list_rows", outside: true, title: "A list's row report", screen: "/outreach", route: listRows, method: "GET", path: "/api/admin/lists/[id]/rows", params: listId, hints: READ,
    query: z.object({ filter: z.enum(["all", "accepted", "rejected"]).optional(),
      reason: z.enum(["missing_name", "invalid_number", "country_not_allowed", "not_za", "own_number", "duplicate", "suppressed", "no_basis"]).optional(),
      page: z.number().int().min(1).max(10_000).optional() }),
    description: "A list's per-row report, 100 rows a page: accepted and rejected, with why. Kept in the Activity log." }),
  tool({ name: "get_call_list_rejected_csv", outside: true, title: "A list's rejected rows", screen: "/outreach", route: listRejected, method: "GET", path: "/api/admin/lists/[id]/rejected",
    params: listId, hints: READ, description: "The rows a list rejected, as uploaded plus Reason and Detail, as CSV text. Kept in the Activity log." }),
  tool({ name: "upload_call_list", outside: true, title: "Upload a call list", screen: "/outreach", route: listUpload, method: "POST", path: "/api/admin/lists/upload", hints: WRITE,
    raw: { schema: z.object({ csv: z.string().min(1).describe("The file's text: a header row, then one row per person."),
      listName: z.string().max(200).optional(), fileName: z.string().max(200).optional().describe("Default list.csv.") }),
      build: a => ({ body: String(a.csv), headers: { "content-type": "text/csv", "x-cape-file-name": encodeURIComponent(String(a.fileName ?? "list.csv")),
        ...(a.listName ? { "x-cape-list-name": encodeURIComponent(String(a.listName)) } : {}) } }) },
    description: "Upload a CSV list of people to call. It arrives `mapping`: say which columns are what with map_call_list, then the worker checks every row. Kept in the Activity log." }),
  tool({ name: "map_call_list", outside: true, title: "Map a list's columns", screen: "/outreach", route: listMapping, method: "PUT", path: "/api/admin/lists/[id]/mapping", params: listId,
    body: mappingPut, hints: WRITE, description: "Once, while a list is `mapping`: which columns are names and numbers, the reason for the call, its lawful basis, and whether calls are recorded. It is then queued for checking." }),
  tool({ name: "archive_call_list", title: "Archive a call list", screen: "/outreach", route: listArchive, method: "POST", path: "/api/admin/lists/[id]/archive", params: listId,
    hints: DESTROY, confirm: "listId", description: "Archive a list: never dialable again, and everyone still open on it is closed. Final." }),
  tool({ name: "list_do_not_call", title: "Do not call", screen: "/admin/calling", route: suppression, method: "GET", path: "/api/admin/suppression", hints: READ,
    query: z.object({ removed: z.enum(["1"]).optional().describe("`1` includes removed entries.") }),
    description: "The do-not-call list in force (and with `removed`, the removed entries too, who removed them and why)." }),
  tool({ name: "add_do_not_call", title: "Add to do not call", screen: "/admin/calling", route: suppression, method: "POST", path: "/api/admin/suppression", body: dncAdd,
    fixed: { action: "add" }, hints: WRITE, description: "Put a number on the do-not-call list, with an optional reason. Every outbound call to it is refused from then on." }),
  tool({ name: "remove_do_not_call", title: "Remove from do not call", screen: "/admin/calling", route: suppression, method: "POST", path: "/api/admin/suppression", body: dncRemove,
    fixed: { action: "remove" }, hints: DESTROY, confirm: "id",
    description: `Take a number off the do-not-call list (by its entry id, sup_…, from list_do_not_call), so it may be called again. An entry with \`inFennec\` true is also refused in ${CUSTOMERS}, which keeps it: allow calls again on the contact there too. The entry is kept with who removed it.` }),
];
