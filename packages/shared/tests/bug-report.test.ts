import { describe, expect, it, vi } from "vitest";
import { BUG_INTAKE_PATH, relayBugReport } from "../src/contracts/bug-report.ts";

const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]).toString("base64");
const shot = (filename: string) => ({ filename, contentType: "image/png", contentBase64: png });
const body = (more: Record<string, unknown> = {}) => ({
  kind: "bug", severity: "medium", description: "The export button does nothing", context: { capturedAt: "2026-12-23T10:00:00.000Z" }, ...more,
});

/** An intake that files each report id once; `refuse` names a screenshot it will not take. */
function intake(refuse?: string) {
  const filed: string[] = [];
  const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const sent = JSON.parse(String(init?.body)) as { id: string; filename?: string };
    if (!String(url).endsWith(BUG_INTAKE_PATH)) return sent.filename === refuse ? new Response(null, { status: 500 }) : Response.json({ objectId: "obj_1" });
    const duplicate = filed.includes(sent.id);
    if (!duplicate) filed.push(sent.id);
    return Response.json({ ref: `FOX-${filed.indexOf(sent.id) + 1}`, duplicate });
  });
  const send = (report: unknown) => relayBugReport({
    body: report, destination: { origin: "https://intake.example", secret: "secret-0123456789abcdef" }, source: "cape", orgId: "org_example",
    reporter: { email: "ada@example.com" }, fetchImpl: fetchImpl as typeof fetch,
  });
  return { filed, send };
}

describe("relaying a bug report", () => {
  it("files the same submission once, and separate ones apart", async () => {
    const { filed, send } = intake();
    const submissionId = "0123456789abcdef0123456789abcdef";
    expect((await send(body({ submissionId }))).body).toEqual({ ref: "FOX-1", duplicate: false });
    expect((await send(body({ submissionId }))).body).toEqual({ ref: "FOX-1", duplicate: true });
    expect((await send(body({ submissionId: "f".repeat(32) }))).body).toMatchObject({ ref: "FOX-2" });
    expect(filed).toHaveLength(2);
  });

  it("still takes a sender that names no submission, and refuses one that is not an id", async () => {
    const { filed, send } = intake();
    await send(body());
    await send(body());
    expect(new Set(filed).size).toBe(2);
    expect((await send(body({ submissionId: "somebody-else" }))).status).toBe(400);
  });

  it("says how many screenshots did not arrive", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { send } = intake("lost.png");
    expect((await send(body({ screenshots: [shot("kept.png"), shot("lost.png")] }))).body).toMatchObject({ screenshotsMissing: 1 });
    expect((await send(body({ screenshots: [shot("kept.png")] }))).body).not.toHaveProperty("screenshotsMissing");
  });
});
