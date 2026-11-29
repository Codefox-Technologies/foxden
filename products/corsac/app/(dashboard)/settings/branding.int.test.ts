import { PDFDocument } from "@cantoo/pdf-lib";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * Organisation branding end to end: the admin-gated save action, what lands
 * in instance_settings and under STORAGE_DIR, the public logo route, and the
 * invite email an actual send enqueues. Same harness as actions.int.test.ts.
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

import { GET as logoRoute } from "@/app/api/brand/logo/route";
import { createSession } from "@/lib/auth";
import { brandingFromRow, getBranding } from "@/lib/branding";
import { jpegBytes, pngBytes } from "@/lib/branding/test-images";
import { db } from "@/lib/db/client";
import { instanceSettings, jobOutbox, sessions, users } from "@/lib/db/schema";
import { addField } from "@/lib/documents/fields";
import { addRecipient } from "@/lib/documents/recipients";
import { createDocument, sendDocument } from "@/lib/documents/service";
import { newId } from "@/lib/ids";
import { getInstanceSettings } from "@/lib/settings";
import { getObject, objectExists } from "@/lib/storage";
import { saveBrandingAction } from "./actions";

function form(over: Record<string, string | File> = {}): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries(over)) fd.set(k, v);
  return fd;
}

const png = (w = 200, h = 80) => new File([new Uint8Array(pngBytes(w, h))], "logo.png", { type: "image/png" });

async function clearBranding() {
  await db
    .update(instanceSettings)
    .set({
      brandName: null,
      brandLogoKey: null,
      brandLogoType: null,
      brandAccent: null,
      brandSupportEmail: null,
      brandFooter: null,
    })
    .where(eq(instanceSettings.id, "default"));
}

let adminId: string;
let memberId: string;
let adminToken: string;
let memberToken: string;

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
  await getInstanceSettings(db);
  await clearBranding();
});

afterAll(async () => {
  await clearBranding();
  await db.delete(sessions).where(eq(sessions.userId, adminId));
  await db.delete(sessions).where(eq(sessions.userId, memberId));
  await db.delete(users).where(eq(users.id, adminId));
  await db.delete(users).where(eq(users.id, memberId));
});

