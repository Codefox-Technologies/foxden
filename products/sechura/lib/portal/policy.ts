
/** The portal's database surface: what wl_portal may read, for the policy and leak suites. */
export const PORTAL_TABLES = [
  "portal_generation", "portal_board", "portal_field", "portal_record", "portal_value",
  "portal_link", "portal_reference_grant", "portal_event_field", "portal_comment",
  "portal_approval",
] as const;
export type PortalTable = (typeof PORTAL_TABLES)[number];

/** Column-level grants (0039): everything else on these tables is internal and unreadable. */
export const PORTAL_COLUMNS: Partial<Record<PortalTable | string, readonly string[]>> = {
  portal_record: ["record_id", "generation", "board_id", "workspace_id", "client_account_id", "reference", "object_type_id",
    "display_id", "title", "values", "followers"],
  portal_value: ["record_id", "generation", "field_id", "board_id", "client_account_id", "value", "v_text", "v_number", "v_time", "v_bool", "v_refs"],
  portal_event_field: ["record_id", "generation", "event_field_id", "event_id", "board_id", "client_account_id", "field_id", "attr", "at", "before", "after",
    // Who of the account was told of a status change, and who hasn't read it.
    "told", "unread"],
};
