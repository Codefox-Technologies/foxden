import { afterAll, describe, expect, it, vi } from "vitest";
import type { Meeting } from "./types";
import { createTestDatabase } from "../tests/pg";

vi.mock("server-only", () => ({}));

// Calendar tokens are AES-256-GCM at rest; lib/crypto-core derives the key from
// CALENDAR_TOKEN_KEY || AUTH_SECRET and throws when neither is set.
const previousAuthSecret = process.env.AUTH_SECRET;
process.env.AUTH_SECRET ??= "recall-db-pg-test-secret";

const testDb = await createTestDatabase();
const {
  appendTranscriptSegment,
  applySchema,
  claimUpcomingDispatch,
  getCalendarConnection,
  getDb,
  getMeetingByBotId,
  markCalendarNeedsReconnect,
  setCalendarAutoShareRule,
  updateCalendarAccessToken,
  upsertCalendarConnection,
  upsertMeeting,
} = await import("./db");

await applySchema();
const sql = getDb()!;

function meeting(id: string, botId: string): Meeting {
  return {
    id,
    orgId: "org_1",
    createdBy: "u_1",
    title: "Speaker identity",
    platform: "google_meet",
    meetingUrl: "https://meet.google.com/abc-defg-hij",
    botId,
    startedAt: "2026-07-24T10:00:00.000Z",
    durationSec: 0,
    status: "in_call",
    participants: [],
    rawNotes: "",
    enhancedNotes: null,
    summary: null,
    transcript: [],
  };
}

afterAll(async () => {
  await testDb.drop();
  if (previousAuthSecret === undefined) delete process.env.AUTH_SECRET;
  else process.env.AUTH_SECRET = previousAuthSecret;
});

describe("applySchema", () => {
  it("recreates and writes the search column with pg_restore's empty search path", async () => {
    await sql.begin(async (tx) => {
      await tx`set local search_path = ''`;
      await tx`create temporary table restore_search_probe (
        data jsonb not null,
        search_tsv tsvector generated always as (
          public.arctic_search_tokens(public.arctic_meeting_search_text(data))
        ) stored
      )`;
      await tx`insert into pg_temp.restore_search_probe (data) values (
        '{"title":"Recovery check","summary":{"topics":["Planning"]},"participants":["Zoltan"],"invitedAttendees":[{"email":"ty@example.test"}]}'::jsonb
      )`;
      const [row] = await tx<{ matches: boolean }[]>`select search_tsv @@ public.arctic_search_query('recovery planning zoltan ty') as matches
        from pg_temp.restore_search_probe`;
      expect(row.matches).toBe(true);
      await tx`drop table pg_temp.restore_search_probe`;
    });
  });

  it("is idempotent: every boot re-applies it over a live database", async () => {
    await applySchema();
    await applySchema();
    const [row] = await sql<{ n: number }[]>`select count(*) as n from meetings`;
    expect(typeof row.n).toBe("number");
  });

  it("keeps auto_share_rule default-less and provider defaulting to 'google'", async () => {
    // auto_share_rule: NULL is "never asked", so a default would answer on the
    // user's behalf. provider: every row predating the column is Google.
    const cols = await sql<{ column_name: string; column_default: string | null; is_nullable: string }[]>`
      select column_name, column_default, is_nullable from information_schema.columns
       where table_name = 'calendar_connections' and column_name in ('auto_share_rule', 'provider')
       order by column_name`;
    expect(cols).toEqual([
      { column_name: "auto_share_rule", column_default: null, is_nullable: "YES" },
      { column_name: "provider", column_default: "'google'::text", is_nullable: "NO" },
    ]);
  });
});

