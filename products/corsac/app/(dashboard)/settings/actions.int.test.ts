import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * Settings server actions by direct invocation — the same harness as the
 * documents actions suite. The point of this file is the admin gate: an
 * action is an endpoint, so it is tested as one, not through the page.
 */
const { RedirectSignal, auth } = vi.hoisted(() => {
  class RedirectSignal extends Error {
    url: string;
    constructor(url: string) {
      super(`redirect:${url}`);
      this.url = url;
    }
  }
  return { RedirectSignal, auth: { token: "" } };
});

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      name === "corsac_session" && auth.token ? { name, value: auth.token } : undefined,
    set: () => {},
  }),
  headers: async () => new Headers(),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new RedirectSignal(url);
  },
}));

import { createSession } from "@/lib/auth";
import { sha256Hex } from "@codefox/shared/auth/tokens.ts";
import { env } from "@/lib/config/env";
import * as envModule from "@/lib/config/env";
import { MAIL_OFF_COPY } from "@codefox/shared/email/outcome.ts";
import { db } from "@/lib/db/client";
import {
  adminEvents,
  apiKeys,
  jobOutbox,
  sealCertificates,
  sessions,
  userInvites,
  users,
  webhooks,
} from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { ensureSealCertificate, listSealCertificates } from "@/lib/seal/certs";
import { getInstanceSettings, updateInstanceSettings } from "@/lib/settings";
import { listWebhooks } from "@/lib/webhooks/service";
import {
  createApiKeyAction,
  createWebhookAction,
  deleteWebhookAction,
  importSealCertificateAction,
  inviteUserAction,
  retryJobAction,
  revokeApiKeyAction,
  rotateWebhookSecretAction,
  setWebhookEnabledAction,
  updateInstanceSettingsAction,
} from "./actions";

const fixture = (name: string): Buffer =>
  readFileSync(fileURLToPath(new URL(`../../../lib/seal/fixtures/${name}`, import.meta.url)));

function settingsForm(over: Partial<Record<string, string>> = {}): FormData {
  const fd = new FormData();
  fd.set("tsaUrls", "http://timestamp.digicert.com");
  fd.set("reminderCadenceDays", "3");
  fd.set("reminderCap", "5");
  fd.set("retentionYears", "7");
  for (const [k, v] of Object.entries(over)) fd.set(k, v!);
  return fd;
}

function inviteForm(email: string): FormData {
  const fd = new FormData();
  fd.set("email", email);
  return fd;
}

function apiKeyForm(label: string): FormData {
  const fd = new FormData();
  fd.set("label", label);
  return fd;
}

/** 203.0.113.0/24 is TEST-NET-3: publicly routable to the SSRF guard, and an
    IP literal, so registration never touches DNS in the test environment. */
function webhookForm(over: { url?: string; events?: string[] } = {}): FormData {
  const fd = new FormData();
  fd.set("url", over.url ?? "https://203.0.113.9/hook");
  for (const e of over.events ?? ["document.completed", "document.sealed"]) fd.append("events", e);
  return fd;
}

async function inviteJobs(email: string) {
  return db
    .select()
    .from(jobOutbox)
    .where(
      and(
        eq(jobOutbox.kind, "email.send"),
        sql`${jobOutbox.payload}->>'emailType' = 'user_invite'`,
        sql`${jobOutbox.payload}->>'to' = ${email}`,
      ),
    );
}

function p12Form(name: string, passphrase: string): FormData {
  const fd = new FormData();
  fd.set("p12", new File([new Uint8Array(fixture(name))], name));
  fd.set("passphrase", passphrase);
  return fd;
}

/** Runs an action expected to redirect; returns the target URL. */
async function expectRedirect(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
  } catch (e) {
    if (e instanceof RedirectSignal) return e.url;
    throw e;
  }
  throw new Error("expected a redirect");
}

let adminId: string;
let memberId: string;
let adminToken: string;
let memberToken: string;

// The auth suite bootstraps against an EMPTY users table (first boot) —
// leave it the way we found it.
beforeAll(async () => {
  adminId = newId("usr");
  memberId = newId("usr");
  await db.insert(users).values([
    { id: adminId, email: `admin-${adminId}@x.com`, name: "Ada Admin", passwordHash: "x", role: "admin" },
    { id: memberId, email: `member-${memberId}@x.com`, name: "Mo Member", passwordHash: "x", role: "member" },
  ]);
  adminToken = (await createSession(db, adminId, {})).token;
  memberToken = (await createSession(db, memberId, {})).token;
  auth.token = adminToken;
});

