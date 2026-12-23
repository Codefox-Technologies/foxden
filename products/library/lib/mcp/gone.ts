import { adminDoes } from "@codefox/shared/mcp/contract.ts";

/** The tools that went, each with what to use now: the answer to a call that still names one (`McpServerOptions.gone`). */
export const LIBRARY_GONE: Readonly<Record<string, string>> = {
  order_space_types: "Use define_space_type with position.",
  graph: "Nothing does this any more. related gives the pages around one, and the links between them.",
  lint: "Nothing does this any more for a whole space. Every save answers with links.unresolved, the links that lead nowhere.",
  page_authors: "Nothing does this any more. page_history says who made each version.",
  suggest_renditions: "Nothing does this any more. mark_rendition marks one you know.",
  tend_space: "Nothing does this any more.",
  brain_report: "Nothing does this any more.",
  brain_runs: "Nothing does this any more.",
  grant_brain_report: "Nothing does this any more.",
  fill_spaces_of_type: "Nothing does this any more.",
  export_configuration: "Nothing does this any more.",
  apply_configuration: "Nothing does this any more.",
  send_test_email: "Nothing does this any more.",
  list_notifications: adminDoes("list_my_notifications"),
  mark_notifications_read: adminDoes("mark_my_notifications_read"),
  clear_notifications: adminDoes("clear_my_notifications"),
  add_person: adminDoes("invite_person"),
  add_agent: adminDoes("create_agent"),
  set_person: adminDoes("grant_app", "revoke_app"),
  set_my_name: adminDoes("set_my_name"),
  set_company_name: adminDoes("name_workspace"),
  describe_updates: adminDoes("list_products"),
  apply_update: adminDoes("update_product"),
  report_bug: adminDoes("report_bug"),
};
