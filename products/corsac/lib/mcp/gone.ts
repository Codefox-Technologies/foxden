import { adminDoes } from "@codefox/shared/mcp/contract.ts";

/**
 * What to use instead of a tool that went: the answer to a call that still names one
 * (`McpServerOptions.gone`).
 */
export const CORSAC_GONE: Readonly<Record<string, string>> = {
  list_archived: "Use search_documents, or list_templates, with archived true.",
  get_document_links: "Use get_document, which gives the links too.",
  delete_template: "Use delete_document, which takes a template as well.",
  preview_bulk_send: "Use bulk_send_template: it checks every row first, and one bad row sends nothing.",
  get_webhook: "Use list_webhooks, which says what each one got back last.",
  list_jobs: "Use get_document: unfinished lists the work that gave up on it.",
  retry_job: "Use retry_document_work with the document.",
  get_sharing_settings: "Use get_settings.",
  get_company_settings: "Use get_settings.",
  update_branding: "Use update_settings.",
  set_library_room_delivery: "Use update_settings.",
  set_library_filing: "Use update_settings.",
  suggest_invite: "Nothing does this any more: write the invitation yourself.",
  invite_user: adminDoes("invite_person"),
  list_invites: adminDoes("list_invitations"),
  revoke_invite: adminDoes("revoke_invitation"),
  set_user_role: adminDoes("grant_app"),
  set_user_active: adminDoes("grant_app", "revoke_app"),
  get_me: adminDoes("get_my_profile"),
  list_notifications: adminDoes("list_my_notifications"),
  mark_notifications_read: adminDoes("mark_my_notifications_read"),
  clear_notifications: adminDoes("clear_my_notifications"),
  get_notification_preferences: adminDoes("get_my_notification_preferences"),
  update_notification_preferences: adminDoes("set_my_notification_preferences"),
  get_update_status: adminDoes("list_products"),
  apply_update: adminDoes("update_product"),
  report_bug: adminDoes("report_bug"),
};
