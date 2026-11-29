import { describe, expect, it, vi } from "vitest";
import type { pinnedGet } from "@codefox/shared/net/outbound.ts";
import { fetchSourceUrl } from "./source-url";

/**
 * `foxden_upload_file`'s `source_url` (`source-url.ts`): each attack is one
 * test. DNS and the pinned GET are injected, so nothing here reaches the
 * network; the guard itself is the suite's (`@codefox/shared/net/outbound.ts`).
 */

const PUBLIC = async () => [{ address: "93.184.216.34", family: 4 }];
const ok = (body: Buffer, headers: Record<string, string> = {}) =>
  vi.fn(async () => ({ status: 200, headers, body })) as unknown as typeof pinnedGet & ReturnType<typeof vi.fn>;

describe("source_url", () => {
  it("fetches a public https file, dialling the vetted address with a cap of one byte over the limit", async () => {
    const get = ok(Buffer.from("hello"), { "content-type": "text/plain" });
    const res = await fetchSourceUrl("https://files.example.com/a/report%20one.txt", 100, { lookup: PUBLIC, get });
    expect(res).toMatchObject({ ok: true, fileName: "report one.txt", contentType: "text/plain" });
    const args = (get as unknown as { mock: { calls: Array<[{ address: string; maxBytes: number; refuseRedirects?: unknown }]> } }).mock.calls[0]![0];
    expect(args.address).toBe("93.184.216.34");
    expect(args.maxBytes).toBe(101);
    expect(args.refuseRedirects).toBeTypeOf("function");
  });

  it("refuses the cloud metadata address as a literal", async () => {
    const get = ok(Buffer.from("secret"));
    const res = await fetchSourceUrl("https://169.254.169.254/latest/meta-data/iam/", 100, { lookup: PUBLIC, get });
    expect(res).toMatchObject({ ok: false, code: "blocked" });
    expect(get).not.toHaveBeenCalled();
  });

  it("refuses a public-looking name that resolves to the metadata address (or any private one)", async () => {
    for (const address of ["169.254.169.254", "10.0.0.5", "127.0.0.1", "::1", "fd00::1"]) {
      const get = ok(Buffer.from("secret"));
      const res = await fetchSourceUrl("https://rebind.example.com/x", 100, { lookup: async () => [{ address, family: address.includes(":") ? 6 : 4 }], get });
      expect(res).toMatchObject({ ok: false, code: "blocked" });
      expect(get).not.toHaveBeenCalled();
    }
  });

  it("refuses a name with one private address among public ones", async () => {
    const get = ok(Buffer.from("x"));
    const lookup = async () => [
      { address: "93.184.216.34", family: 4 },
      { address: "169.254.169.254", family: 4 },
    ];
    expect(await fetchSourceUrl("https://mixed.example.com/x", 100, { lookup, get })).toMatchObject({ ok: false, code: "blocked" });
    expect(get).not.toHaveBeenCalled();
  });

  it("refuses plain http, localhost, internal names and credentials in the URL", async () => {
    const get = ok(Buffer.from("x"));
    for (const url of ["http://files.example.com/x", "https://localhost/x", "https://db.internal/x", "https://intranet/x", "https://u:p@files.example.com/x", "file:///etc/passwd", "not a url"]) {
      expect((await fetchSourceUrl(url, 100, { lookup: PUBLIC, get })).ok).toBe(false);
    }
    expect(get).not.toHaveBeenCalled();
  });

  it("refuses an oversized stream: the pinned GET is cut at limit + 1 and that is a refusal, not a short file", async () => {
    const get = ok(Buffer.alloc(101));
    const res = await fetchSourceUrl("https://files.example.com/big.bin", 100, { lookup: PUBLIC, get });
    expect(res).toMatchObject({ ok: false, code: "too_large" });
  });

  it("keeps a file of exactly the limit", async () => {
    const res = await fetchSourceUrl("https://files.example.com/x.bin", 100, { lookup: PUBLIC, get: ok(Buffer.alloc(100)) });
    expect(res.ok).toBe(true);
  });

  it("refuses a redirect rather than following it to an address that never passed the guard", async () => {
    const get = vi.fn(async (args: { refuseRedirects?: () => Error }) => {
      throw args.refuseRedirects!();
    }) as unknown as typeof pinnedGet;
    expect(await fetchSourceUrl("https://files.example.com/x", 100, { lookup: PUBLIC, get })).toMatchObject({ ok: false, code: "redirect" });
  });

  it("refuses a non-2xx answer and never echoes what came back", async () => {
    const get = vi.fn(async () => ({ status: 403, headers: {}, body: Buffer.from("<secret page>") })) as unknown as typeof pinnedGet;
    const res = await fetchSourceUrl("https://files.example.com/x", 100, { lookup: PUBLIC, get });
    expect(res).toMatchObject({ ok: false, code: "http" });
    expect(JSON.stringify(res)).not.toContain("secret");
  });
});