afterAll(async () => {
  await db.delete(webhooks); // instance-global; the webhook suite clears them too
  await db.delete(jobOutbox).where(sql`${jobOutbox.payload}->>'emailType' = 'user_invite'`);
  await db.delete(apiKeys).where(eq(apiKeys.createdBy, adminId));
  await db.delete(userInvites).where(eq(userInvites.invitedBy, adminId));
  await updateInstanceSettings(db, {
    tsaUrls: ["http://timestamp.digicert.com", "https://timestamp.sectigo.com"],
    reminderCadenceDays: 3,
    reminderCap: 5,
    retentionYears: 7,
    libraryRoomDelivery: "recipients",
  });
  await db.delete(adminEvents).where(eq(adminEvents.actorUserId, adminId));
  await db.delete(sealCertificates); // leave a true first boot behind
  await db.delete(sessions).where(eq(sessions.userId, adminId));
  await db.delete(sessions).where(eq(sessions.userId, memberId));
  await db.delete(users).where(eq(users.id, adminId));
  await db.delete(users).where(eq(users.id, memberId));
});

describe("settings server actions — admin gate", () => {
  it("redirects a signed-out caller to /login", async () => {
    auth.token = "";
    try {
      expect(await expectRedirect(() => updateInstanceSettingsAction({}, settingsForm()))).toBe(
        "/login",
      );
      expect(
        await expectRedirect(() =>
          importSealCertificateAction({}, p12Form("byo-test.p12", "corsac-test")),
        ),
      ).toBe("/login");
    } finally {
      auth.token = adminToken;
    }
  });

  it("redirects a member to /documents and writes nothing", async () => {
    const before = await getInstanceSettings(db);
    const certsBefore = await listSealCertificates(db);
    auth.token = memberToken;
    try {
      expect(
        await expectRedirect(() =>
          updateInstanceSettingsAction({}, settingsForm({ reminderCap: "9" })),
        ),
      ).toBe("/documents");
      expect(
        await expectRedirect(() =>
          importSealCertificateAction({}, p12Form("byo-test.p12", "corsac-test")),
        ),
      ).toBe("/documents");
    } finally {
      auth.token = adminToken;
    }
    expect(await getInstanceSettings(db)).toEqual(before);
    expect(await listSealCertificates(db)).toEqual(certsBefore);
  });

  // Every §13 action is its own endpoint: the page guard does not stand
  // between a POST and the handler, so each one is gated on its own.
  const gated: Array<[string, () => Promise<unknown>]> = [
    ["inviteUserAction", () => inviteUserAction({}, inviteForm("gate@x.com"))],
    ["createApiKeyAction", () => createApiKeyAction({}, apiKeyForm("gate"))],
    ["revokeApiKeyAction", () => revokeApiKeyAction("key_gate")],
    ["createWebhookAction", () => createWebhookAction({}, webhookForm())],
    ["setWebhookEnabledAction", () => setWebhookEnabledAction("wbh_gate", false)],
    ["rotateWebhookSecretAction", () => rotateWebhookSecretAction("wbh_gate")],
    ["deleteWebhookAction", () => deleteWebhookAction("wbh_gate")],
    ["retryJobAction", () => retryJobAction("job_gate")],
  ];

  it.each(gated)("%s redirects a signed-out caller to /login", async (_name, run) => {
    auth.token = "";
    try {
      expect(await expectRedirect(run)).toBe("/login");
    } finally {
      auth.token = adminToken;
    }
  });

  it.each(gated)("%s redirects a member to /documents", async (_name, run) => {
    auth.token = memberToken;
    try {
      expect(await expectRedirect(run)).toBe("/documents");
    } finally {
      auth.token = adminToken;
    }
  });

  it("a refused caller writes nothing at all", async () => {
    const invitesBefore = await db.select().from(userInvites);
    const keysBefore = await db.select().from(apiKeys);
    const hooksBefore = await listWebhooks(db);
    for (const token of ["", memberToken]) {
      auth.token = token;
      try {
        for (const [, run] of gated) await expectRedirect(run);
      } finally {
        auth.token = adminToken;
      }
    }
    expect(await db.select().from(userInvites)).toEqual(invitesBefore);
    expect(await db.select().from(apiKeys)).toEqual(keysBefore);
    expect(await listWebhooks(db)).toEqual(hooksBefore);
  });
});

