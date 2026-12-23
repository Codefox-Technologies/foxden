import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { POST } from "@/app/api/auth/magic/request/route";
import { sendMail } from "@/lib/email/transport";
import { resetDb } from "@/lib/test/db";
import { seedWorkspace } from "@/lib/test/factories";

vi.mock("@/lib/email/transport", async (orig) => ({
  ...(await orig<typeof import("@/lib/email/transport")>()),
  sendMail: vi.fn(),
}));

const BASE = process.env.BASE_URL!;
const KNOWN = "admin@test.example"; // the seeded admin
const UNKNOWN = "stranger@elsewhere.example";
const send = vi.mocked(sendMail);

let ipSeq = 0;
const ask = (email: string) => POST(new Request(`${BASE}/api/auth/magic/request`, {
  method: "POST",
  headers: { origin: BASE, host: new URL(BASE).host, "x-forwarded-for": `198.51.100.${++ipSeq}` },
  body: new URLSearchParams({ email }),
}));
const answer = async (r: Response) => ({ status: r.status, headers: [...r.headers], body: await r.text() });

beforeEach(async () => {
  await resetDb();
  await seedWorkspace();
  send.mockReset();
});
afterEach(() => vi.restoreAllMocks());

it("answers before the mail is sent, and the same for an address with no access", async () => {
  send.mockReturnValue(new Promise(() => {})); // a mail server that never answers
  const known = await answer(await ask(KNOWN));
  expect(send).toHaveBeenCalledOnce();
  expect(send.mock.calls[0]![0]).toMatchObject({ to: KNOWN, emailType: "magic_link" });

  const unknown = await answer(await ask(UNKNOWN));
  expect(send).toHaveBeenCalledOnce(); // nothing more was mailed
  expect(unknown).toEqual(known);
  expect(known).toMatchObject({ status: 303, headers: [["location", `${BASE}/login?sent=1`]] });
});

it("logs a failed send without the address or the link, and answers the same", async () => {
  const logged = vi.spyOn(console, "error").mockImplementation(() => {});
  // What an SMTP server's refusal looks like: its message quotes the address.
  send.mockImplementation(async (m) => {
    throw Object.assign(new Error(`550 <${m.to}> rejected: ${m.text}`), { code: "EENVELOPE" });
  });
  const known = await answer(await ask(KNOWN));
  await vi.waitFor(() => expect(logged).toHaveBeenCalledOnce());
  const line = logged.mock.calls[0]!.join(" ");
  expect(line).toContain("EENVELOPE");
  expect(line).not.toContain(KNOWN);
  expect(line).not.toContain("token=");
  expect(known).toEqual(await answer(await ask(UNKNOWN)));
});
