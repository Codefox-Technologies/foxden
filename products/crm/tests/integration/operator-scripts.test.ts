import { spawnSync } from "node:child_process";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newId } from "@/common/ids";

/**
 * The operator scripts, run the way an operator runs them. break-glass is the
 * documented way back in when sign-in breaks, and it sent every operator to
 * set the cookie on Codefox's production address.
 */
describe("operator scripts", () => {
  const email = `break-glass-${newId("t").toLowerCase()}@example.com`;
  const agentId = newId("usr");
  const agent = `agent-${newId("t").toLowerCase()}@agents.example.com`;
  let sql: typeof import("@/db/client").sql;

  beforeAll(async () => {
    const client = await import("@/db/client");
    sql = client.sql;
    const { users } = await import("@/db/schema");
    await client.db.insert(users).values([
      { id: newId("usr"), email, name: "Break Glass", role: "admin" },
      // Codefox Admin clamps an agent to member; an admin one is the worst case.
      { id: agentId, email: agent, name: "Agent", role: "admin", kind: "agent" },
    ]);
  });

  afterAll(async () => {
    await sql.end({ timeout: 5 });
  });

  function breakGlass(origin: string | undefined, address = email) {
    const env = { ...process.env };
    if (origin === undefined) delete env.APP_ORIGIN;
    else env.APP_ORIGIN = origin;
    return spawnSync(process.execPath, ["scripts/break-glass-session.mjs", address], { encoding: "utf8", env });
  }

  it("break-glass gives an agent no browser session", { timeout: 30_000 }, async () => {
    const run = breakGlass("https://crm.acme.example", agent);
    expect(run.status).toBe(1);
    expect(run.stderr).toContain(`${agent} is an agent account: agents never sign in to the browser, they use their MCP key.`);
    expect(await sql`SELECT id FROM auth_sessions WHERE user_id = ${agentId}`).toHaveLength(0);
  });

  it("break-glass names this instance's own address", { timeout: 30_000 }, () => {
    const run = breakGlass("https://crm.acme.example");
    expect(run.status, run.stderr).toBe(0);
    expect(run.stdout).toContain("Set this cookie on https://crm.acme.example —");
    expect(run.stdout).not.toContain("codefox");
  });

  it("break-glass says what to look up when APP_ORIGIN is not in its environment", { timeout: 30_000 }, () => {
    const run = breakGlass(undefined);
    expect(run.status, run.stderr).toBe(0);
    expect(run.stdout).toContain("Set this cookie on this instance's own address (its APP_ORIGIN) —");
  });

  it("import-jsonl asks for its file instead of reading a path on Codefox's web server", { timeout: 60_000 }, () => {
    const run = spawnSync(process.execPath, ["--import", "tsx", "scripts/import-jsonl.ts"], {
      encoding: "utf8",
      env: process.env,
    });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("Usage: DATABASE_URL=... npm run import:jsonl -- /path/to/contact-submissions.jsonl");
    expect(run.stderr).not.toContain("codefox-web");
  });
});