describe("settings server actions — users & invites", () => {
  it("creates the invite and enqueues the emailed accept link with the raw token", async () => {
    // Trimmed, but never re-cased: the invited address is the login identity.
    const email = `Invitee-${adminId}@x.com`;
    const mailOn = vi.spyOn(envModule, "mailIsOff").mockReturnValue(false);
    expect(await inviteUserAction({}, inviteForm(` ${email} `)).finally(() => mailOn.mockRestore())).toEqual({
      notice: `Invitation sent to ${email} (Can use).`,
    });

    const [invite] = await db.select().from(userInvites).where(eq(userInvites.email, email));
    expect(invite.invitedBy).toBe(adminId);
    expect(invite.usedAt).toBeNull();
    expect(invite.expiresAt.getTime()).toBeGreaterThan(Date.now());

    const [job] = await inviteJobs(email);
    expect(job.kind).toBe("email.send");
    expect(job.payload.emailType).toBe("user_invite");
    expect(job.payload.to).toBe(email);
    // The URL carries the RAW token; only its digest is stored.
    const url = String(job.payload.text).match(/https?:\S+/)![0];
    expect(url.startsWith(`${env().BASE_URL}/invite/`)).toBe(true);
    const raw = url.slice(`${env().BASE_URL}/invite/`.length);
    expect(sha256Hex(raw)).toBe(invite.tokenHash);
    expect(JSON.stringify(job.payload)).not.toContain(invite.tokenHash);
  });

  it("with no mail service set up, never says sent: the invitation is created and its link handed over", async () => {
    const email = `mail-off-${adminId}@x.com`;
    const mailOff = vi.spyOn(envModule, "mailIsOff").mockReturnValue(true);
    const res = await inviteUserAction({}, inviteForm(email)).finally(() => mailOff.mockRestore());
    expect(res.notice).not.toMatch(/Invitation sent/);
    expect(res.notice).toContain(`Invitation created for ${email} (Can use).`);
    expect(res.notice).toContain(MAIL_OFF_COPY);
    const [invite] = await db.select().from(userInvites).where(eq(userInvites.email, email));
    const link = String(res.notice).match(/https?:\S+$/)![0];
    expect(link.startsWith(`${env().BASE_URL}/invite/`)).toBe(true);
    expect(sha256Hex(link.slice(`${env().BASE_URL}/invite/`.length))).toBe(invite.tokenHash);
  });

  it("refuses an email that already has an account, writing no invite and no job", async () => {
    const [admin] = await db.select().from(users).where(eq(users.id, adminId));
    const shouty = admin.email.toUpperCase(); // the guard is case-insensitive
    const res = await inviteUserAction({}, inviteForm(shouty));
    expect(res.error).toMatch(/already has an account/);
    expect(await db.select().from(userInvites).where(eq(userInvites.email, shouty))).toEqual([]);
    expect(await inviteJobs(shouty)).toEqual([]);
  });

  it("requires an email address", async () => {
    expect((await inviteUserAction({}, inviteForm("   "))).error).toBe("Enter an email address");
    expect((await inviteUserAction({}, inviteForm("nope"))).error).toBe(
      "That does not look like an email address",
    );
  });
});

describe("settings server actions — API keys", () => {
  it("mints a csk_ key shown once, then revokes it", async () => {
    const res = await createApiKeyAction({}, apiKeyForm("  Zapier  "));
    expect(res.error).toBeUndefined();
    expect(res.secret).toMatch(/^csk_/);

    const [row] = await db.select().from(apiKeys).where(eq(apiKeys.label, "Zapier"));
    expect(row.createdBy).toBe(adminId);
    expect(row.digestSha256).toBe(sha256Hex(res.secret!)); // only the digest at rest
    expect(row.digestSha256).not.toBe(res.secret);

    expect(await revokeApiKeyAction(row.id)).toEqual({ ok: true });
    const [revoked] = await db.select().from(apiKeys).where(eq(apiKeys.id, row.id));
    expect(revoked.revokedAt).toBeInstanceOf(Date);
  });

  it("requires a label", async () => {
    expect(await createApiKeyAction({}, apiKeyForm(" "))).toEqual({ error: "Give the key a label" });
  });
});

