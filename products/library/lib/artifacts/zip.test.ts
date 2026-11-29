import { randomBytes } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { packArtifact, unpackArtifact, type FolderFile } from "./zip";

const LIMITS = { maxBytes: 50 * 1024 * 1024, maxFiles: 500 };

async function collect(stream: AsyncIterable<Uint8Array>): Promise<Buffer> {
  const parts: Buffer[] = [];
  for await (const chunk of stream) parts.push(Buffer.from(chunk));
  return Buffer.concat(parts);
}

interface Seen {
  opened: string[];
  closed: string[];
  order: string[];
}
const nothingSeen = (): Seen => ({ opened: [], closed: [], order: [] });

/** A file in chunks as a store reads one (64 KB), saying when it was opened and when it was closed. */
function file(path: string, bytes: Buffer, seen: Seen): FolderFile {
  return {
    path,
    bytes: async function* () {
      seen.opened.push(path);
      seen.order.push(`open ${path}`);
      try {
        for (let at = 0; at < Math.max(1, bytes.length); at += 64 * 1024) yield bytes.subarray(at, at + 64 * 1024);
      } finally {
        seen.closed.push(path);
        seen.order.push(`close ${path}`);
      }
    },
  };
}

describe("packArtifact", () => {
  it("gives back, through unpackArtifact, the paths and bytes it was given", async () => {
    const seen = nothingSeen();
    const html = Buffer.from("<!doctype html><h1>Hello</h1><script src=\"js/app.js\"></script>");
    const files: Array<[string, Buffer]> = [
      ["js/app.js", Buffer.from("console.log('hello');\n".repeat(400))],
      ["media/film.mp4", randomBytes(700 * 1024)],
      ["média/ünï code.png", randomBytes(5000)],
      ["empty.css", Buffer.alloc(0)],
    ];
    const zip = packArtifact([file("index.html", html, seen), ...files.map(([p, b]) => file(p, b, seen))]);
    // With nobody reading, it goes as far as the film and no further: the files after it are not opened.
    await vi.waitFor(() => expect(seen.opened).toContain("media/film.mp4"), { timeout: 10_000 });
    await new Promise((r) => setTimeout(r, 50));
    expect(seen.opened).toEqual(["index.html", "js/app.js", "media/film.mp4"]);
    const bytes = await collect(zip);
    // In order, and one at a time: each was closed before the next was opened.
    expect(seen.opened).toEqual(["index.html", ...files.map(([p]) => p)]);
    expect(seen.order).toEqual(seen.opened.flatMap((p) => [`open ${p}`, `close ${p}`]));

    const back = await unpackArtifact(bytes, LIMITS);
    if ("ok" in back) throw new Error(back.message);
    expect(back.html).toBe(html.toString("utf8"));
    expect(back.files.map((f) => f.path).sort()).toEqual(files.map(([p]) => p).sort());
    for (const [p, b] of files) expect(back.files.find((f) => f.path === p)!.bytes.equals(b), p).toBe(true);
    // Text is deflated, a film only stored: the zip is the film's size and a little more.
    expect(bytes.length).toBeLessThan(700 * 1024 + 5000 + 4096);
  });

  it("fails its reader when a file cannot be read, and leaves nothing open", async () => {
    const seen = nothingSeen();
    const broken: FolderFile = {
      path: "gone.png",
      bytes: async function* () {
        yield Buffer.from("half");
        throw new Error("the store lost it");
      },
    };
    const zip = packArtifact([file("index.html", Buffer.from("<p>hi</p>"), seen), broken, file("after.js", Buffer.from("1"), seen)]);
    await expect(collect(zip)).rejects.toThrow("the store lost it");
    expect(seen.opened).toEqual(["index.html"]);
    expect(seen.closed).toEqual(["index.html"]);
  });

  it("fails its reader when a large file is lost part-way, however slowly it is read", async () => {
    const lost: FolderFile = {
      path: "film.mp4",
      bytes: async function* () {
        for (let i = 0; i < 200; i++) yield randomBytes(64 * 1024);
        throw new Error("the store lost it");
      },
    };
    for (const pause of [0, 2]) {
      const zip = packArtifact([lost]);
      const read = (async () => {
        for await (const _chunk of zip) if (pause) await new Promise((r) => setTimeout(r, pause));
      })();
      await expect(read, `a reader pausing ${pause} ms`).rejects.toThrow("the store lost it");
    }
  });

  it("closes the file it was reading when its reader leaves early", async () => {
    const seen = nothingSeen();
    const endless: FolderFile = {
      path: "film.mp4",
      bytes: async function* () {
        seen.opened.push("film.mp4");
        try {
          for (;;) yield randomBytes(64 * 1024);
        } finally {
          seen.closed.push("film.mp4");
        }
      },
    };
    const zip = packArtifact([endless, file("never.js", Buffer.from("1"), seen)]);
    let read = 0;
    for await (const chunk of zip) {
      read += chunk.length;
      if (read > 256 * 1024) break;
    }
    await vi.waitFor(() => expect(seen.closed).toEqual(["film.mp4"]), { timeout: 10_000 });
    expect(seen.opened).toEqual(["film.mp4"]);
  });
});
