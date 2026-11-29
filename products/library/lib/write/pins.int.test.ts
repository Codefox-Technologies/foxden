/**
 * The purge seam (`withdrawPurged`, ./pins.ts): both purges hand it what they removed, inside their own
 * transaction, so the shares and rooms work can withdraw whatever was pinned to it. Until then it does
 * nothing, and the purges' own tests show nothing else changed.
 */
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { purgeFileVersions } from "@/lib/files/purge";
import { volumeStore } from "@/lib/files/store";
import { uploadFilePage } from "@/lib/files/upload";
import { seedDocPage } from "@/lib/test/factories";
import { chunks, makePdf } from "@/lib/test/pdf";
import { seedOrg, seedPerson, seedSpace } from "@/lib/test/shell-factories";
import { purgeDocText } from "./purge";
import { write } from "./test-fixtures";

const seen = vi.hoisted(() => ({ calls: [] as Array<{ inTransaction: boolean; purged: unknown }> }));
vi.mock("./pins", async (original) => ({
  ...(await original<typeof import("./pins")>()),
  withdrawPurged: async (tx: { execute: (q: unknown) => Promise<unknown> }, purged: unknown) => {
    // The purge's transaction: it has already switched the versions trigger on.
    const { sql } = await import("drizzle-orm");
    const [row] = (await tx.execute(sql`SELECT current_setting('library.purge', true) AS purge`)) as unknown as Array<{ purge: string | null }>;
    seen.calls.push({ inTransaction: row?.purge === "on", purged });
  },
}));

const root = mkdtempSync(path.join(os.tmpdir(), "library-pins-"));
const store = volumeStore(root);
afterAll(() => rmSync(root, { recursive: true, force: true }));
beforeEach(() => void (seen.calls.length = 0));

describe("a purge withdraws what is pinned to it", () => {
  it("a doc's purge names the versions it rewrote", async () => {
    const s = await seedDocPage();
    const secret = "ghp_Z8m3Qx7Lp2Rk9Vt4Wn6Bj1Ch5Df0Gs3Ea8Yu";
    await write(s, `# Keys\n\n${secret}`, { baseVersion: null });
    await write(s, "# Keys\n\nnone", { baseVersion: 1 });
    const result = await purgeDocText({ actorId: s.userId, organisationId: s.organisationId, pageId: s.pageId, text: secret, versions: [1, 2], reason: "leaked token" });
    expect(result).toMatchObject({ ok: true, versions: [1] });
    expect(seen.calls).toEqual([{ inTransaction: true, purged: { organisationId: s.organisationId, pageId: s.pageId, versions: [1], images: [] } }]);
  });

  it("a file's purge names the versions it emptied, and a refused purge reaches it not at all", async () => {
    const org = await seedOrg();
    const admin = await seedPerson(org, { role: "admin" });
    const space = await seedSpace(org, { name: "Deals", members: [[admin.id, "manage"]] });
    const up = await uploadFilePage({ actor: { ...admin, kind: "person" }, spaceId: space.id, fileName: "a.pdf", body: chunks(makePdf([`run ${randomBytes(6).toString("hex")}`])) }, { store });
    if (!up.ok) throw new Error("upload failed");
    expect(await purgeFileVersions({ actorId: admin.id, organisationId: org.id, pageId: up.pageId, versions: [1], reason: " " })).toEqual({ ok: false, reason: "no-reason" });
    expect(seen.calls).toEqual([]);
    expect(await purgeFileVersions({ actorId: admin.id, organisationId: org.id, pageId: up.pageId, versions: [1], reason: "wrong client" })).toMatchObject({ ok: true, versions: [1] });
    expect(seen.calls).toEqual([{ inTransaction: true, purged: { organisationId: org.id, pageId: up.pageId, versions: [1], images: [] } }]);
  });
});
