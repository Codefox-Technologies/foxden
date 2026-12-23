import { adminDoes } from "@codefox/shared/mcp/contract.ts";
import { PHONE } from "@/lib/place-names";

/** The tools that went, each with what to use now: the answer to a call that still names one (`McpServerOptions.gone`). */
export const CAPE_GONE: Readonly<Record<string, string>> = {
  get_my_day: "Use get_report: a person on the phones gets their own figures.",
  get_call_quality: `Nothing does this any more: ${PHONE} no longer asks how a call sounded.`,
  get_call_sound: `Nothing does this any more: ${PHONE} no longer asks how a call sounded.`,
  get_next_call_to_label: "Nothing does this any more: an outcome is chosen when the call ends.",
  label_call_outcome: "Nothing does this any more: an outcome is chosen when the call ends.",
  get_sign_in_setup: "Nothing does this any more.",
  list_my_notifications: adminDoes("list_my_notifications"),
  mark_my_notifications_read: adminDoes("mark_my_notifications_read"),
  clear_my_notifications: adminDoes("clear_my_notifications"),
  get_notification_choices: adminDoes("get_my_notification_preferences"),
  set_notification_choices: adminDoes("set_my_notification_preferences"),
  report_problem: adminDoes("report_bug"),
  get_update_status: adminDoes("list_products"),
  install_update: adminDoes("update_product"),
};