describe("saveBrandingAction", () => {
  it("nothing set means no branding at all", async () => {
    expect(await getBranding(db)).toBeNull();
    expect((await logoRoute()).status).toBe(404);
  });

  it("is managers only: a member is redirected and nothing is written", async () => {
    auth.token = memberToken;
    try {
      await expect(saveBrandingAction({}, form({ name: "Nope" }))).rejects.toBeInstanceOf(RedirectSignal);
    } finally {
      auth.token = adminToken;
    }
    expect(await getBranding(db)).toBeNull();
  });

  it("saves every field, stores the logo under STORAGE_DIR, and serves it publicly", async () => {
    const res = await saveBrandingAction(
      {},
      form({
        name: "  Acme Legal  ",
        accent: "#1F4E3D",
        supportEmail: "help@acme.example",
        footer: "Acme Legal Ltd, registered in England 01234567",
        logo: png(),
      }),
    );
    expect(res).toEqual({ notice: "Branding saved." });

    const row = await getInstanceSettings(db);
    expect(row).toMatchObject({
      brandName: "Acme Legal",
      brandAccent: "#1f4e3d",
      brandSupportEmail: "help@acme.example",
      brandLogoType: "image/png",
    });
    expect(row.brandLogoKey).toMatch(/^branding\/logo-[0-9a-f]{64}\.png$/);
    expect((await getObject(row.brandLogoKey!)).equals(pngBytes(200, 80))).toBe(true);

    const branding = (await getBranding(db))!;
    expect(branding).toMatchObject({ name: "Acme Legal", accentFill: "#1f4e3d" });
    expect(branding.logoUrl).toMatch(/^\/api\/brand\/logo\?v=[0-9a-f]{16}$/);

    const served = await logoRoute();
    expect(served.status).toBe(200);
    expect(served.headers.get("content-type")).toBe("image/png");
    expect(served.headers.get("x-content-type-options")).toBe("nosniff");
    expect(Buffer.from(await served.arrayBuffer()).equals(pngBytes(200, 80))).toBe(true);
  });

  it("stores a darker fill for an accent that fails, and the accent as typed", async () => {
    await saveBrandingAction({}, form({ accent: "#948c82" }));
    const row = await getInstanceSettings(db);
    expect(row.brandAccent).toBe("#948c82");
    const fill = brandingFromRow(row)!.accentFill!;
    expect(fill).not.toBe("#948c82");
    expect(fill).toMatch(/^#[0-9a-f]{6}$/);
  });

  it.each([
    ["a colour too pale to use", { accent: "#ffee99" }, /too light/],
    ["a non-colour", { accent: "teal" }, /hex colour/],
    ["a bad support address", { supportEmail: "not-an-email" }, /email address/],
    ["a multi-line footer", { footer: "one\ntwo" }, /single line/],
    ["a long name", { name: "x".repeat(81) }, /80 characters/],
  ])("refuses %s and leaves the saved branding untouched", async (_l, over, msg) => {
    await saveBrandingAction({}, form({ name: "Keep Me", accent: "#1f4e3d" }));
    const before = await getInstanceSettings(db);
    const res = await saveBrandingAction({}, form({ name: "Changed", ...over }));
    expect(res.error).toMatch(msg);
    expect(await getInstanceSettings(db)).toEqual(before);
  });

  it("refuses an SVG, a renamed non-image and an oversize logo, keeping the old logo", async () => {
    await saveBrandingAction({}, form({ logo: png(120, 60) }));
    const before = await getInstanceSettings(db);
    const svg = new File(['<svg xmlns="http://www.w3.org/2000/svg"/>'], "logo.png", { type: "image/png" });
    expect((await saveBrandingAction({}, form({ logo: svg }))).error).toMatch(/PNG or JPEG/);
    const big = new File([new Uint8Array(pngBytes(100, 100, 600 * 1024))], "big.png");
    expect((await saveBrandingAction({}, form({ logo: big }))).error).toMatch(/limit is 512 KB/);
    const after = await getInstanceSettings(db);
    expect(after.brandLogoKey).toBe(before.brandLogoKey);
    expect(await objectExists(after.brandLogoKey!)).toBe(true);
  });

  it("replaces a logo (JPEG), drops the old object, and can remove it", async () => {
    const oldKey = (await getInstanceSettings(db)).brandLogoKey!;
    const jpg = new File([new Uint8Array(jpegBytes(300, 100))], "logo.jpg", { type: "image/jpeg" });
    await saveBrandingAction({}, form({ logo: jpg }));
    const row = await getInstanceSettings(db);
    expect(row.brandLogoType).toBe("image/jpeg");
    expect(row.brandLogoKey).toMatch(/\.jpg$/);
    expect(await objectExists(oldKey)).toBe(false);

    // No file and no tick keeps it; the tick removes it.
    await saveBrandingAction({}, form({ name: "Acme" }));
    expect((await getInstanceSettings(db)).brandLogoKey).toBe(row.brandLogoKey);
    await saveBrandingAction({}, form({ name: "Acme", removeLogo: "on" }));
    const gone = await getInstanceSettings(db);
    expect(gone.brandLogoKey).toBeNull();
    expect(await objectExists(row.brandLogoKey!)).toBe(false);
    expect((await logoRoute()).status).toBe(404);
  });

  it("blank fields clear everything back to the standard look", async () => {
    await saveBrandingAction({}, form({ name: "Acme", accent: "#1f4e3d", footer: "Hi" }));
    await saveBrandingAction({}, form({ name: "", accent: "", supportEmail: "", footer: "" }));
    expect(await getBranding(db)).toBeNull();
  });
});

describe("branding in the invite a send enqueues", () => {
  async function sendInvite() {
    const bytes = Buffer.from(await (await PDFDocument.create().then((d) => (d.addPage([612, 792]), d.save()))));
    const { id } = await createDocument(db, { ownerId: null, title: "Brand NDA", pdf: { bytes, filename: "n.pdf" } });
    const r = await addRecipient(db, id, { name: "Ada", email: "ada@x.com", role: "signer" });
    await addField(db, id, { recipientId: r.id, type: "signature", page: 1, x: 0.1, y: 0.1, w: 0.2, h: 0.05 });
    await sendDocument(db, id);
    const [job] = await db
      .select()
      .from(jobOutbox)
      .where(sql`${jobOutbox.kind} = 'email.send' and ${jobOutbox.payload}->>'documentId' = ${id}`);
    return job!.payload as { html: string; text: string };
  }

  it("default: the product's own look", async () => {
    const m = await sendInvite();
    expect(m.html).toContain("/brand/corsac-mark-email.png");
    // The suite's byline closes every mail, branded or not.
    expect(m.html).toContain("Sent with Corsac Sign, by <b");
  });

  it("branded: name, logo, accent, footer and support address reach the stored email", async () => {
    await saveBrandingAction(
      {},
      form({
        name: "Acme Legal",
        accent: "#1f4e3d",
        footer: "Acme Legal Ltd, 01234567",
        supportEmail: "help@acme.example",
        logo: png(),
      }),
    );
    const m = await sendInvite();
    expect(m.html).toContain("Acme Legal");
    expect(m.html).toMatch(/src="[^"]+\/api\/brand\/logo\?v=[0-9a-f]{16}"/);
    expect(m.html).toContain("background:#1f4e3d");
    expect(m.html).toContain("Acme Legal Ltd, 01234567");
    expect(m.html).toContain("mailto:help@acme.example");
    expect(m.html).toContain("Sent with Corsac Sign");
    expect(m.text).toContain("Questions? help@acme.example");
  });
});
