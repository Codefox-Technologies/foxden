import postgres from "postgres";

/**
 * The superuser connection, for what no app role may do: resets and scratch databases. Never the app's
 * pool.
 */
const g = globalThis as unknown as { __sechuraTestAdmin?: ReturnType<typeof postgres> };
export function adminSql(): ReturnType<typeof postgres> {
  const url = process.env.TEST_ADMIN_DATABASE_URL;
  if (!url) throw new Error("TEST_ADMIN_DATABASE_URL is set by lib/test/int-setup.ts");
  return (g.__sechuraTestAdmin ??= postgres(url, { max: 2, idle_timeout: 30, onnotice: () => {} }));
}

export async function resetDb(): Promise<void> {
  await adminSql().unsafe(`
    DO $$ DECLARE t text; BEGIN
      FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename LIKE 'rec\\_%' LOOP
        EXECUTE format('DROP TABLE %I CASCADE', t);
      END LOOP;
    END $$`);
  // Replica mode: the cascade reaches secret_access, whose append-only trigger refuses TRUNCATE.
  await adminSql().begin(async (t) => {
    await t`SET LOCAL session_replication_role = replica`;
    await t`TRUNCATE object_cleanup, workspace, principal, team, team_member, object_type, object_type_counter, field, stage, board,
      board_member, record_index, record_multi, record_link, record_event, record_event_field, session, magic_link, oidc_identity,
      field_conversion_change, job_outbox, mailgun_token, member_invitation,
      suite_event_outbox, api_idempotency, oauth_client, mcp_call_out, mcp_directive_cursor, mcp_disabled_keys, mcp_disabled_identities, mcp_disabled_tools, mcp_tool_call_limits
      RESTART IDENTITY CASCADE`;
  });
}
