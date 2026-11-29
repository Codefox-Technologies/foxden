import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { RECORD_HINT, unknownToolMessage } from "@codefox/shared/mcp/contract.ts";
import { checkContractFile } from "@codefox/shared/mcp/contract-file.ts";
import type { McpCtx } from "./auth";
import { handleMcpMessage } from "./server";
import { libraryToolset } from "./tools";

/**
 * The tool contract (AGENTS.md, "MCP servers"): what `tools/list` says is what `mcp-contract.json`
 * recorded, so a deploy never breaks a client that cached the list. Needs no database: it reads the
 * definitions, and the unknown-tool answer, not the handlers.
 */

// An admin person on a key that writes is listed every tool (release 4: anyone else is listed fewer, lib/mcp/surface.ts),
// so the contract is the whole surface: a tool hidden from a caller is still one a client may have cached.
const ctx: McpCtx = { user: { id: "usr_x", organisationId: "org_x", role: "admin", kind: "person", name: "X" }, keyRef: "key_x", sessionId: "key_x" };

async function listed() {
  const res = await handleMcpMessage({ jsonrpc: "2.0", id: 1, method: "tools/list" }, ctx, libraryToolset);
  return (res!.result as { tools: Array<{ name: string; inputSchema: Record<string, unknown>; annotations?: Record<string, unknown>; title?: string; description: string }> }).tools;
}

/** The tools that reach someone outside Library (an email, a link that opens to them, Corsac, the bug tracker). */
const OPEN_WORLD = new Set([
  "publish_room",
  "share_page",
  "send_test_email",
  "invite_to_room",
  "send_room_invitations",
  "new_invitee_link",
  "new_room_link",
  "answer_room_question",
  "send_followup_answer",
  "publish_room_terms",
  "decide_room_approval",
  "send_room_document",
  "report_bug",
]);

/** The parity tools that cannot be taken back as they were: each takes confirm repeating its id. */
const DESTRUCTIVE_PARITY = [
  "delete_comment",
  "withdraw_proposal",
  "delete_space_type",
  "revoke_share",
  "new_invitee_link",
  "revoke_room_invitee",
  "remove_unopened_joiners",
  "new_room_link",
  "discard_followup",
  "remove_room_gate_step",
  "clear_notifications",
  "apply_update",
];

