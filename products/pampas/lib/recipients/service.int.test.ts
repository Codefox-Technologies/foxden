import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetDb } from "@/lib/test/db";
import { db, sql } from "@/lib/db/client";
import { env } from "@/lib/config/env";
import { respondentSessions } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { importDefinition } from "@/lib/forms/service";
import { publishForm } from "@/lib/forms/publish";
import { createDraft } from "@/lib/responses/drafts";
import { hashToken } from "@/lib/responses/tokens";
import * as transport from "@/lib/email/transport";
import { clearSentMailbox, sentMailbox } from "@/lib/email/transport";
import { deriveRecipientToken } from "./tokens";
import {
  addRecipients,
  advanceRecipientStatus,
  deleteRecipient,
  listRecipients,
  parseRecipientLines,
  recipientLinkFor,
  sendInvite,
} from "./service";

const ACTOR = { type: "user", id: "usr_test" } as const;

const def = {
  schemaVersion: 1,
  pages: [{ id: "p1" }],
  fields: [{ id: "note", key: "note", type: "short_text", label: "Note", pageId: "p1", validation: {} }],
  screens: { thankYou: { title: "Thanks" } },
};

async function fixture(): Promise<string> {
  const { formId } = await importDefinition(def as never, { key: "rcpts", name: "Recipients Form", dev: true });
  return formId;
}

async function oneRecipient(formId: string, email = "anna@client.com"): Promise<string> {
  await addRecipients(formId, ACTOR, [{ email }], { authMode: "link", singleUse: false });
  const [row] = await listRecipients(formId);
  return row.id;
}

async function statusOf(id: string): Promise<string> {
  const [row] = await sql`SELECT status FROM recipients WHERE id = ${id}`;
  return row.status;
}

beforeEach(async () => {
  await resetDb();
  clearSentMailbox();
});

describe("parseRecipientLines", () => {
  it("splits email / email,name / quoted CSV name lines and reports invalid ones", () => {
    const parsed = parseRecipientLines('a@x.com\nb@x.com, Bee\nc@x.com,"Sea, C"\nnot-an-email\n\n');
    expect(parsed.rows).toEqual([
      { email: "a@x.com" },
      { email: "b@x.com", name: "Bee" },
      { email: "c@x.com", name: "Sea, C" },
    ]);
    expect(parsed.invalid).toEqual(["not-an-email"]);
  });

  it("caps at 1000 lines, the rest land in invalid", () => {
    const input = Array.from({ length: 1002 }, (_, i) => `p${i}@x.com`).join("\n");
    const parsed = parseRecipientLines(input);
    expect(parsed.rows).toHaveLength(1000);
    expect(parsed.invalid).toEqual(["p1000@x.com", "p1001@x.com"]);
  });
});

describe("addRecipients", () => {
  it("creates rows with hashed derived tokens, coerced prefill, and exactly one audit", async () => {
    const formId = await fixture();
    const result = await addRecipients(
      formId,
      ACTOR,
      [{ email: "anna@client.com", name: "Anna" }, { email: "bob@client.com" }, { email: "broken" }],
      { authMode: "link", singleUse: true, prefill: { company: "x".repeat(600) } },
    );
    expect(result).toEqual({ created: 2, invalid: 1, duplicates: 0 });

    const rows = await listRecipients(formId);
    expect(rows).toHaveLength(2);
    const anna = rows.find((r) => r.email === "anna@client.com")!;
    expect(anna.name).toBe("Anna");
    expect(anna.singleUse).toBe(true);
    expect(anna.status).toBe("created");
    expect(anna.prefill).toEqual({ company: "x".repeat(500) });

    // Plaintext never at rest: only sha256(derived token) lands in token_hash.
    const [stored] = await sql`SELECT token_hash FROM recipients WHERE id = ${anna.id}`;
    expect(stored.token_hash).toBe(hashToken(deriveRecipientToken(anna.id)));

    const audits = await sql`SELECT meta FROM audit_events WHERE action = 'recipient.add'`;
    expect(audits).toHaveLength(1);
    expect(audits[0].meta).toEqual({ formId, count: 2 });
  });

  it("skips an address the form already has, or one repeated in the batch, whatever its case", async () => {
    const formId = await fixture();
    await addRecipients(formId, ACTOR, [{ email: "anna@client.com" }], { authMode: "link", singleUse: false });
    const result = await addRecipients(
      formId,
      ACTOR,
      [{ email: "Anna@Client.com" }, { email: "bob@client.com" }, { email: "BOB@client.com" }],
      { authMode: "link", singleUse: false },
    );
    expect(result).toEqual({ created: 1, invalid: 0, duplicates: 2 });
    expect((await listRecipients(formId)).map((r) => r.email).sort()).toEqual(["anna@client.com", "bob@client.com"]);
  });
});

