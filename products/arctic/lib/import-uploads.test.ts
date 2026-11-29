// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IMPORT_CHUNK_BYTES } from "./import/contract";
import {
  cancelUpload,
  clearFinishedUploads,
  enqueueUploads,
  getUploadsSnapshot,
  retryUpload,
  uploadsPending,
} from "./import-uploads";

const MB = 1024 * 1024;

/** A file of `size` bytes that does not allocate them: slice() only needs sizes here. */
function fileOf(size: number, name = "memo.m4a"): File {
  const f = new File([new Uint8Array(1)], name, { type: "audio/mp4" });
  Object.defineProperty(f, "size", { value: size });
  Object.defineProperty(f, "slice", {
    value: (start: number, end: number) => {
      const b = new Blob([new Uint8Array(1)]);
      Object.defineProperty(b, "size", { value: end - start });
      return b;
    },
  });
  return f;
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

function offsetOf(call: unknown[]): number {
  return Number(new URL(String(call[0]), "http://x").searchParams.get("offset"));
}

async function settle(id: string): Promise<void> {
  // Let the queue and any backoff timers run.
  for (let i = 0; i < 50; i++) {
    await vi.advanceTimersByTimeAsync(5_000);
    const p = getUploadsSnapshot().find((x) => x.meetingId === id);
    if (p && p.status !== "queued" && p.status !== "uploading") return;
  }
}

describe("import upload engine", () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockReset();
  });
  afterEach(() => {
    for (const p of getUploadsSnapshot()) cancelUpload(p.meetingId);
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("sends chunks in order with the right offsets and headers", async () => {
    const size = IMPORT_CHUNK_BYTES * 2 + 5 * MB;
    fetchMock.mockImplementation(async (url: string) => {
      const o = offsetOf([url]);
      return json(200, { receivedBytes: Math.min(o + IMPORT_CHUNK_BYTES, size), state: "uploading" });
    });
    enqueueUploads([{ meetingId: "m_a", file: fileOf(size) }]);
    await settle("m_a");

    const offsets = fetchMock.mock.calls.map(offsetOf);
    expect(offsets).toEqual([0, IMPORT_CHUNK_BYTES, IMPORT_CHUNK_BYTES * 2]);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/meetings/import/m_a/upload?offset=0");
    expect(init.method).toBe("PUT");
    expect(init.headers["Content-Type"]).toBe("application/octet-stream");
    expect((fetchMock.mock.calls[2][1].body as Blob).size).toBe(5 * MB);
    const p = getUploadsSnapshot().find((x) => x.meetingId === "m_a")!;
    expect(p.status).toBe("done");
    expect(p.sentBytes).toBe(size);
  });

  it("resumes from receivedBytes after a 409", async () => {
    const size = IMPORT_CHUNK_BYTES * 3;
    let first = true;
    fetchMock.mockImplementation(async (url: string) => {
      const o = offsetOf([url]);
      if (first) {
        first = false;
        // The server already holds one chunk from an earlier attempt.
        return json(409, { error: "Out of order.", receivedBytes: IMPORT_CHUNK_BYTES });
      }
      return json(200, { receivedBytes: Math.min(o + IMPORT_CHUNK_BYTES, size), state: "uploading" });
    });
    enqueueUploads([{ meetingId: "m_b", file: fileOf(size) }]);
    await settle("m_b");

    expect(fetchMock.mock.calls.map(offsetOf)).toEqual([0, IMPORT_CHUNK_BYTES, IMPORT_CHUNK_BYTES * 2]);
    expect(getUploadsSnapshot().find((x) => x.meetingId === "m_b")!.status).toBe("done");
  });

  it("retries a chunk after a network error and a 5xx, then succeeds", async () => {
    const size = 3 * MB;
    fetchMock
      .mockRejectedValueOnce(new TypeError("network"))
      .mockResolvedValueOnce(json(503, { error: "Busy." }))
      .mockResolvedValueOnce(json(200, { receivedBytes: size, state: "queued" }));
    enqueueUploads([{ meetingId: "m_c", file: fileOf(size) }]);
    await settle("m_c");

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock.mock.calls.map(offsetOf)).toEqual([0, 0, 0]);
    expect(getUploadsSnapshot().find((x) => x.meetingId === "m_c")!.status).toBe("done");
  });

  it("fails after three attempts, and a retry carries on", async () => {
    const size = 2 * MB;
    fetchMock.mockRejectedValue(new TypeError("network"));
    enqueueUploads([{ meetingId: "m_d", file: fileOf(size) }]);
    await settle("m_d");
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(getUploadsSnapshot().find((x) => x.meetingId === "m_d")!.status).toBe("failed");

    fetchMock.mockReset();
    fetchMock.mockResolvedValue(json(200, { receivedBytes: size, state: "queued" }));
    retryUpload("m_d");
    await settle("m_d");
    expect(getUploadsSnapshot().find((x) => x.meetingId === "m_d")!.status).toBe("done");
  });

  it("does not retry a 4xx refusal", async () => {
    fetchMock.mockResolvedValue(json(413, { error: "That file is too large." }));
    enqueueUploads([{ meetingId: "m_e", file: fileOf(MB) }]);
    await settle("m_e");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const p = getUploadsSnapshot().find((x) => x.meetingId === "m_e")!;
    expect(p.status).toBe("failed");
    expect(p.error).toBe("That file is too large.");
  });

  it("cancels a file that is going up and aborts its request", async () => {
    let signal: AbortSignal | undefined;
    fetchMock.mockImplementation(
      (_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          signal = init.signal ?? undefined;
          signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
        }),
    );
    enqueueUploads([{ meetingId: "m_f", file: fileOf(MB) }]);
    await vi.advanceTimersByTimeAsync(0);
    expect(getUploadsSnapshot().find((x) => x.meetingId === "m_f")!.status).toBe("uploading");

    cancelUpload("m_f");
    await vi.advanceTimersByTimeAsync(0);
    expect(signal?.aborted).toBe(true);
    expect(getUploadsSnapshot().find((x) => x.meetingId === "m_f")!.status).toBe("cancelled");
  });

  it("uploads one file at a time and warns on unload only while bytes are going up", async () => {
    const release: (() => void)[] = [];
    fetchMock.mockImplementation(
      () => new Promise((resolve) => release.push(() => resolve(json(200, { receivedBytes: MB, state: "queued" })))),
    );
    const before = new Event("beforeunload", { cancelable: true });
    enqueueUploads([
      { meetingId: "m_g", file: fileOf(MB, "one.mp3") },
      { meetingId: "m_h", file: fileOf(MB, "two.mp3") },
    ]);
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(getUploadsSnapshot().filter((p) => p.meetingId === "m_g" || p.meetingId === "m_h").map((p) => p.status)).toEqual([
      "uploading",
      "queued",
    ]);
    expect(uploadsPending()).toBe(true);
    window.dispatchEvent(before);
    expect(before.defaultPrevented).toBe(true);

    release.shift()!();
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    release.shift()!();
    await settle("m_h");

    expect(uploadsPending()).toBe(false);
    const after = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(after);
    expect(after.defaultPrevented).toBe(false);
    clearFinishedUploads();
    expect(getUploadsSnapshot().filter((p) => p.status === "done")).toEqual([]);
  });
});