describe("the committed tool contract", () => {
  it("matches tools/list: nothing removed, nothing made required, nothing unrecorded", async () => {
    const file = fileURLToPath(new URL("./mcp-contract.json", import.meta.url));
    const { breaks, gaps } = checkContractFile(file, await listed(), process.env.UPDATE_MCP_CONTRACT === "1");
    expect(breaks, "an open session would trip over these").toEqual([]);
    expect(gaps, RECORD_HINT).toEqual([]);
  });

  it("declares every phase 1 tool from the start, the graph's (brought forward from phase 4), phase 2's set_space_sharing (shares) and room_activity (visits), phase 3's six, phase 4's two, the graph screen's six, space types' four, the rooms redesign's list_rooms and release 3's new tools, hybrid search's switch, the setup file's two, the vault export, release 5's lint, 0073's record_sent, H8's two, H9's tend_space, H6's refresh_overview, H10's list_waiting and 0102's brain_report", async () => {
    expect((await listed()).map((t) => t.name).sort()).toEqual(
      [
        "create_space", "diff_versions", "list_pages", "list_spaces", "page_history", "read_page", "related", "room_activity", "save_page", "search", "set_space_quota", "set_space_sharing",
        "propose_edit", "comment", "revert_ai_session", "set_space_collaboration", "watch", "set_notification_choices",
        // The explicit AI session handle (MCP 2026-07-28 has no Mcp-Session-Id).
        "start_ai_session",
        "describe_settings", "set_suite_links",
        "link_pages", "unlink_pages",
        "list_space_types", "define_space_type", "set_space_type", "set_space_look",
        "list_rooms",
        // Release 2: one call to learn the install, and what things are.
        "describe_library",
        "classify_page", "sent_versions", "link_space_to_record",
        // Release 3: small edits and cheap reads.
        "edit_page", "read_pages",
        // Release 3: rename, move, trash and merge; what changed since a cursor.
        "move_page", "merge_pages",
        "changes",
        // Hybrid search (0052): an admin's switch.
        "set_hybrid_search",
        // Release 6: the setup file.
        "export_configuration", "apply_configuration",
        // H5: the method ships.
        "add_starter_templates",
        // Release 6: a space as an Obsidian vault.
        "export_vault",
        // Release 5: what to tidy in a space.
        "lint",
        // Release 4: the link graph's seven reads in one tool (their own names and fetch are gone).
        "graph",
        // Release 7: the brain's switches, identity and run log, and its follow-up drafts (read and asked for, never sent).
        "describe_brain", "set_brain", "brain_runs",
        "list_followups", "draft_followup",
        // Release 7, B4: a client's briefing.
        "client_briefing",
        // Release 7: agents may prepare rooms.
        "prepare_room",
        "publish_room", "unpublish_room", "set_room_access", "read_room_link",
        "read_room", "rename_room", "set_room_keeps_up", "add_whole_to_room", "remove_whole_from_room", "set_whole_opens", "order_room", "set_room_sections", "set_room_front_page", "share_space",
        // 0094: archiving, deleting and restoring a space, and what each would touch.
        "space_holdings", "archive_space", "delete_space", "restore_space", "list_closed_spaces",
        "add_room_items", "remove_room_item", "set_room_item", "set_room_message", "set_room_settings", "set_room_look",
        "delete_room", "restore_room",
        // 0073: a person records a version sent another way.
        "record_sent",
        // H3: past calls from Arctic, counted and started by an admin.
        "load_past_calls",
        // H8: one page per document.
        "mark_rendition", "suggest_renditions",
        // H9: an admin asks the gardener to tend a space now.
        "tend_space",
        // H6: a space's overview page, refreshed on demand (queued).
        "refresh_overview",
        // H10: what waits for a person to review (read only).
        "list_waiting",
        // 0098: the company's room types, what a new room starts with.
        "list_room_types", "set_room_type", "delete_room_type",
        // 0102: the brain's daily report (read only), and a manager's choice of the agent that reads it.
        "brain_report", "grant_brain_report",
        // Everything a screen does, a tool does (lib/mcp/page-tools.ts and the modules beside it).
        // A page's own buttons.
        "duplicate_page", "set_page_key", "set_favourite", "allow_artifact_scripts", "restore_version", "name_version", "set_template_scope", "edit_comment", "delete_comment",
        // Turning down what waits.
        "decline_proposal", "withdraw_proposal", "decline_proposed_page",
        // A space's settings and people.
        "read_space_settings", "set_space_settings", "set_space_member", "request_space_access", "answer_access_request", "set_space_mirror", "pin_space", "delete_space_type", "fill_spaces_of_type", "order_space_types",
        // Settings, People and Account.
        "list_people", "add_person", "add_agent", "set_person", "set_my_name",
        // The organisation's settings.
        "describe_brand", "set_brand", "set_company_name", "describe_connections", "set_fennec_manager", "make_company_spaces", "set_notification_defaults", "send_test_email",
        // Sharing a page.
        "list_page_shares", "share_page", "revoke_share", "shared_with_me", "open_shared",
        // The rest of a room's page.
        "create_room", "refresh_room_deal", "list_room_people", "invite_to_room", "send_room_invitations", "new_invitee_link", "revoke_room_invitee", "remove_unopened_joiners", "new_room_link", "answer_room_question", "set_room_alerts", "read_room_settings", "find_pages_for_room", "request_rooms_may_show", "find_room_references", "add_room_reference", "send_followup_answer", "mark_followup_sent", "discard_followup", "list_front_layouts", "make_room_front_page", "use_front_draft", "set_room_gate_step", "remove_room_gate_step", "publish_room_terms", "decide_room_approval", "send_room_document", "list_signing_templates",
        // Settings, Updates, as every product has it.
        "describe_updates", "apply_update",
        // The screens' remaining reads.
        "read_home", "list_notifications", "mark_notifications_read", "clear_notifications", "list_ai_sessions", "read_ai_session", "draft_page", "render_pdf", "list_pdfs", "add_page_image", "read_page_image", "export_archive", "report_bug", "find_suite_records", "list_trash", "read_proposed_page",
        // Show authors: who wrote each part of a doc.
        "page_authors",
      ].sort(),
    );
  });

  it("adds Show authors as a read of its own (26 Nov 2026): page_authors needs only the page, and changes nothing", async () => {
    const tool = (await listed()).find((t) => t.name === "page_authors")!;
    expect({ params: Object.keys(tool.inputSchema.properties as object), required: tool.inputSchema.required }).toEqual({ params: ["page_id"], required: ["page_id"] });
    expect(tool.annotations?.readOnlyHint).toBe(true);
  });

  it("adds release 2 without breaking a caller: three new tools, and only optional parameters on save_page and list_spaces", async () => {
    const tools = new Map((await listed()).map((t) => [t.name, t]));
    const shape = (name: string) => ({ params: Object.keys(tools.get(name)!.inputSchema.properties as object).sort(), required: [...((tools.get(name)!.inputSchema.required as string[]) ?? [])].sort() });
    expect(shape("classify_page")).toEqual({ params: ["audience", "confidential", "idempotency_key", "page_id"], required: ["idempotency_key", "page_id"] });
    expect(tools.get("classify_page")!.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false, idempotentHint: true });
    // space came after, optional, so a space narrows the answer; key stays the only required one.
    expect(shape("sent_versions")).toEqual({ params: ["key", "limit", "space"], required: ["key"] });
    expect(tools.get("sent_versions")!.annotations?.readOnlyHint).toBe(true);
    expect(shape("list_spaces")).toEqual({ params: ["linked_record"], required: [] });
    expect(shape("save_page").params).toEqual(expect.arrayContaining(["made_from", "dry_run"]));
    expect(shape("save_page").required).toEqual(["base_version", "idempotency_key"]);
    expect(shape("link_space_to_record")).toEqual({ params: ["idempotency_key", "linked_record_id", "space"], required: ["idempotency_key", "linked_record_id", "space"] });
  });

  it("adds release 3's small edits and cheap reads without breaking a caller: read_page gains two optional parameters and keeps version an integer", async () => {
    const tools = new Map((await listed()).map((t) => [t.name, t]));
    const shape = (name: string) => ({ params: Object.keys(tools.get(name)!.inputSchema.properties as object).sort(), required: [...((tools.get(name)!.inputSchema.required as string[]) ?? [])].sort() });
    const read = tools.get("read_page")!.inputSchema.properties as Record<string, { type?: unknown; enum?: string[] }>;
    expect(shape("read_page").params).toEqual(expect.arrayContaining(["mode", "section"]));
    expect(shape("read_page").required).toEqual(["page_id"]);
    expect(read.version!.type).toBe("integer");
    expect(read.mode!.enum).toEqual(["full", "outline", "section", "front_matter", "concise"]);
    expect(shape("read_pages")).toEqual({ params: ["limit", "mode", "page_ids"], required: ["page_ids"] });
    expect(tools.get("read_pages")!.annotations?.readOnlyHint).toBe(true);
    // An append may leave its base out, so edit_page's is optional from its first recording.
    // session_id is start_ai_session's handle (lib/mcp/session.ts), taken by every write that records its session.
    // H18 adds link_mentions, optional.
    expect(shape("edit_page")).toEqual({ params: ["base_version", "edits", "idempotency_key", "link_mentions", "note", "page_id", "session_id"], required: ["edits", "idempotency_key", "page_id"] });
    expect(tools.get("edit_page")!.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false, idempotentHint: true });
    expect(tools.get("save_page")!.description).toMatch(/overwrites the whole page: to change part of a doc, use edit_page/);
  });

  it("adds hybrid search without breaking a caller (0052): search gains an optional mode, never a wider type for a parameter it had", async () => {
    const tools = new Map((await listed()).map((t) => [t.name, t]));
    const search = tools.get("search")!.inputSchema;
    expect(search.required).toEqual(["query"]);
    expect((search.properties as Record<string, { enum?: string[]; type?: string }>).mode).toMatchObject({ type: "string", enum: ["keyword", "hybrid"] });
    expect(tools.get("set_hybrid_search")!.inputSchema.required).toEqual(["on", "idempotency_key"]);
  });

  it("adds release 7's brain without breaking a caller: three new tools, every parameter but the key optional", async () => {
    const tools = new Map((await listed()).map((t) => [t.name, t]));
    const shape = (name: string) => ({ params: Object.keys(tools.get(name)!.inputSchema.properties as object).sort(), required: [...((tools.get(name)!.inputSchema.required as string[]) ?? [])].sort() });
    expect(shape("describe_brain")).toEqual({ params: ["space"], required: [] });
    expect(shape("set_brain")).toEqual({ params: ["capability", "idempotency_key", "identity_id", "on", "options", "run_cap", "space"], required: ["idempotency_key"] });
    expect(shape("brain_runs")).toEqual({ params: ["capability", "limit", "run_id", "space"], required: [] });
    expect(tools.get("describe_brain")!.annotations?.readOnlyHint).toBe(true);
    expect(tools.get("brain_runs")!.annotations?.readOnlyHint).toBe(true);
    expect(tools.get("set_brain")!.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false, idempotentHint: true });
    expect(shape("load_past_calls")).toEqual({ params: ["idempotency_key", "load_id", "since", "start", "stop"], required: ["idempotency_key"] });
  });

  it("adds B4's client_briefing without breaking a caller: a new tool, write optional, idempotent by its key", async () => {
    const tools = new Map((await listed()).map((t) => [t.name, t]));
    const def = tools.get("client_briefing")!;
    expect(Object.keys(def.inputSchema.properties as object).sort()).toEqual(["idempotency_key", "space", "write"]);
    expect([...((def.inputSchema.required as string[]) ?? [])].sort()).toEqual(["idempotency_key", "space"]);
    expect(def.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false });
  });

  it("adds the rooms redesign without breaking a caller (0044, 0045): room_activity keeps its parameters; list_rooms reads and needs nothing (deleted came after, 17 Nov 2026, optional)", async () => {
    const tools = new Map((await listed()).map((t) => [t.name, t]));
    const shape = (name: string) => ({ params: Object.keys(tools.get(name)!.inputSchema.properties as object).sort(), required: [...((tools.get(name)!.inputSchema.required as string[]) ?? [])].sort() });
    expect(shape("room_activity")).toEqual({ params: ["kind", "limit", "offset", "room", "since"], required: [] });
    expect(shape("list_rooms")).toEqual({ params: ["deleted"], required: [] });
    expect(tools.get("list_rooms")!.annotations?.readOnlyHint).toBe(true);
  });

  it("adds deleting a room and bringing it back (17 Nov 2026): each needs the room and a key, and only the deletion is destructive", async () => {
    const tools = new Map((await listed()).map((t) => [t.name, t]));
    for (const name of ["delete_room", "restore_room"]) {
      const def = tools.get(name)!;
      expect(Object.keys(def.inputSchema.properties as object).sort(), name).toEqual(["idempotency_key", "room", "session_id"].filter((k) => k in (def.inputSchema.properties as object)).sort());
      expect([...((def.inputSchema.required as string[]) ?? [])].sort(), name).toEqual(["idempotency_key", "room"]);
      expect(def.inputSchema.additionalProperties, name).toBe(false);
    }
    expect(tools.get("delete_room")!.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false });
    expect(tools.get("restore_room")!.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false });
    expect(tools.get("delete_room")!.description).toContain("restore_room brings the room back");
  });

  it("adds the setup file as two tools (build phase release 6): export reads and takes nothing; apply needs the file and a key, and is a dry run unless told", async () => {
    const tools = new Map((await listed()).map((t) => [t.name, t]));
    const shape = (name: string) => ({ params: Object.keys(tools.get(name)!.inputSchema.properties as object).sort(), required: [...((tools.get(name)!.inputSchema.required as string[]) ?? [])].sort() });
    expect(shape("export_configuration")).toEqual({ params: [], required: [] });
    expect(tools.get("export_configuration")!.annotations?.readOnlyHint).toBe(true);
    expect(shape("apply_configuration")).toEqual({ params: ["configuration", "dry_run", "idempotency_key"], required: ["configuration", "idempotency_key"] });
  });

  it("adds space types without breaking a caller (0043): create_space keeps kind and fennec_company_id and gains two optional parameters; a logo is set only on the looks' and the brand's tools", async () => {
    const tools = new Map((await listed()).map((t) => [t.name, t]));
    const shape = (name: string) => ({ params: Object.keys(tools.get(name)!.inputSchema.properties as object).sort(), required: [...((tools.get(name)!.inputSchema.required as string[]) ?? [])].sort() });
    // Release 5: create_space copies its type's starting template in the caller's AI session, so it takes session_id.
    expect(shape("create_space")).toEqual({ params: ["fennec_company_id", "idempotency_key", "kind", "linked_record_id", "name", "session_id", "type", "visibility"], required: ["idempotency_key", "name"] });
    expect((tools.get("create_space")!.inputSchema.properties as Record<string, { enum?: string[] }>).kind!.enum).toEqual(["team", "client"]);
    expect(shape("list_space_types")).toEqual({ params: [], required: [] });
    expect(tools.get("list_space_types")!.annotations?.readOnlyHint).toBe(true);
    expect(shape("set_space_type")).toEqual({ params: ["idempotency_key", "space", "type"], required: ["idempotency_key", "space", "type"] });
    // A logo, as base64, alongside the rest of the look.
    expect(shape("set_space_look")).toEqual({ params: ["emoji", "hue", "icon", "idempotency_key", "logo_base64", "remove_logo", "space"], required: ["idempotency_key", "space"] });
    expect(shape("define_space_type").required).toEqual(["idempotency_key"]);
    // Logos were set on the screen only (the owner's ruling 6) until the ruling: the looks' own
    // tools and the brand's take one, and nothing else does.
    for (const t of tools.values()) expect(Object.keys(t.inputSchema.properties as object).filter((p) => /logo/.test(p)), t.name).toEqual(["set_space_look", "set_room_look", "set_brand"].includes(t.name) ? ["logo_base64", "remove_logo"] : ["describe_brand", "read_room_settings"].includes(t.name) ? ["include_logo"] : []);
  });

  it("gives phase 4's tools the parameters the plan names, and related only an optional suite; there is no ask tool, and ask_reads is set nowhere", async () => {
    const tools = new Map((await listed()).map((t) => [t.name, t]));
    const shape = (name: string) => ({ params: Object.keys(tools.get(name)!.inputSchema.properties as object).sort(), required: [...((tools.get(name)!.inputSchema.required as string[]) ?? [])].sort() });
    expect(shape("related")).toEqual({ params: ["depth", "limit", "page_id", "suite"], required: ["page_id"] });
    expect(shape("describe_settings")).toEqual({ params: [], required: [] });
    expect(tools.get("describe_settings")!.annotations?.readOnlyHint).toBe(true);
    expect(shape("set_suite_links")).toEqual({ params: ["app", "idempotency_key", "on"], required: ["app", "idempotency_key", "on"] });
    expect((tools.get("set_suite_links")!.inputSchema.properties as Record<string, { enum?: string[] }>).app!.enum).toEqual(["fennec", "arctic", "corsac"]);
    // Ask is a person's, on screen (§13.2): the customer's own AI reads the pages itself.
    expect([...tools.keys()].filter((n) => /(^|_)ask($|_)/.test(n))).toEqual([]);
    // Whether Ask may read a space decides what AI may read, so no tool sets it (phase 3's question 4).
    for (const t of tools.values()) expect(Object.keys(t.inputSchema.properties as object), t.name).not.toContain("ask_reads");
  });

  it("gives phase 3's tools the parameters the plan names, required as it says, and adds only optional ones to phase 2's", async () => {
    const tools = new Map((await listed()).map((t) => [t.name, t]));
    const shape = (name: string) => ({ params: Object.keys(tools.get(name)!.inputSchema.properties as object).sort(), required: [...((tools.get(name)!.inputSchema.required as string[]) ?? [])].sort() });
    // session_id: the optional AI session handle every session-recording write gained (lib/mcp/session.ts).
    expect(shape("propose_edit")).toEqual({ params: ["base_version", "idempotency_key", "markdown", "note", "page_id", "session_id"], required: ["base_version", "idempotency_key", "markdown", "page_id"] });
    expect(shape("comment")).toEqual({
      params: ["body", "change", "idempotency_key", "page_id", "pdf_page", "proposal_id", "quote", "quote_after", "quote_before", "reply_to", "resolve", "session_id", "version"],
      required: ["body", "idempotency_key", "page_id"],
    });
    expect(shape("revert_ai_session")).toEqual({ params: ["dry_run", "idempotency_key", "session_id"], required: ["idempotency_key", "session_id"] });
    expect(shape("set_space_collaboration")).toEqual({
      params: ["comments_from", "idempotency_key", "offer_organisation_templates", "review_asks", "space", "suggestions_from"],
      required: ["idempotency_key", "space"],
    });
    expect(shape("watch")).toEqual({ params: ["branch", "idempotency_key", "page_id", "space", "watching"], required: ["idempotency_key", "watching"] });
    // H10 adds waiting_summary, optional; ai_mentions, optional.
    expect(shape("set_notification_choices")).toEqual({
      params: ["ai_mentions", "digest", "digest_hour", "email", "idempotency_key", "inbox", "time_zone", "topic", "waiting_summary", "watch_on_edit"],
      required: ["idempotency_key"],
    });
    // "AI writes directly" is read over MCP and never switched there (question 4).
    expect(shape("set_space_collaboration").params).not.toContain("ai_writes_directly");
    expect(shape("read_page").params).toEqual(expect.arrayContaining(["include_comments", "include_proposals"]));
    expect(shape("save_page").params).toEqual(expect.arrayContaining(["version_name", "from_template"]));
    expect(shape("search").params).toContain("template");
    expect(shape("read_page").required).toEqual(["page_id"]);
    expect(shape("save_page").required).toEqual(["base_version", "idempotency_key"]);
    expect(shape("link_space_to_record")).toEqual({ params: ["idempotency_key", "linked_record_id", "space"], required: ["idempotency_key", "linked_record_id", "space"] });
    expect(shape("search").required).toEqual(["query"]);
  });

  it("makes every write name its base version and carry an idempotency key, from the first recording (§12)", async () => {
    const tools = new Map((await listed()).map((t) => [t.name, t]));
    expect(tools.get("save_page")!.inputSchema.required).toEqual(expect.arrayContaining(["base_version", "idempotency_key"]));
    expect(tools.get("create_space")!.inputSchema.required).toEqual(expect.arrayContaining(["idempotency_key"]));
    for (const t of tools.values()) if (t.annotations?.readOnlyHint === false) expect(t.inputSchema.required, t.name).toContain("idempotency_key");
  });

  it("carries files in read_page and save_page, a file's type read from its bytes rather than sent", async () => {
    const tools = new Map((await listed()).map((t) => [t.name, t]));
    expect(Object.keys(tools.get("read_page")!.inputSchema.properties as object)).toContain("as");
    const save = Object.keys(tools.get("save_page")!.inputSchema.properties as object);
    expect(save).toEqual(expect.arrayContaining(["file_name", "content_base64", "upload_size"]));
    expect(save).not.toContain("content_type");
  });

  it.each(libraryToolset.map((t) => [t.def.name, t.def] as const))("%s has a title, a description and explicit hints", (_name, def) => {
    expect(def.title?.trim()).toBeTruthy();
    expect(def.description.trim()).toBeTruthy();
    expect(typeof def.annotations?.readOnlyHint).toBe("boolean");
    // Nothing here reaches outside Library (no share, no email, §12), but publish_room: it opens a room to the people
    // outside it is for and, with send, mails them; and, from the ruling (everything a
    // screen does, a tool does), the tools that share, invite, mail, answer a visitor, let someone in, ask Corsac to send
    // or report a bug, each only where its screen's own rules let it.
    expect(def.annotations?.openWorldHint).toBe(OPEN_WORLD.has(def.name));
    // Destructive (the gateway classifies calls by these hints): a revert, what can put a page in the trash: move_page
    // (whose move to another space may also drop a page's earlier versions) and merge_pages, and delete_space, which takes
    // a space, its rooms and its shares from everyone (0094; restorable for the trash's days), and delete_room_type, which
    // takes one of the company's own room types for good (0098; only one no room was made as), and delete_room, which stops
    // every link people hold to a room (restore_room brings it back). Every other write adds.
    // the screens' own deletes, stops and clears too (DESTRUCTIVE_PARITY), each taking confirm.
    if (def.annotations?.readOnlyHint === false) expect(def.annotations?.destructiveHint).toBe(["revert_ai_session", "move_page", "merge_pages", "delete_space", "delete_room_type", "delete_room", ...DESTRUCTIVE_PARITY].includes(def.name));
  });
});

describe("an unknown tool", () => {
  it("is answered with the suite's message, which says how to refresh the list", async () => {
    const res = await handleMcpMessage({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "share_pages", arguments: {} } }, ctx, libraryToolset);
    expect(res!.error).toEqual({ code: -32602, message: unknownToolMessage("share_pages") });
  });
});
