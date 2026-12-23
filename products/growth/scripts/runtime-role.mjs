/**
 * It owns nothing, so a stolen DATABASE_URL reaches rows, never the schema. Not a migration, because the
 * password belongs to the box; a restore makes it again. Idempotent: each run sets the password again
 * and re-asserts every attribute and grant, so a table a migration added reaches the role. Plain JS
 * under bare node (the image runs it beside db-migrate.mjs).
 */

export const GROWTH_RUNTIME_ROLE = Object.freeze({
  product: "growth",
  // The app's pool (10, lib/db/client.ts) and the worker's (10), plus a `docker compose exec app` script
  // or two: a runtime role is never unlimited.
  connectionLimit: 30,
  revokes: [
    // The migration ledger is the owner's: the runtime only reads it.
    { tables: ["schema_migrations"], privileges: ["INSERT", "UPDATE", "DELETE"] },
    // The consent record is append-only for the app: an erase removes a contact's events through the foreign
    // key's cascade, which runs as the table's owner, never as this login.
    { tables: ["consent_events"], privileges: ["UPDATE", "DELETE"] },
    // The ads permission's record is append-only too, for the same reason.
    { tables: ["ad_permission_events"], privileges: ["UPDATE", "DELETE"] },
    // Append-only: a save is a new version, and Undo saves an older one's values again.
    { tables: ["brand_voice_versions"], privileges: ["UPDATE", "DELETE"] },
    // Archived or answered, never deleted: a post's sign-ups go only with the sign-up (the foreign key's
    // cascade, run as the owner).
    { tables: ["blog", "blog_categories", "blog_posts", "blog_post_versions", "blog_changes", "post_signups"], privileges: ["DELETE"] },
    // Archived, never deleted, with every file a guide had. A request goes only with its contact, through
    // the foreign key's cascade, which runs as the table's owner.
    { tables: ["guides", "guide_files", "guide_changes", "guide_requests"], privileges: ["DELETE"] },
    // Archived, never deleted, with every change a tool asked for; a site's daily counts may be swept.
    { tables: ["sites", "site_changes"], privileges: ["DELETE"] },
    // An erased person's kept noes stay: nothing the app does may take them away. An erase of a later
    // contact for the address adds to its row (UPDATE), never removes it.
    { tables: ["erased_noes"], privileges: ["DELETE"] },
    // The agreements are append-only, as the consent record is (they go with their person through the
    // foreign key's cascade, run as the owner). Every version of an outreach rule is kept: turning a
    // region's rule off sets the one column below.
    { tables: ["channel_permissions", "outreach_rule_versions"], privileges: ["UPDATE", "DELETE"] },
    // A plan is archived, never deleted; the things in it are rows taken out when a thing leaves it.
    { tables: ["plans"], privileges: ["DELETE"] },
  ],
  columnGrants: [{ table: "outreach_rule_versions", columns: ["ended_at"], privileges: ["UPDATE"] }],
});