describe("settings server actions — webhooks", () => {
  it("registers a webhook, shows the secret once, toggles, rotates, deletes", async () => {
    const res = await createWebhookAction({}, webhookForm());
    expect(res.error).toBeUndefined();
    expect(res.secret).toMatch(/^whsec_/);

    const [hook] = await listWebhooks(db);
    expect(hook.url).toBe("https://203.0.113.9/hook");
    expect(hook.events).toEqual(["document.completed", "document.sealed"]);
    expect(hook.enabled).toBe(true);
    expect(hook.secret).not.toContain(res.secret); // secretbox at rest

    expect(await setWebhookEnabledAction(hook.id, false)).toEqual({ ok: true });
    expect((await listWebhooks(db))[0].enabled).toBe(false);

    const rotated = await rotateWebhookSecretAction(hook.id);
    expect(rotated.secret).toMatch(/^whsec_/);
    expect(rotated.secret).not.toBe(res.secret);

    expect(await deleteWebhookAction(hook.id)).toEqual({ ok: true });
    expect(await listWebhooks(db)).toEqual([]);
  });

  it("surfaces an SSRF rejection inline and registers nothing", async () => {
    const plain = await createWebhookAction({}, webhookForm({ url: "http://203.0.113.10/hook" }));
    expect(plain.error).toBe("Use an https:// address.");
    const res = await createWebhookAction({}, webhookForm({ url: "https://10.0.0.5/hook" }));
    expect(res.error).toBe("10.0.0.5 is a private or local address. Webhooks go to public https addresses, and to a private one only when the server's operator names it in SUITE_EVENTS_PRIVATE_TARGETS.");
    expect(res.secret).toBeUndefined();
    expect(await listWebhooks(db)).toEqual([]);
  });

  it("requires a URL and at least one event", async () => {
    expect(await createWebhookAction({}, webhookForm({ url: "  " }))).toEqual({
      error: "Enter the endpoint URL",
    });
    expect(await createWebhookAction({}, webhookForm({ events: [] }))).toEqual({
      error: "Choose at least one event",
    });
  });

  it("reports an unknown webhook instead of throwing", async () => {
    expect((await rotateWebhookSecretAction("wbh_missing")).error).toBe("That webhook no longer exists.");
    expect((await setWebhookEnabledAction("wbh_missing", true)).error).toBe("That webhook no longer exists.");
    expect((await deleteWebhookAction("wbh_missing")).error).toBe("That webhook no longer exists.");
  });
});

describe("settings server actions — jobs", () => {
  /** A finished job in whatever state the operator is looking at. */
  async function seedJob(status: string): Promise<string> {
    const id = newId("job");
    await db.insert(jobOutbox).values({
      id,
      kind: "reminder.sweep",
      status,
      attempts: 5,
      lastError: "boom",
      ...(status === "done" ? { doneAt: new Date() } : {}),
    });
    return id;
  }

  async function jobRow(id: string) {
    const [row] = await db.select().from(jobOutbox).where(eq(jobOutbox.id, id));
    return row;
  }

  it("re-runs a failed job: pending, attempts reset, error cleared, due now", async () => {
    const id = await seedJob("failed");
    expect(await retryJobAction(id)).toEqual({ ok: true });
    const row = await jobRow(id);
    expect(row.status).toBe("pending");
    expect(row.attempts).toBe(0);
    expect(row.lastError).toBeNull();
    expect(row.runAt.getTime()).toBeLessThanOrEqual(Date.now() + 1000);
    await db.delete(jobOutbox).where(eq(jobOutbox.id, id));
  });

  it("re-runs a dead job — a spent attempts budget is exactly what a retry is for", async () => {
    const id = await seedJob("dead");
    expect(await retryJobAction(id)).toEqual({ ok: true });
    expect((await jobRow(id)).status).toBe("pending");
    await db.delete(jobOutbox).where(eq(jobOutbox.id, id));
  });

  it("refuses a job that is not failed or dead, and changes nothing", async () => {
    for (const status of ["pending", "running", "done"]) {
      const id = await seedJob(status);
      const before = await jobRow(id);
      expect((await retryJobAction(id)).error).toBe("Only a failed or dead job can be retried.");
      expect(await jobRow(id)).toEqual(before);
      await db.delete(jobOutbox).where(eq(jobOutbox.id, id));
    }
  });

  it("reports a job that no longer exists instead of throwing", async () => {
    expect((await retryJobAction("job_missing")).error).toBe(
      "Only a failed or dead job can be retried.",
    );
  });

  it("does not re-run a failed job for a member", async () => {
    const id = await seedJob("failed");
    const before = await jobRow(id);
    auth.token = memberToken;
    try {
      expect(await expectRedirect(() => retryJobAction(id))).toBe("/documents");
    } finally {
      auth.token = adminToken;
    }
    expect(await jobRow(id)).toEqual(before);
    await db.delete(jobOutbox).where(eq(jobOutbox.id, id));
  });
});

