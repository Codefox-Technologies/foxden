import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth", () => ({
  getSessionCtx: vi.fn(async () => ({ userId: "u1", orgId: "o1", email: "ada@acme.test" })),
}));
vi.mock("@/lib/calendar-ics", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/calendar-ics")>()),
  fetchIcs: vi.fn(async () => "BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n"),
  occurrencesIn: vi.fn(() => []),
}));
const upsert = vi.fn(async () => undefined);
vi.mock("@/lib/db", () => ({ upsertCalendarConnection: upsert }));

/**
 * The bug: on a real box Next sees the container's own address in `req.url`
 * (http://0.0.0.0:3000), while the browser sends the public Origin
 * (https://meet.acme.test). Comparing the two refused every iCal connect with
 * a 403 "Reload the page", and iCal is the only calendar a standalone install
 * can use.
 */
const { POST } = await import("@/app/api/calendar/connect-link/route");

const ICS = "https://calendar.example.test/private-abc/basic.ics";

function post(origin: string | null) {
  return POST(
    new Request("http://0.0.0.0:3000/api/calendar/connect-link", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        host: "meet.acme.test",
        "x-forwarded-host": "meet.acme.test",
        "x-forwarded-proto": "https",
        ...(origin ? { origin } : {}),
      },
      body: JSON.stringify({ url: ICS }),
    }),
  );
}

beforeEach(() => {
  upsert.mockClear();
  vi.stubEnv("APP_URL", "https://meet.acme.test");
});
afterEach(() => vi.unstubAllEnvs());

describe("POST /api/calendar/connect-link behind the box's proxy", () => {
  it("accepts the public origin although the container's address differs", async () => {
    const res = await post("https://meet.acme.test");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true });
    expect(upsert).toHaveBeenCalledOnce();
  });

  it("still refuses a foreign origin", async () => {
    const res = await post("https://evil.example");
    expect(res.status).toBe(403);
    expect(upsert).not.toHaveBeenCalled();
  });

  it("refuses the container's own address once the public one is configured", async () => {
    const res = await post("http://0.0.0.0:3000");
    expect(res.status).toBe(403);
  });

  it("lets a request with no Origin through, as before", async () => {
    const res = await post(null);
    expect(res.status).toBe(200);
  });
});
