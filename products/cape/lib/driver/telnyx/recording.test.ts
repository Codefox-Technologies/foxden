import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { startFakeTelnyx, type FakeTelnyx } from "@/lib/test/fake-telnyx";
import { TX } from "@/lib/test/telnyx-fixtures";
import { telnyxApi } from "./api";
import { telnyxRecordingDownload } from "./recording";

/**
 * The Telnyx recording download (slice 2, G4; DY B1) against the loopback fake of the REST API. Its answers are what the
 * import acts on: a 404 with no fault is "not ready", so the segment stays pending; a status with a fault fails it, by that
 * fault (slice 2 runs an expired link, a spent budget and a 401 through a whole call and import).
 */
const T = `/v2/texml/Accounts/${TX.account}`;
let fake: FakeTelnyx;
beforeAll(async () => { fake = await startFakeTelnyx(); });
afterAll(async () => { await fake.close(); });
beforeEach(() => { fake.reset(); });

const api = () => telnyxApi({ apiKey: "cape-unit-test-telnyx-key", base: fake.url });
const media = (body: Buffer) => { const asked: string[] = []; return { asked, transport: async (url: string) => { asked.push(url); return { status: 200, body }; } }; };
const recording = { scope: TX.account, id: TX.recording };
const notReady = { status: 404, body: Buffer.alloc(0) };

describe("the recording download (G4: URLs expire, so each pass asks afresh)", () => {
  const dl = (transport = media(Buffer.from("x")).transport) => telnyxRecordingDownload(api(), TX.account, transport);
  it("not found yet, or not completed yet, is 'not ready' (404), never a failure", async () => {
    expect((await dl()({ scope: TX.account, id: TX.recording }, 1)).status).toBe(404);
    fake.on("GET", /Recordings\/.*\.json$/, () => ({ json: { status: "in-progress", media_url: "https://media.test.invalid/a.wav" } }));
    expect((await dl()({ scope: TX.account, id: TX.recording }, 1)).status).toBe(404);
  });
  it("refuses a media URL that is not https, and another account's recording", async () => {
    fake.on("GET", /Recordings\/.*\.json$/, () => ({ json: { status: "completed", media_url: "http://media.test.invalid/a.wav" } }));
    await expect(dl()({ scope: TX.account, id: TX.recording }, 1)).rejects.toThrow("recording_media_url_refused");
    await expect(dl()({ scope: "0c5f1e2a-7d3b-4c8e-9a16-5b2f4e8d7c01", id: TX.recording }, 1)).rejects.toThrow("recording_account_mismatch");
  });
});

// DY B1: the media host is a third party answering a pre-signed URL. A 403 (expired link), 404/410 or 5xx is retried on
// a later pass with a URL the API issues afresh, with backoff, and fails only once the budget is spent.
describe("the recording download retries a refused media link with a fresh URL (DY B1)", () => {
  beforeEach(() => {
    let issued = 0;
    fake.on("GET", new RegExp(`^${T}/Recordings/${TX.recording}\\.json$`), () => ({ json: { sid: TX.recording, status: "completed", channels: 1,
      media_url: `https://media.test.invalid/rec.wav?X-Amz-Signature=${++issued}` } }));
  });
  const scripted = (statuses: number[]) => {
    const asked: string[] = [];
    return { asked, transport: async (url: string) => { asked.push(url); const status = statuses[asked.length - 1] ?? 200;
      return { status, body: Buffer.from("<Error><Code>AccessDenied</Code></Error>") }; } };
  };

  it.each([[403], [404], [410], [500], [503]])("a media host that keeps answering %i is not ready until the attempt budget is spent, then fails with a fault that says so", async status => {
    const m = scripted([status, status, status]);
    const download = telnyxRecordingDownload(api(), TX.account, m.transport, { attempts: 3, backoffMs: 0 });
    expect(await download(recording, 1)).toEqual(notReady);
    expect(await download(recording, 1)).toEqual(notReady);
    expect(await download(recording, 1)).toMatchObject({ status, fault: `media_http_${status}_after_3_attempts` });
    expect(new Set(m.asked).size).toBe(3);
  });

  it("backs off between attempts: a pass inside the wait asks neither the API nor the media host", async () => {
    const m = scripted([403]);
    const download = telnyxRecordingDownload(api(), TX.account, m.transport, { attempts: 3, backoffMs: 60_000 });
    expect(await download(recording, 1)).toEqual(notReady);
    const asked = fake.requests.length;
    expect(await download(recording, 1)).toEqual(notReady);
    expect(fake.requests.length).toBe(asked);
    expect(m.asked).toHaveLength(1);
  });
});
