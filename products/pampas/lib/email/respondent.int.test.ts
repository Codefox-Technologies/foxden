import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Before any module pulls in env() (lib/db/client caches it at import time):
// point the transport's file seam at a per-run dir under the int-setup mkdtemp.
vi.hoisted(() => {
  process.env.EMAIL_FILE_DIR = `${process.env.STORAGE_DIR}/mailfile`;
});

import { resetDb } from "@/lib/test/db";
import { sql } from "@/lib/db/client";
import { clearSentMailbox, sentMailbox } from "@/lib/email/transport";
import { renderInviteEmail, renderOtpEmail, sendRespondentEmail } from "@/lib/email/respondent";

const NOW = new Date("2026-08-23T12:00:00Z");

function inviteMsg(to: string) {
  const t = renderInviteEmail({ formName: "Contact", orgName: "Codefox", link: "https://forms.example/f/contact" });
  return { to, emailType: "invite" as const, ...t };
}

function mailboxLines(): string[] {
  const file = join(process.env.EMAIL_FILE_DIR!, "mailbox.jsonl");
  return existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean) : [];
}

describe("sendRespondentEmail daily ceiling", () => {
  beforeEach(async () => {
    await resetDb();
    clearSentMailbox();
  });

  it("refuses past the ceiling, audits system.email_ceiling exactly once per day, keeps counting attempts", async () => {
    await sql`INSERT INTO instance_settings (id, email_daily_ceiling) VALUES ('default', 2)
              ON CONFLICT (id) DO UPDATE SET email_daily_ceiling = 2`;
    try {
      expect(await sendRespondentEmail(inviteMsg("a@example.com"), NOW)).toEqual({ ok: true });
      expect(await sendRespondentEmail(inviteMsg("b@example.com"), NOW)).toEqual({ ok: true });
      expect(await sendRespondentEmail(inviteMsg("c@example.com"), NOW)).toEqual({ ok: false, code: "email_limited" });
      expect(sentMailbox).toHaveLength(2);
      expect((await sql`SELECT count(*)::int AS n FROM audit_events WHERE action = 'system.email_ceiling'`)[0].n).toBe(1);

      // A fourth attempt is still refused, still counted, and does NOT re-audit.
      expect(await sendRespondentEmail(inviteMsg("d@example.com"), NOW)).toEqual({ ok: false, code: "email_limited" });
      expect(sentMailbox).toHaveLength(2);
      expect((await sql`SELECT count(*)::int AS n FROM audit_events WHERE action = 'system.email_ceiling'`)[0].n).toBe(1);

      const rows = await sql`SELECT day::text AS day, count, ceiling_notified FROM outbound_email_counters`;
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ day: "2026-08-23", count: 4, ceiling_notified: true });
    } finally {
      await sql`UPDATE instance_settings SET email_daily_ceiling = 2000 WHERE id = 'default'`;
    }
  });

  it("EMAIL_FILE_DIR gains one JSON line per accepted send, emailType present, html omitted", async () => {
    const before = mailboxLines().length;
    expect(await sendRespondentEmail(inviteMsg("a@example.com"), NOW)).toEqual({ ok: true });
    const otp = renderOtpEmail({ formName: "Contact", orgName: "Codefox", code: "123456" });
    expect(await sendRespondentEmail({ to: "b@example.com", emailType: "otp", ...otp }, NOW)).toEqual({ ok: true });

    const lines = mailboxLines();
    expect(lines.length).toBe(before + 2);
    const parsed = lines.slice(-2).map((l) => JSON.parse(l));
    expect(parsed[0]).toMatchObject({ to: "a@example.com", emailType: "invite" });
    expect(parsed[1]).toMatchObject({ to: "b@example.com", emailType: "otp", subject: "[Contact] Your verification code" });
    for (const p of parsed) {
      expect(typeof p.at).toBe("string");
      expect(typeof p.text).toBe("string");
      expect(p).not.toHaveProperty("html");
    }
  });
});