describe("settings server actions — admin", () => {
  it("saves the settings form, and a posted open-registration field changes nothing", async () => {
    // The switch is gone (nothing ever read `registration_open`, and there is no registration route), so a form
    // that still carries the field, from a page left open across the deploy, is saved without it.
    expect(
      await updateInstanceSettingsAction(
        {},
        settingsForm({ tsaUrls: "https://tsa.example.test/tsr\n\n  \n", reminderCadenceDays: "0", registrationOpen: "on" }),
      ),
    ).toEqual({ notice: "Signing settings saved." });
    const after = await getInstanceSettings(db);
    expect(after.tsaUrls).toEqual(["https://tsa.example.test/tsr"]); // blank lines dropped
    expect(after.reminderCadenceDays).toBe(0);
    expect(after.registrationOpen).toBe(false); // the column stays, at its default
  });

  it("renders a rejected patch inline instead of throwing", async () => {
    const res = await updateInstanceSettingsAction({}, settingsForm({ retentionYears: "31" }));
    expect(res.error).toMatch(/between 1 and 30 years/);
    expect(res.ok).toBeUndefined();
  });

  it("reports a missing number field instead of writing a zero", async () => {
    const fd = settingsForm();
    fd.set("reminderCap", "");
    expect((await updateInstanceSettingsAction({}, fd)).error).toBe("Reminder cap must be a number");
    expect((await getInstanceSettings(db)).reminderCap).toBe(5);
  });

  it("sets who signed documents in Vulpes rooms go to, and records the change (from, to)", async () => {
    await updateInstanceSettings(db, { libraryRoomDelivery: "recipients" });
    expect(await updateInstanceSettingsAction({}, settingsForm({ libraryRoomDelivery: "any_verified" }))).toEqual({
      notice: "Signing settings saved.",
    });
    expect((await getInstanceSettings(db)).libraryRoomDelivery).toBe("any_verified");
    const events = await db.select().from(adminEvents).where(eq(adminEvents.actorUserId, adminId));
    expect(events).toContainEqual(
      expect.objectContaining({ action: "library_room_delivery.set", detail: { from: "recipients", to: "any_verified" } }),
    );

    // Saving it unchanged records nothing more.
    await updateInstanceSettingsAction({}, settingsForm({ libraryRoomDelivery: "any_verified" }));
    expect(await db.select().from(adminEvents).where(eq(adminEvents.actorUserId, adminId))).toHaveLength(events.length);
  });

  it("refuses an unknown choice for Vulpes rooms and writes nothing; a post without the field leaves it", async () => {
    await updateInstanceSettings(db, { libraryRoomDelivery: "never", reminderCap: 5 });
    const res = await updateInstanceSettingsAction({}, settingsForm({ libraryRoomDelivery: "everyone", reminderCap: "8" }));
    expect(res.error).toBe("Choose who signed documents in Vulpes rooms go to");
    expect(await getInstanceSettings(db)).toMatchObject({ libraryRoomDelivery: "never", reminderCap: 5 });

    expect(await updateInstanceSettingsAction({}, settingsForm({ reminderCap: "8" }))).toEqual({ notice: "Signing settings saved." });
    expect(await getInstanceSettings(db)).toMatchObject({ libraryRoomDelivery: "never", reminderCap: 8 });
    await updateInstanceSettings(db, { libraryRoomDelivery: "recipients", reminderCap: 5 });
  });

  it("imports a P12 through the form and rotates the seal certificate", async () => {
    const generated = await ensureSealCertificate(db);
    const before = (await listSealCertificates(db)).length;
    const res = await importSealCertificateAction({}, p12Form("byo-test.p12", "corsac-test"));
    expect(res.error).toBeUndefined();
    expect(res.notice).toMatch(/^Seal certificate installed\./);
    expect((await ensureSealCertificate(db)).id).not.toBe(generated.id);
    expect(await listSealCertificates(db)).toHaveLength(before + 1); // retired, not replaced
  });

  it("renders a refused P12 inline", async () => {
    const active = await ensureSealCertificate(db);
    const res = await importSealCertificateAction({}, p12Form("byo-nosign.p12", "corsac-test"));
    expect(res.error).toMatch(/KeyUsage does not permit signing/);
    expect((await ensureSealCertificate(db)).id).toBe(active.id);
  });

  it("requires a file", async () => {
    const fd = new FormData();
    fd.set("passphrase", "corsac-test");
    expect(await importSealCertificateAction({}, fd)).toEqual({ error: "Choose a .p12 file" });
  });
});