describe("advanceRecipientStatus", () => {
  it("moves forward only — submitted stays after a later 'sent' call", async () => {
    const formId = await fixture();
    const id = await oneRecipient(formId);
    await advanceRecipientStatus(db, id, "submitted");
    expect(await statusOf(id)).toBe("submitted");
    await advanceRecipientStatus(db, id, "sent");
    expect(await statusOf(id)).toBe("submitted");
  });

  it("never touches status 'expired'", async () => {
    const formId = await fixture();
    const id = await oneRecipient(formId);
    await sql`UPDATE recipients SET status = 'expired' WHERE id = ${id}`;
    await advanceRecipientStatus(db, id, "submitted");
    expect(await statusOf(id)).toBe("expired");
  });
});

describe("sendInvite", () => {
  it("mails an invite whose text carries /r/<derived token> and flips created -> sent", async () => {
    const formId = await fixture();
    const id = await oneRecipient(formId);

    const result = await sendInvite(formId, ACTOR, id);
    expect(result).toEqual({ ok: true });
    expect(sentMailbox).toHaveLength(1);
    expect(sentMailbox[0].to).toBe("anna@client.com");
    expect(sentMailbox[0].emailType).toBe("invite");
    expect(sentMailbox[0].text).toContain(`${env().FORMS_ORIGIN}/r/${deriveRecipientToken(id)}`);
    expect(await statusOf(id)).toBe("sent");

    const audits = await sql`SELECT meta FROM audit_events WHERE action = 'recipient.invite'`;
    expect(audits).toHaveLength(1);
    expect(audits[0].meta).toEqual({ formId, recipientId: id });
  });

  it("resend after a manual flip to opened leaves opened (forward-only)", async () => {
    const formId = await fixture();
    const id = await oneRecipient(formId);
    await sendInvite(formId, ACTOR, id);
    await sql`UPDATE recipients SET status = 'opened' WHERE id = ${id}`;

    const result = await sendInvite(formId, ACTOR, id);
    expect(result).toEqual({ ok: true });
    expect(sentMailbox).toHaveLength(2);
    expect(await statusOf(id)).toBe("opened");
  });

  it("uses the respondentLinkTemplate when its origin is allowed", async () => {
    const formId = await fixture();
    await sql`UPDATE forms SET allowed_origins = ARRAY['https://host.example'],
              settings = settings || '{"respondentLinkTemplate": "https://host.example/intake/{token}"}' WHERE id = ${formId}`;
    const id = await oneRecipient(formId);

    await sendInvite(formId, ACTOR, id);
    expect(sentMailbox[0].text).toContain(`https://host.example/intake/${deriveRecipientToken(id)}`);
    expect(sentMailbox[0].text).not.toContain("/r/");
  });

  it("falls back to /r/ when the template origin is not allowed", async () => {
    const formId = await fixture();
    await sql`UPDATE forms SET allowed_origins = ARRAY['https://host.example'],
              settings = settings || '{"respondentLinkTemplate": "https://other.example/intake/{token}"}' WHERE id = ${formId}`;
    const id = await oneRecipient(formId);

    await sendInvite(formId, ACTOR, id);
    expect(sentMailbox[0].text).toContain(`${env().FORMS_ORIGIN}/r/${deriveRecipientToken(id)}`);
  });

  it("with no mail service set up, answers mail_off: nothing sent, the recipient stays created (not sent), no audit, no count", async () => {
    const formId = await fixture();
    const id = await oneRecipient(formId);
    const spy = vi.spyOn(transport, "mailConfigured").mockReturnValue(false);
    const result = await sendInvite(formId, ACTOR, id).finally(() => spy.mockRestore());
    expect(result).toEqual({ ok: false, code: "mail_off" });
    expect(sentMailbox).toHaveLength(0);
    expect(await statusOf(id)).toBe("created");
    expect(await sql`SELECT 1 FROM audit_events WHERE action = 'recipient.invite'`).toHaveLength(0);
    expect(await sql`SELECT 1 FROM outbound_email_counters`).toHaveLength(0); // never counted against the daily ceiling
  });

  it("reports recipient_not_found for a recipient on another form", async () => {
    const formId = await fixture();
    const id = await oneRecipient(formId);
    const { formId: otherId } = await importDefinition(def as never, { key: "other", name: "Other", dev: true });
    expect(await sendInvite(otherId, ACTOR, id)).toEqual({ ok: false, code: "recipient_not_found" });
    expect(sentMailbox).toHaveLength(0);
  });
});

