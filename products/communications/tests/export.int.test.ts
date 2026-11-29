import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { login, provisionUser } from "@/lib/auth/service";
import type { StaffUser } from "@/lib/auth/types";
import { createDatabase, type Database } from "@/lib/db/client";
import { addConversationTag, getConversation, sendStaffMessage } from "@/lib/domain/staff";
import { sendVisitorMessage, startVisitorSession } from "@/lib/domain/visitor";
import { importKnowledge, publishKnowledge } from "@/lib/knowledge/service";
import { GET as exportRoute } from "@/app/api/export/route";
import { GET as attachmentRoute } from "@/app/api/attachments/[id]/route";
import { prepareTestDatabase, resetTestDatabase, TEST_DATABASE_URL } from "./helpers/database";

const BASE_URL = "https://communications.example.test";
const inboxId = "00000000-0000-4000-8000-000000000001";
// A real, minimal 1x1 PNG, the same fixture tests/reply-emails.int.test.ts uses: passes the
// attachment upload's magic-byte check, not just a few leading bytes.
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

async function json(response: Response): Promise<Record<string, any>> { return response.json() as Promise<Record<string, any>>; }
function exportRequest(cookie?: string, actorId?: string): Request {
  const headers: Record<string, string> = {};
  if (cookie) headers.cookie = cookie;
  if (actorId) headers["X-Communications-User"] = actorId;
  return new Request(new URL("/api/export", BASE_URL), { headers });
}

describe("data export", () => {
  let db: Database;
  let close: () => Promise<void>;
  let storageDir: string;

  beforeAll(async () => {
    // Isolated from the product's own working directory (STORAGE_DIR defaults to
    // ./data): this is the only int test that stores a real attachment, and it
    // must not leave files behind in the checkout.
    storageDir = await mkdtemp(join(tmpdir(), "communications-export-test-"));
    process.env.APP_SECRET = "a-communications-test-secret-long-enough";
    process.env.DATABASE_URL = TEST_DATABASE_URL;
    process.env.BASE_URL = BASE_URL;
    process.env.ORG_NAME = "Test team";
    process.env.STORAGE_DIR = storageDir;
    await prepareTestDatabase();
    ({ db, close } = createDatabase(TEST_DATABASE_URL));
  });
  beforeEach(async () => resetTestDatabase());
  afterAll(async () => {
    await close?.();
    await rm(storageDir, { recursive: true, force: true });
  });

  async function staffCookie(user: StaffUser): Promise<string> {
    const session = await login(db, { email: user.email, password: "a-long-test-password" });
    return `communications_session=${session.token}`;
  }

  it("exports every conversation, contact and knowledge version, with fetchable attachments and no staff secrets", async () => {
    const admin = await provisionUser(db, { email: "admin@example.test", name: "Admin", password: "a-long-test-password", role: "admin" });
    const secretHash = String((await db.execute(sql`select password_hash from users where id = ${admin.id}`))[0]!.password_hash);

    const visitor = await startVisitorSession(db, { inboxSlug: "general", name: "Visitor One", email: "visitor@example.test" });
    const conversation = await sendVisitorMessage(db, visitor.token, {
      body: "Hello, need help", requestId: randomUUID(),
      attachments: [{ contentType: "image/png", contentBase64: PNG }],
    });
    const conversationId = conversation.id!;
    const detail = await getConversation(db, admin, conversationId);
    await sendStaffMessage(db, admin, conversationId, { body: "On it", kind: "outgoing", requestId: randomUUID(), expectedVersion: detail.version });
    await addConversationTag(db, admin, conversationId, { tag: "Refund" });
    await addConversationTag(db, admin, conversationId, { tag: "billing" });

    let source = await importKnowledge(db, admin, { inboxId, title: "Opening hours", audience: "external", filename: "hours.txt", mediaType: "text/plain", bytes: new TextEncoder().encode("The desk opens at 09:00.") });
    source = await publishKnowledge(db, admin, {
      versionId: source.versions[0].id, expectedRevision: source.revision,
      effectiveFrom: new Date(Date.now() - 1000).toISOString(), effectiveUntil: null, supersedesVersionId: null,
    });

    const cookie = await staffCookie(admin);
    const response = await exportRoute(exportRequest(cookie, admin.id));
    expect(response.status).toBe(200);
    const { data } = await json(response);

    expect(data.organisationName).toBe("Test team");
    expect(data.inboxes).toEqual([{ id: inboxId, name: "General", slug: "general" }]);

    expect(data.contacts).toHaveLength(1);
    expect(data.contacts[0]).toMatchObject({ name: "Visitor One", email: "visitor@example.test" });

    expect(data.conversations).toHaveLength(1);
    const exported = data.conversations[0];
    expect(exported.id).toBe(conversationId);
    expect(exported.contactId).toBe(data.contacts[0].id);
    expect(exported.tags).toEqual(["billing", "refund"]);
    expect(exported.messages.map((m: any) => [m.kind, m.body])).toEqual([
      ["incoming", "Hello, need help"],
      ["outgoing", "On it"],
    ]);
    const attachment = exported.messages[0].attachments[0];
    expect(attachment).toMatchObject({ contentType: "image/png", byteSize: Buffer.from(PNG, "base64").length });

    const fetched = await attachmentRoute(
      new Request(new URL(attachment.url, BASE_URL), { headers: { cookie, "X-Communications-User": admin.id } }),
      { params: Promise.resolve({ id: attachment.id }) },
    );
    expect(fetched.status).toBe(200);
    expect(Buffer.from(await fetched.arrayBuffer())).toEqual(Buffer.from(PNG, "base64"));

    expect(data.knowledge).toHaveLength(1);
    expect(data.knowledge[0]).toMatchObject({ id: source.id, inboxId, title: "Opening hours" });
    const version = data.knowledge[0].versions[0];
    expect(version.state).toBe("published");
    expect(version.sha256).toBe(source.versions[0].sha256);
    expect(Buffer.from(version.originalBase64, "base64").toString()).toBe("The desk opens at 09:00.");
    expect(version.chunks[0].text).toContain("desk");

    const body = JSON.stringify(data);
    expect(body).not.toContain(secretHash);
    expect(body).not.toMatch(/passwordHash|password_hash|tokenDigest|token_digest/i);
  });

  it("refuses an unauthenticated caller and a non-admin member", async () => {
    const unauthenticated = await exportRoute(exportRequest());
    expect(unauthenticated.status).toBe(401);
    expect((await json(unauthenticated)).error.code).toBe("auth.unauthenticated");

    const member = await provisionUser(db, { email: "member@example.test", name: "Member", password: "a-long-test-password", role: "member" });
    const cookie = await staffCookie(member);
    const response = await exportRoute(exportRequest(cookie, member.id));
    expect(response.status).toBe(403);
    expect((await json(response)).error.code).toBe("forbidden");
  });
});
