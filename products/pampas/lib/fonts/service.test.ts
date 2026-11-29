import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  selected: [] as Array<Record<string, unknown>>,
  inserted: [] as Array<Record<string, unknown>>,
  audits: [] as Array<Record<string, unknown>>,
  puts: [] as Array<{ key: string; bytes: Buffer }>,
  deletes: [] as string[],
}));

vi.mock("@/lib/db/client", () => {
  const db = {
    select: vi.fn(() => {
      const query = {
        from: vi.fn(() => query),
        where: vi.fn(() => query),
        limit: vi.fn(async () => state.selected.slice(0, 1)),
        orderBy: vi.fn(async () => state.selected),
      };
      return query;
    }),
    transaction: vi.fn(async (callback: (tx: unknown) => Promise<unknown>) => callback({
      insert: vi.fn(() => ({
        values: vi.fn((value: Record<string, unknown>) => ({
          onConflictDoUpdate: vi.fn(() => ({
            returning: vi.fn(async () => {
              state.inserted.push(value);
              return [{ id: value.id }];
            }),
          })),
        })),
      })),
      delete: vi.fn(() => {
        const query = {
          where: vi.fn(() => query),
          returning: vi.fn(async () => state.selected.length > 0
            ? [{ id: state.selected[0].id }]
            : []),
        };
        return query;
      }),
    })),
  };
  return { db };
});

vi.mock("@/lib/storage", () => ({
  putObject: vi.fn(async (key: string, bytes: Buffer) => {
    state.puts.push({ key, bytes });
  }),
  deleteObject: vi.fn(async (key: string) => {
    state.deletes.push(key);
  }),
}));

vi.mock("@/lib/audit/write", () => ({
  writeAudit: vi.fn(async (_tx: unknown, event: Record<string, unknown>) => {
    state.audits.push(event);
  }),
}));

import { installFont, removeFont } from "./service";

const weights = [400, 500, 600, 700] as const;

function cssFor(origin = "https://fonts.gstatic.com"): string {
  return weights.map((weight) => `
    @font-face {
      font-family: 'Sora';
      font-style: normal;
      font-weight: ${weight};
      src: url(${origin}/s/sora/v1/${weight}.woff2) format('woff2');
    }
  `).join("\n");
}

function successfulFetch() {
  return vi.fn(async (input: string | URL | Request) => {
    const url = String(input);
    if (url.startsWith("https://fonts.googleapis.com/")) {
      return new Response(cssFor(), { status: 200 });
    }
    const weight = Number(url.match(/(400|500|600|700)\.woff2$/)?.[1]);
    return new Response(Buffer.from(`wOF2-${weight}`), { status: 200 });
  }) as unknown as typeof fetch;
}