describe("transcript speaker identity", () => {
  it("round-trips speakerId and keeps legacy segments backward-compatible", async () => {
    await upsertMeeting(meeting("m_speaker_id", "bot_speaker_id"));
    await appendTranscriptSegment("bot_speaker_id", {
      id: "with-id",
      t: 1,
      speakerId: "meet:csrc:42",
      speaker: "Alice",
      text: "With identity.",
    });
    await appendTranscriptSegment("bot_speaker_id", {
      id: "legacy",
      t: 2,
      speaker: "Bob",
      text: "Without identity.",
    });

    const transcript = (await getMeetingByBotId("bot_speaker_id"))?.transcript;
    expect(transcript).toEqual([
      {
        id: "with-id",
        t: 1,
        speakerId: "meet:csrc:42",
        speaker: "Alice",
        text: "With identity.",
      },
      {
        id: "legacy",
        t: 2,
        speaker: "Bob",
        text: "Without identity.",
      },
    ]);
  });
});

// ---- auto_share_rule ---------------------------------------------------------
// The whole point of this column is the three-state distinction: 'internal' /
// 'all' / 'none' are answers, NULL is "we never asked". Every test below is
// really one assertion in different clothes — no code path other than the user
// answering may ever move a connection off NULL.

/** calendar_connections has foreign keys to users and organizations. */
async function seedTenant(userId: string): Promise<void> {
  await sql`insert into organizations (id, domain, name) values ('org_1', 'codefox.ai', 'Codefox')
            on conflict (id) do nothing`;
  await sql`insert into users (id, email, org_id) values (${userId}, ${`${userId}@codefox.ai`}, 'org_1')
            on conflict (id) do nothing`;
}

/** Write a raw value straight into the column, bypassing the app's validator. */
async function forceRawRule(userId: string, value: string | null): Promise<void> {
  await sql`update calendar_connections set auto_share_rule = ${value} where user_id = ${userId}`;
}

function connection(userId: string) {
  return {
    userId,
    orgId: "org_1",
    // `as const` so the inferred return type stays assignable to
    // CalendarConnection's closed `provider` union rather than widening to string.
    provider: "google" as const,
    googleEmail: `${userId}@codefox.ai`,
    refreshToken: "rt_1",
    accessToken: null,
    tokenExpiry: null,
    autoJoin: true,
  };
}

describe("auto_share_rule", () => {
  it("leaves a genuinely fresh connection at null — connecting a calendar answers nothing", async () => {
    await seedTenant("u_share_fresh");
    await upsertCalendarConnection(connection("u_share_fresh"));
    expect((await getCalendarConnection("u_share_fresh"))?.autoShareRule).toBeNull();
  });

  it("ignores an autoShareRule passed to upsert — the column is absent from the insert list", async () => {
    await seedTenant("u_share_ignored");
    await upsertCalendarConnection({ ...connection("u_share_ignored"), autoShareRule: "all" });
    expect((await getCalendarConnection("u_share_ignored"))?.autoShareRule).toBeNull();
  });

  it("persists all three rules and reads them back", async () => {
    await seedTenant("u_share_roundtrip");
    await upsertCalendarConnection(connection("u_share_roundtrip"));
    for (const rule of ["internal", "all", "none"] as const) {
      await setCalendarAutoShareRule("u_share_roundtrip", rule);
      expect((await getCalendarConnection("u_share_roundtrip"))?.autoShareRule).toBe(rule);
    }
  });

  it("preserves an answered rule across a reconnect", async () => {
    await seedTenant("u_share_keep");
    await upsertCalendarConnection(connection("u_share_keep"));
    await setCalendarAutoShareRule("u_share_keep", "internal");
    await upsertCalendarConnection({ ...connection("u_share_keep"), refreshToken: "rt_2" });

    const c = await getCalendarConnection("u_share_keep");
    expect(c?.autoShareRule).toBe("internal");
    expect(c?.refreshToken).toBe("rt_2"); // token material DOES refresh
  });

  it("preserves an explicit 'none' across a reconnect, distinct from never-answered", async () => {
    await seedTenant("u_share_none");
    await upsertCalendarConnection(connection("u_share_none"));
    await setCalendarAutoShareRule("u_share_none", "none");
    await upsertCalendarConnection({ ...connection("u_share_none"), refreshToken: "rt_2" });

    // 'none', not null: they answered, so the first-run card must not return.
    expect((await getCalendarConnection("u_share_none"))?.autoShareRule).toBe("none");
  });

  it("maps NULL / empty / unrecognised column values to null without throwing", async () => {
    await seedTenant("u_share_corrupt");
    await upsertCalendarConnection(connection("u_share_corrupt"));
    for (const raw of [null, "", "bogus", "INTERNAL", "org"]) {
      await forceRawRule("u_share_corrupt", raw);
      expect((await getCalendarConnection("u_share_corrupt"))?.autoShareRule).toBeNull();
    }
  });

});