describe("recipientLinkFor", () => {
  it("requires https, a {token} placeholder, and an allowed origin — else falls back", () => {
    const origins = ["https://host.example"];
    const token = "tok";
    const fallback = `${env().FORMS_ORIGIN}/r/tok`;
    expect(recipientLinkFor({ settings: { respondentLinkTemplate: "https://host.example/i/{token}" }, allowedOrigins: origins }, token))
      .toBe("https://host.example/i/tok");
    expect(recipientLinkFor({ settings: { respondentLinkTemplate: "http://host.example/i/{token}" }, allowedOrigins: origins }, token)).toBe(fallback);
    expect(recipientLinkFor({ settings: { respondentLinkTemplate: "https://host.example/i/" }, allowedOrigins: origins }, token)).toBe(fallback);
    expect(recipientLinkFor({ settings: null, allowedOrigins: origins }, token)).toBe(fallback);
  });
});

describe("deleteRecipient", () => {
  it("revokes sessions, soft-deletes the row (responses keep recipient_id), audits ids only", async () => {
    const formId = await fixture();
    await publishForm(formId, { type: "system" }, { retention: { responseDays: 365, fileDays: 365 } });
    const id = await oneRecipient(formId);

    const draft = await createDraft({ formKey: "rcpts", hidden: {}, utm: {} });
    if ("error" in draft) throw new Error(draft.error);
    await sql`UPDATE responses SET recipient_id = ${id} WHERE id = ${draft.responseId}`;
    await db.insert(respondentSessions).values({
      id: newId("rss"),
      tokenHash: hashToken("session-token"),
      recipientId: id,
      formId,
      verifiedEmail: "anna@client.com",
      expiresAt: new Date(Date.now() + 3_600_000),
    });

    await deleteRecipient(formId, ACTOR, id);

    const [rcp] = await sql`SELECT deleted_at FROM recipients WHERE id = ${id}`;
    expect(rcp.deleted_at).not.toBeNull();
    expect(await listRecipients(formId)).toHaveLength(0);
    expect((await sql`SELECT revoked_at FROM respondent_sessions WHERE recipient_id = ${id}`)[0].revoked_at).not.toBeNull();
    const [resp] = await sql`SELECT recipient_id FROM responses WHERE id = ${draft.responseId}`;
    expect(resp.recipient_id).toBe(id);

    // deleting again is a no-op (one audit), and the address can be invited afresh
    await deleteRecipient(formId, ACTOR, id);
    expect(await sql`SELECT 1 FROM audit_events WHERE action = 'recipient.delete'`).toHaveLength(1);
    await expect(addRecipients(formId, ACTOR, [{ email: "anna@client.com" }], { authMode: "link", singleUse: false })).resolves.toMatchObject({ created: 1, duplicates: 0 });

    const audits = await sql`SELECT meta FROM audit_events WHERE action = 'recipient.delete'`;
    expect(audits).toHaveLength(1);
    expect(audits[0].meta).toEqual({ formId, recipientId: id });
  });
});
