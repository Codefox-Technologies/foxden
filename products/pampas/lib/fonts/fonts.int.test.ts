import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { instanceFonts } from "@/lib/db/schema";
import { resetDb } from "@/lib/test/db";
import { putObject } from "@/lib/storage";
import { newId } from "@/lib/ids";
import { GET } from "@/app/api/public/fonts/[id]/[file]/route";

// Storage is write-once and survives resetDb, so each test seeds a fresh id/key.
let FONT_ID = "";
let FONT_KEY = "";
const FONT_BYTES = Buffer.from("wOF2-font-fixture");

function call(id: string, file: string): Promise<Response> {
  return GET(new Request(`http://localhost:3001/api/public/fonts/${id}/${file}`), {
    params: Promise.resolve({ id, file }),
  });
}

describe("GET /api/public/fonts/{id}/{file}", () => {
  beforeEach(async () => {
    await resetDb();
    FONT_ID = newId("fnt");
    FONT_KEY = `fonts/${FONT_ID}/400.woff2`;
    await db.insert(instanceFonts).values({
      id: FONT_ID,
      family: "Sora",
      weights: [400],
      files: [{ weight: 400, file: FONT_KEY }],
      license: "OFL",
    });
    await putObject(FONT_KEY, FONT_BYTES);
  });

  it("serves stored woff2 bytes with immutable public cache headers", async () => {
    const response = await call(FONT_ID, "400.woff2");

    expect(response.status).toBe(200);
    expect(Buffer.from(await response.arrayBuffer())).toEqual(FONT_BYTES);
    expect(response.headers.get("content-type")).toBe("font/woff2");
    expect(response.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  });

  it("returns one uniform 404 for malformed, traversing, unknown, and unlisted paths", async () => {
    const responses = await Promise.all([
      call("../../etc", "passwd"),
      call("not-a-font-id", "400.woff2"),
      call("fnt_0000000000000000", "400.woff2"),
      call(FONT_ID, "../400.woff2"),
      call(FONT_ID, "500.woff2"),
    ]);
    const bodies = await Promise.all(responses.map((response) => response.text()));

    for (const response of responses) expect(response.status).toBe(404);
    expect(new Set(bodies)).toEqual(new Set(['{"code":"file_not_found"}']));
  });
});