describe("calendar provider", () => {
  it("switching provider replaces identity and tokens, keeps the rules, and nulls last_synced_at", async () => {
    await seedTenant("u_switch");
    await upsertCalendarConnection({
      ...connection("u_switch"),
      autoJoinRule: "organizer_only",
      lastSyncedAt: "2026-09-01T10:00:00.000Z",
      grantedScopes: ["https://www.googleapis.com/auth/calendar.readonly"],
    });
    await setCalendarAutoShareRule("u_switch", "internal");

    await upsertCalendarConnection({
      ...connection("u_switch"),
      provider: "microsoft",
      googleEmail: "switched@codefox.ai", // the column keeps its Google-era name
      refreshToken: "rt_ms",
      autoJoinRule: "all", // a reconnect must NOT be able to reset the rule
      grantedScopes: ["Calendars.Read"],
    });

    const c = await getCalendarConnection("u_switch");
    expect(c?.provider).toBe("microsoft");
    expect(c?.googleEmail).toBe("switched@codefox.ai");
    expect(c?.refreshToken).toBe("rt_ms");
    expect(c?.grantedScopes).toEqual(["Calendars.Read"]);
    // Provider-independent user policy: resetting either would silently
    // re-enable auto-join, or re-share, for someone who had turned it off.
    expect(c?.autoJoinRule).toBe("organizer_only");
    expect(c?.autoShareRule).toBe("internal");
    // A claim about the OLD feed, rendered as "Last synced …" — stale by
    // construction the moment the feed changes.
    expect(c?.lastSyncedAt).toBeNull();
  });

  it("a same-provider reconnect preserves last_synced_at", async () => {
    await seedTenant("u_same_provider");
    await upsertCalendarConnection({
      ...connection("u_same_provider"),
      lastSyncedAt: "2026-09-01T10:00:00.000Z",
    });
    await upsertCalendarConnection({ ...connection("u_same_provider"), refreshToken: "rt_2" });

    const c = await getCalendarConnection("u_same_provider");
    expect(c?.provider).toBe("google");
    expect(c?.refreshToken).toBe("rt_2"); // token material DOES refresh
    expect(c?.lastSyncedAt).toBe("2026-09-01T10:00:00.000Z");
  });

  it("defaults an unspecified provider to 'google' on a fresh connection", async () => {
    await seedTenant("u_provider_default");
    const { provider: _omitted, ...withoutProvider } = connection("u_provider_default");
    await upsertCalendarConnection(withoutProvider);
    expect((await getCalendarConnection("u_provider_default"))?.provider).toBe("google");
  });
});

