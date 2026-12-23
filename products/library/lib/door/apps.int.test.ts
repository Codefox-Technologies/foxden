/**
 * What the other apps hold for a signed-in client. The attacks: an app answering for somebody else being trusted with
 * a way in that is not theirs, a signed copy whose bytes are not the ones pinned, and an app that is down hiding that
 * something is missing. The apps are stood in for by their real doors.
 */
import { createHash } from "node:crypto";
import { answers } from "@codefox/shared/suite/door.ts";
import { standInDoor } from "@codefox/shared/testing/suite-door.ts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.hoisted(() => {
  Object.assign(process.env, { FILES_SECRET_PAMPAS: "library-pampas-files-secret-0123456789abcdef", PAMPAS_ORIGIN: "https://forms.test.invalid", FILES_SECRET_COMMUNICATIONS: "library-culpeo-files-secret-0123456789abcdef", COMMUNICATIONS_ORIGIN: "https://support.test.invalid", LIBRARY_ARCTIC_SECRET: "library-arctic-pair-secret-0123456789abcdef", RECALL_ORIGIN: "https://meet.test.invalid" });
  process.env.LIBRARY_CORSAC_SECRET = "library-corsac-pair-secret-0123456789abcdef";
  process.env.CORSAC_ORIGIN = "https://sign.test.invalid";
  process.env.FILES_SECRET_SECHURA = "library-sechura-files-secret-0123456789abcdef";
  process.env.SECHURA_ORIGIN = "https://work.test.invalid";
  process.env.LIBRARY_FENNEC_SECRET = "library-fennec-pair-secret-0123456789abcdef";
  process.env.FENNEC_ORIGIN = "https://crm.test.invalid";
});
const { deliveryDecide } = await import("@codefox/shared/suite/app-messages.ts");
const { doorEnded, doorHolds, doorOpen } = await import("@codefox/shared/suite/client-door-messages.ts");
const { heldIn, signedCopy, tellEnded, wayInto } = await import("./apps");

const who = { organisationId: "org_example_test", email: "mona@santini.test", as: [{ companyId: "cmp_1" }, { companyId: "cmp_2" }] } as Parameters<typeof heldIn>[1];
const PDF = Buffer.from("%PDF-1.7 signed");
const sha256 = createHash("sha256").update(PDF).digest("hex");
let asked: unknown[] = [];
let file = PDF;

beforeEach(() => {
  [asked, file] = [[], PDF];
  const holds = answers(doorHolds, (ask) => (asked.push(ask), { waiting: [{ id: "doc_1", title: "Lease", detail: null, act: "sign" as const }], shared: [{ id: "doc_2", title: "Order", detail: null, sha256 }] }));
  const corsac = standInDoor("corsac", process.env.LIBRARY_CORSAC_SECRET!, [
    holds,
    answers(doorOpen, (ask) => (ask.id === "doc_1" ? { state: "open" as const, url: "https://sign.test.invalid/sign/t" } : { state: "gone" as const })),
    answers(deliveryDecide, (ask) => (asked.push(ask), { allow: true, url: "https://sign.test.invalid/api/library/files/doc_2?grant=g", expiresAt: new Date(Date.now() + 60_000).toISOString() })),
  ]);
  const sechura = standInDoor("sechura", process.env.FILES_SECRET_SECHURA!, [holds, answers(doorEnded, (ask) => (asked.push(ask), { ended: 1 }))]);
  vi.stubGlobal("fetch", async (url: string | URL, init?: RequestInit) => {
    const at = new URL(String(url));
    if (at.host === "work.test.invalid") return sechura(at, init);
    return at.pathname === "/api/suite/call" ? corsac(at, init) : new Response(new Uint8Array(file), { headers: { "content-type": "application/pdf" } });
  });
});
afterEach(() => vi.unstubAllGlobals());

it("asks each app for the address and the clients it is let in for, and follows the way in it gives", async () => {
  expect(await heldIn("corsac", who)).toMatchObject({ state: "held", waiting: [{ id: "doc_1" }] });
  expect(await heldIn("sechura", who)).toMatchObject({ state: "held" });
  expect(asked[0]).toEqual({ email: "mona@santini.test", companyIds: ["cmp_1", "cmp_2"] });
  expect(await wayInto("corsac", who, "waiting", "doc_1")).toBe("https://sign.test.invalid/sign/t");
  expect(await wayInto("corsac", who, "waiting", "doc_9")).toBeNull();
});

it("asks support, forms and meetings under the secret each already shares, and names somebody asking something new", async () => {
  const empty = answers(doorHolds, () => ({ waiting: [], shared: [], asks: true }));
  const way = answers(doorOpen, (ask) => (asked.push(ask), { state: "open" as const, url: "https://support.test.invalid/chat/help" }));
  const doors = { "forms.test.invalid": standInDoor("pampas", process.env.FILES_SECRET_PAMPAS!, [empty]), "support.test.invalid": standInDoor("communications", process.env.FILES_SECRET_COMMUNICATIONS!, [empty, way]), "meet.test.invalid": standInDoor("recall", process.env.LIBRARY_ARCTIC_SECRET!, [empty]) };
  vi.stubGlobal("fetch", (url: string | URL, init?: RequestInit) => doors[new URL(String(url)).host as keyof typeof doors](new URL(String(url)), init));
  for (const app of ["pampas", "communications", "recall"] as const) expect(await heldIn(app, who)).toMatchObject({ state: "held", asks: true });
  const named = { ...who, as: [{ ...who.as[0]!, name: "Mona Santini" }] };
  expect(await wayInto("communications", named, "new", "new")).toContain("/chat/help");
  expect(asked.at(-1)).toEqual({ email: who.email, companyIds: ["cmp_1"], what: "new", id: "new", name: "Mona Santini" });
});

it("hands over a signed copy only as the bytes Corsac sealed, and only one Corsac lists as theirs", async () => {
  const { corsacLibraryFilePath } = await import("@codefox/shared/contracts/library-corsac.ts");
  vi.stubGlobal("fetch", ((inner) => async (url: string | URL, init?: RequestInit) => {
    const said = await inner(url, init);
    return String(url).includes("/api/suite/call") && said.headers.get("content-type")?.includes("json")
      ? new Response((await said.text()).replace("/api/library/files/doc_2", corsacLibraryFilePath("doc_2")), { status: said.status, headers: said.headers })
      : said;
  })(globalThis.fetch as (url: string | URL, init?: RequestInit) => Promise<Response>));
  const copy = await signedCopy(who, "doc_2");
  expect(Buffer.from(copy!.bytes).toString()).toBe(PDF.toString());
  expect(asked.at(-1)).toMatchObject({ delivery: { outsider: { email: "mona@santini.test", verified: true } } });
  expect(await signedCopy(who, "doc_1")).toBeNull();
  file = Buffer.from("%PDF-1.7 something else");
  expect(await signedCopy(who, "doc_2")).toBeNull();
});

it("says an app that is down is silent, and an older build is simply not there", async () => {
  vi.stubGlobal("fetch", async () => { throw new TypeError("fetch failed"); });
  expect(await heldIn("corsac", who)).toEqual({ state: "silent" });
  expect(await wayInto("corsac", who, "waiting", "doc_1")).toBeNull();
  await expect(tellEnded("sechura", { email: who.email, companyId: "cmp_1" })).rejects.toThrow("sechura did not take");
  vi.stubGlobal("fetch", standInDoor("corsac", process.env.LIBRARY_CORSAC_SECRET!, []));
  expect(await heldIn("corsac", who)).toEqual({ state: "off" });
});
