import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { forms } from "@/lib/db/schema";
import { importDefinition } from "@/lib/forms/service";
import { publishForm } from "@/lib/forms/publish";
import { resetDb } from "@/lib/test/db";
import contact from "../../../../templates/contact.json";
import { GET } from "./[key]/route";

const retention = { retention: { responseDays: 365, fileDays: 365 } } as const;

async function bytes(response: Response): Promise<Buffer> {
  return Buffer.from(await response.arrayBuffer());
}

async function get(key: string): Promise<Response> {
  return GET(new Request(`https://forms.example/api/public/og/${key}`), {
    params: Promise.resolve({ key }),
  });
}

describe("public OG route", () => {
  beforeEach(resetDb);

  it("serves identical generic bytes and status for gated, opted-out, draft, and unknown keys", async () => {
    const gated = await importDefinition(contact, { key: "gated_og", name: "Secret form", dev: true });
    await publishForm(gated.formId, { type: "system" }, retention);
    await db.update(forms).set({ passwordHash: "not-a-real-hash" }).where(eq(forms.id, gated.formId));

    const optedOut = await importDefinition(contact, { key: "disabled_og", name: "No social image", dev: true });
    await publishForm(optedOut.formId, { type: "system" }, retention);
    await db.update(forms).set({
      settings: { retention: retention.retention, ogImage: false },
    }).where(eq(forms.id, optedOut.formId));

    await importDefinition(contact, { key: "draft_og", name: "Draft form", dev: true });

    const generic = await readFile(join(process.cwd(), "app/assets/og-generic.png"));
    const responses = await Promise.all([
      get("gated_og"),
      get("disabled_og"),
      get("draft_og"),
      get("unknown_og"),
    ]);

    for (const response of responses) {
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("image/png");
      expect(response.headers.get("cache-control")).toBe("public, max-age=3600");
      expect(await bytes(response)).toEqual(generic);
    }
  });
});
