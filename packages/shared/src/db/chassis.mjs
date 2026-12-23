/**
 * The SQL of the tables every product keeps for a suite concern. A migration includes one with a line of its own:
 * \chassis job_outbox@1
 * `runMigrations` replaces that line and records the checksum of the file's own bytes, so a fragment must never
 * change: a new shape is a new version beside the old one. A runner that does not know the directive fails on a
 * syntax error, never skips it.
 * Never edit an existing migration to use a fragment: its checksum is recorded on every box.
 * Every statement is `IF NOT EXISTS`. No imports: this runs under plain `node` in images without shared's
 * node_modules.
 */

const INBOX_1 = `
CREATE TABLE IF NOT EXISTS inbox_notices (
  id text PRIMARY KEY,
  user_id text NOT NULL,
  topic text NOT NULL,
  title text NOT NULL,
  body text,
  href text,
  actor_name text,
  tone text,
  group_key text,
  count integer NOT NULL DEFAULT 1,
  in_inbox boolean NOT NULL DEFAULT true,
  emailed_at timestamptz,
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS inbox_notices_user_idx ON inbox_notices (user_id, created_at DESC, id DESC);
CREATE UNIQUE INDEX IF NOT EXISTS inbox_notices_group_uq ON inbox_notices (user_id, group_key) WHERE read_at IS NULL AND group_key IS NOT NULL;
CREATE TABLE IF NOT EXISTS inbox_choices (
  user_id text NOT NULL,
  topic text NOT NULL,
  inbox boolean NOT NULL,
  email_when text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, topic)
);
`;

const JOB_OUTBOX_1 = `
CREATE TABLE IF NOT EXISTS job_outbox (
  id text PRIMARY KEY,
  kind text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  run_at timestamptz NOT NULL DEFAULT now(),
  status text NOT NULL DEFAULT 'pending',
  attempts integer NOT NULL DEFAULT 0,
  max_attempts integer NOT NULL DEFAULT 5,
  idempotency_key text UNIQUE,
  last_error text,
  locked_at timestamptz,
  locked_by text,
  lease_generation integer NOT NULL DEFAULT 0,
  lease_expires_at timestamptz,
  done_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS job_outbox_poll_idx ON job_outbox (status, run_at);
CREATE INDEX IF NOT EXISTS job_outbox_running_lease_idx ON job_outbox (lease_expires_at);
`;

const SUITE_EVENT_OUTBOX_1 = `
CREATE TABLE IF NOT EXISTS suite_event_outbox (
  id text PRIMARY KEY,
  event jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  posted_at timestamptz,
  attempts integer NOT NULL DEFAULT 0,
  last_error text
);
CREATE INDEX IF NOT EXISTS suite_event_outbox_pending_idx ON suite_event_outbox (created_at) WHERE posted_at IS NULL;
`;

const MCP_AUDIT_RAIL_1 = `
CREATE TABLE IF NOT EXISTS mcp_call_out (
  id text PRIMARY KEY,
  payload jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  posted_at timestamptz,
  attempts integer NOT NULL DEFAULT 0,
  last_error text
);
CREATE INDEX IF NOT EXISTS mcp_call_out_pending_idx ON mcp_call_out (created_at) WHERE posted_at IS NULL;
CREATE INDEX IF NOT EXISTS mcp_call_out_window_idx ON mcp_call_out ((payload ->> 'identityRef'), (payload ->> 'tool'), created_at);
CREATE TABLE IF NOT EXISTS mcp_directive_cursor (
  id text PRIMARY KEY DEFAULT 'singleton',
  cursor text NOT NULL DEFAULT '00000000000000000000',
  updated_at timestamptz
);
CREATE TABLE IF NOT EXISTS mcp_disabled_keys (
  key_ref text PRIMARY KEY,
  reason text,
  applied_at timestamptz
);
CREATE TABLE IF NOT EXISTS mcp_disabled_identities (
  identity_ref text PRIMARY KEY,
  reason text,
  applied_at timestamptz
);
CREATE TABLE IF NOT EXISTS mcp_disabled_tools (
  tool text PRIMARY KEY,
  reason text,
  applied_at timestamptz
);
CREATE TABLE IF NOT EXISTS mcp_tool_call_limits (
  tool text PRIMARY KEY,
  calls_per_day integer,
  applied_at timestamptz
);
`;

const MCP_OAUTH_1 = `
CREATE TABLE IF NOT EXISTS oauth_clients (
  client_id text PRIMARY KEY,
  client_name text NOT NULL,
  client_secret_hash text,
  redirect_uris text[] NOT NULL,
  manual boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS oauth_auth_codes (
  id text PRIMARY KEY,
  code_hash text NOT NULL UNIQUE,
  client_id text NOT NULL REFERENCES oauth_clients(client_id) ON DELETE CASCADE,
  user_id text NOT NULL,
  redirect_uri text NOT NULL,
  code_challenge text NOT NULL,
  scope text,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS oauth_auth_codes_client_idx ON oauth_auth_codes (client_id);
`;

const ACCESS_FOLD_1 = `
CREATE TABLE IF NOT EXISTS access_fold (
  origin text PRIMARY KEY,
  cursor text NOT NULL,
  entries jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
`;

const API_IDEMPOTENCY_1 = `
CREATE TABLE IF NOT EXISTS api_idempotency (
  key text PRIMARY KEY,
  request_sha256 text NOT NULL,
  status integer NOT NULL,
  body jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
`;

/** Every fragment by its versioned name. Never edit one: add `<name>@<n+1>`. */
export const CHASSIS_FRAGMENTS = Object.freeze({
  "inbox@1": INBOX_1,
  "job_outbox@1": JOB_OUTBOX_1,
  "suite_event_outbox@1": SUITE_EVENT_OUTBOX_1,
  "mcp_audit_rail@1": MCP_AUDIT_RAIL_1,
  "mcp_oauth@1": MCP_OAUTH_1,
  "access_fold@1": ACCESS_FOLD_1,
  "api_idempotency@1": API_IDEMPOTENCY_1,
});

const DIRECTIVE = /^\\chassis[ \t]+(\S+)[ \t]*$/gm;

/**
 * A migration's body with each `\chassis <name>@<n>` line replaced by that fragment. A name this file does not
 * hold throws, naming the migration, so a typo stops the run before anything is applied.
 *
 * @param {string} body
 * @param {string} [file] the migration's name, for the error
 * @returns {string}
 */
export function expandChassis(body, file = "migration") {
  return body.replace(DIRECTIVE, (_line, name) => {
    const fragment = Object.hasOwn(CHASSIS_FRAGMENTS, name) ? CHASSIS_FRAGMENTS[name] : undefined;
    if (fragment === undefined) {
      throw new Error(
        `${file}: unknown chassis fragment "${name}" (known: ${Object.keys(CHASSIS_FRAGMENTS).join(", ")})`,
      );
    }
    return fragment.trim();
  });
}
