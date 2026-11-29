import type postgres from "postgres";

/**
 * Stage 11 P2: what makes this connection's login unfit to run the engine in production — empty when it is fit. The
 * lease triggers (0004) and the append-only ledgers (0035) guard only against a login that cannot switch them off or
 * empty the table around them, which an owner (or a member of one, or a superuser) can. `scripts/runtime-role.mjs` makes
 * the login that passes. TRUNCATE on the Reports projections (`report_*`) is allowed: the projector redraws them so.
 * Full review (database I1): nor may it change or remove a row of the call log or the access log (0070).
 */
export type RuntimeRoleProblem = "superuser" | "owns_tables" | "truncate" | "trigger" | "create_in_schema" | "log_writable";

export async function runtimeRoleProblems(sql: postgres.Sql): Promise<RuntimeRoleProblem[]> {
  const [row] = await sql<{ superuser: boolean; owns: boolean; truncate: boolean; trigger: boolean; create: boolean; log: boolean }[]>`
    SELECT (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) AS superuser,
      EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND pg_has_role(current_user, tableowner, 'MEMBER')) AS owns,
      EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename NOT LIKE ${"report\\_%"}
        AND has_table_privilege(current_user, format('%I.%I', schemaname, tablename), 'TRUNCATE')) AS truncate,
      EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public'
        AND has_table_privilege(current_user, format('%I.%I', schemaname, tablename), 'TRIGGER')) AS trigger,
      has_schema_privilege(current_user, 'public', 'CREATE') AS create,
      (SELECT bool_or(has_table_privilege(current_user, t, p)) FROM unnest(ARRAY['public.call_events', 'public.access_log']) t,
        unnest(ARRAY['UPDATE', 'DELETE']) p) AS log`;
  const problems: RuntimeRoleProblem[] = [];
  if (row.superuser) problems.push("superuser");
  if (row.owns) problems.push("owns_tables");
  if (row.truncate) problems.push("truncate");
  if (row.trigger) problems.push("trigger");
  if (row.create) problems.push("create_in_schema");
  if (row.log) problems.push("log_writable");
  return problems;
}