describe("updateCalendarAccessToken — refresh rotation", () => {
  // The database half of the same contract. This one also proves the rotated
  // token is ENCRYPTED on the way in: the statement is hand-written, so a
  // parameter-order slip between access_token / token_expiry / refresh_token
  // would store a token in the wrong column and be invisible to a round-trip
  // assertion that only reads back through the decrypting accessor.

  it("persists and encrypts a rotated refresh token", async () => {
    await seedTenant("u_rot_sql");
    await upsertCalendarConnection({ ...connection("u_rot_sql"), provider: "microsoft" });
    await updateCalendarAccessToken("u_rot_sql", "at_new", "2030-01-01T00:00:00.000Z", "rt_new");

    const c = await getCalendarConnection("u_rot_sql");
    expect(c?.refreshToken).toBe("rt_new");
    expect(c?.accessToken).toBe("at_new");

    const [stored] = await sql<{ refresh_token: string; access_token: string }[]>`
      select refresh_token, access_token from calendar_connections where user_id = 'u_rot_sql'`;
    expect(stored.refresh_token).not.toBe("rt_new");
    expect(stored.access_token).not.toBe("at_new");
  });

  it("leaves the stored refresh token alone when none is handed back", async () => {
    await seedTenant("u_norot_sql");
    await upsertCalendarConnection(connection("u_norot_sql"));
    const before = (await getCalendarConnection("u_norot_sql"))?.refreshToken;
    await updateCalendarAccessToken("u_norot_sql", "at_new", "2030-01-01T00:00:00.000Z");
    const after = await getCalendarConnection("u_norot_sql");
    expect(after?.refreshToken).toBe(before);
    expect(after?.accessToken).toBe("at_new");
  });
});

describe("needs_reconnect_at", () => {
  it("grows on a database created before the column", async () => {
    await sql`alter table calendar_connections drop column needs_reconnect_at`;
    await applySchema();
    const cols = await sql<{ is_nullable: string }[]>`
      select is_nullable from information_schema.columns
       where table_name = 'calendar_connections' and column_name = 'needs_reconnect_at'`;
    expect(cols).toEqual([{ is_nullable: "YES" }]);
  });

  it("is set once, and cleared by a successful refresh or a reconnect", async () => {
    await seedTenant("u_dead_sql");
    await upsertCalendarConnection(connection("u_dead_sql"));
    expect((await getCalendarConnection("u_dead_sql"))?.needsReconnectAt).toBeNull();

    await markCalendarNeedsReconnect("u_dead_sql");
    const first = (await getCalendarConnection("u_dead_sql"))?.needsReconnectAt;
    expect(first).toEqual(expect.any(String));
    await markCalendarNeedsReconnect("u_dead_sql");
    expect((await getCalendarConnection("u_dead_sql"))?.needsReconnectAt).toBe(first);

    await updateCalendarAccessToken("u_dead_sql", "at_back", "2030-01-01T00:00:00.000Z");
    expect((await getCalendarConnection("u_dead_sql"))?.needsReconnectAt).toBeNull();

    await markCalendarNeedsReconnect("u_dead_sql");
    await upsertCalendarConnection(connection("u_dead_sql"));
    expect((await getCalendarConnection("u_dead_sql"))?.needsReconnectAt).toBeNull();
  });
});

describe("claimUpcomingDispatch", () => {
  const call = "https://meet.google.com/avi-knxt-jzm";
  const row = (id: string, status: Meeting["status"], botId: string | null, startedAt: string): Meeting => ({
    ...meeting(id, botId as string),
    botId,
    meetingUrl: call,
    status,
    startedAt,
    title: "Weekly review",
  });

  it("refuses a colleague's copy of a call that already has a notetaker in it", async () => {
    await upsertMeeting(row("m_dup_live", "in_call", "bot_live", "2026-11-24T11:00:00.000Z"));
    await upsertMeeting(row("m_dup_copy", "upcoming", null, "2026-11-24T11:15:00.000Z"));
    expect(await claimUpcomingDispatch("m_dup_copy")).toBe(false);
  });

  it("claims it once the earlier notetaker has left", async () => {
    await upsertMeeting(row("m_dup_live", "done", "bot_live", "2026-11-24T11:00:00.000Z"));
    expect(await claimUpcomingDispatch("m_dup_copy")).toBe(true);
  });

  it("is not held up by a live call on another link", async () => {
    await upsertMeeting({ ...row("m_other_live", "in_call", "bot_o", "2026-11-24T12:00:00.000Z"), meetingUrl: "https://meet.google.com/zzz-zzzz-zzz" });
    await upsertMeeting(row("m_free", "upcoming", null, "2026-11-24T12:00:00.000Z"));
    expect(await claimUpcomingDispatch("m_free")).toBe(true);
  });
});