describe("font service", () => {
  beforeEach(() => {
    state.selected.length = 0;
    state.inserted.length = 0;
    state.audits.length = 0;
    state.puts.length = 0;
    state.deletes.length = 0;
  });

  it("rejects an unknown catalog id without fetching or writing", async () => {
    const fetchImpl = successfulFetch();

    await expect(installFont("not-in-the-catalog", "usr_admin", fetchImpl))
      .resolves.toEqual({ error: "font_unknown" });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(state.puts).toEqual([]);
    expect(state.inserted).toEqual([]);
  });

  it("downloads all fixed weights from the two allowed hosts, stores them, upserts the row, and audits", async () => {
    const fetchImpl = successfulFetch();

    await expect(installFont("sora", "usr_admin", fetchImpl))
      .resolves.toEqual({ family: "Sora" });

    expect(fetchImpl).toHaveBeenCalledTimes(5);
    const cssCall = vi.mocked(fetchImpl).mock.calls[0];
    expect(String(cssCall[0])).toMatch(/^https:\/\/fonts\.googleapis\.com\/css2\?/);
    expect(new Headers(cssCall[1]?.headers).get("user-agent")).toMatch(/Mozilla\/5\.0/);

    expect(state.puts).toHaveLength(4);
    expect(state.puts.map(({ key }) => key)).toEqual(weights.map((weight) =>
      expect.stringMatching(new RegExp(`^fonts/fnt_[0-9A-Za-z]{16}/${weight}\\.woff2$`)),
    ));
    expect(state.inserted).toHaveLength(1);
    expect(state.inserted[0]).toMatchObject({
      id: expect.stringMatching(/^fnt_[0-9A-Za-z]{16}$/),
      family: "Sora",
      weights: [400, 500, 600, 700],
      license: "OFL",
      downloadedBy: "usr_admin",
      files: state.puts.map(({ key }, index) => ({ weight: weights[index], file: key })),
    });
    expect(state.audits).toEqual([expect.objectContaining({
      actor: { type: "user", id: "usr_admin" },
      action: "font.install",
      targetType: "instance_font",
      targetId: state.inserted[0].id,
      meta: { family: "Sora" },
    })]);
  });

  it("refuses the whole stylesheet when any parsed src URL is off the gstatic origin", async () => {
    const fetchImpl = vi.fn(async () => new Response(
      `${cssFor()}\n@font-face { font-family: 'Sora'; font-style: normal; font-weight: 400; src: url(https://fonts.gstatic.com/s/sora/400.woff2), url(https://evil.example/font.woff2); }`,
      { status: 200 },
    )) as unknown as typeof fetch;

    await expect(installFont("sora", "usr_admin", fetchImpl))
      .resolves.toEqual({ error: "font_fetch_failed" });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(state.puts).toEqual([]);
    expect(state.inserted).toEqual([]);
  });

  it("refuses an off-origin redirect response with redirect following disabled and zero writes", async () => {
    const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      expect(init?.redirect).toBe("error");
      const url = String(input);
      const response = url.startsWith("https://fonts.googleapis.com/")
        ? new Response(cssFor(), { status: 200 })
        : new Response(Buffer.from("font"), { status: 200 });
      Object.defineProperty(response, "url", {
        value: url.startsWith("https://fonts.googleapis.com/")
          ? url
          : "https://evil.example/redirected-font.woff2",
      });
      return response;
    }) as unknown as typeof fetch;

    await expect(installFont("sora", "usr_admin", fetchImpl))
      .resolves.toEqual({ error: "font_fetch_failed" });
    expect(fetchImpl).toHaveBeenCalledTimes(5);
    expect(state.puts).toEqual([]);
    expect(state.inserted).toEqual([]);
  });

  it("does not store files or create a partial row when a weight fetch fails", async () => {
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.startsWith("https://fonts.googleapis.com/")) {
        return new Response(cssFor(), { status: 200 });
      }
      return new Response(Buffer.from("font"), { status: url.endsWith("600.woff2") ? 503 : 200 });
    }) as unknown as typeof fetch;

    await expect(installFont("sora", "usr_admin", fetchImpl))
      .resolves.toEqual({ error: "font_fetch_failed" });
    expect(state.puts).toEqual([]);
    expect(state.inserted).toEqual([]);
  });

  it("removes every stored file and audits the deleted font row", async () => {
    state.selected.push({
      id: "fnt_abcdefghijklmnop",
      family: "Sora",
      weights: [400, 700],
      files: [
        { weight: 400, file: "fonts/fnt_abcdefghijklmnop/400.woff2" },
        { weight: 700, file: "fonts/fnt_abcdefghijklmnop/700.woff2" },
      ],
    });

    await expect(removeFont("fnt_abcdefghijklmnop", "usr_admin"))
      .resolves.toEqual({ family: "Sora" });
    expect(state.deletes).toEqual([
      "fonts/fnt_abcdefghijklmnop/400.woff2",
      "fonts/fnt_abcdefghijklmnop/700.woff2",
    ]);
    expect(state.audits).toEqual([expect.objectContaining({
      actor: { type: "user", id: "usr_admin" },
      action: "font.remove",
      targetType: "instance_font",
      targetId: "fnt_abcdefghijklmnop",
      meta: { family: "Sora" },
    })]);
  });
});
