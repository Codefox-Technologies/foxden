import { describe, expect, it, vi } from "vitest";
import { Readable } from "node:stream";
import type { BlobStore } from "@/lib/files/store";
import { describePage, sendUnfurls, STALE_MS, type PageRow, type UnfurlJob } from "./unfurl";

const BASE = "https://library.example.com";
const config = { token: "xoxb-test", signingSecret: "s", baseUrl: BASE };
const now = new Date("2026-11-25T12:00:00Z");

const job = (ids: string[], over: Partial<UnfurlJob> = {}): UnfurlJob => ({
  eventId: "Ev1",
  channel: "C123",
  ts: "1700000000.000100",
  unfurlId: null,
  source: null,
  links: ids.map((pageId) => ({ url: `${BASE}/p/${pageId}`, pageId })),
  at: now.toISOString(),
  ...over,
});

function page(id: string, over: Omit<Partial<PageRow>, "space"> & { space?: Partial<PageRow["space"]> } = {}): PageRow {
  return {
    id,
    organisationId: "org_x",
    title: `Title ${id}`,
    kind: "doc",
    spaceName: "Handbook",
    createdAt: new Date("2026-01-01T00:00:00Z"),
    trashedAt: null,
    confidential: null,
    latest: { createdAt: new Date("2026-11-20T09:00:00Z"), markdown: "Body text.", blobHash: null, fileName: null, credentialFlagged: false, purgedAt: null },
    ...over,
    space: { visibility: "org", deletedAt: null, archivedAt: null, ...over.space },
  };
}

/** Every page the world holds, by id; an id not here is unknown. */
const WORLD: Record<string, PageRow> = {
  open: page("open"),
  private: page("private", { space: { visibility: "private" } }),
  admins: page("admins", { space: { visibility: "admins" } }),
  confidential: page("confidential", { confidential: true }),
  trashed: page("trashed", { trashedAt: new Date() }),
  archived: page("archived", { space: { archivedAt: new Date() } }),
  secret: page("secret", { latest: { createdAt: new Date(), markdown: "AKIA... the key", blobHash: null, fileName: null, credentialFlagged: true, purgedAt: null } }),
};

function deps(answer: { status?: number; body?: unknown } = {}) {
  const fetch = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => new Response(JSON.stringify(answer.body ?? { ok: true }), { status: answer.status ?? 200 }));
  const record = vi.fn(async (_rows: readonly PageRow[]) => {});
  const describe = vi.fn(async (row: PageRow) => (row.latest?.credentialFlagged ? null : (row.latest?.markdown ?? null)));
  return {
    fetch,
    record,
    deps: { config, now, fetch, record, describe, findPages: async (ids: readonly string[]) => ids.flatMap((id) => (WORLD[id] ? [WORLD[id]] : [])) },
  };
}

const sentUnfurls = (fetch: ReturnType<typeof deps>["fetch"]) => JSON.parse(new URLSearchParams(String(fetch.mock.calls[0]![1]!.body)).get("unfurls")!) as Record<string, { blocks: Array<Record<string, any>> }>;

describe("sending cards", () => {
  it("cards a company-wide page through chat.unfurl and records it by id", async () => {
    const d = deps();
    expect(await sendUnfurls(job(["open"]), d.deps)).toBe("sent");
    expect(String(d.fetch.mock.calls[0]![0])).toBe("https://slack.com/api/chat.unfurl");
    const unfurls = sentUnfurls(d.fetch);
    expect(Object.keys(unfurls)).toEqual([`${BASE}/p/open`]);
    expect(unfurls[`${BASE}/p/open`]!.blocks[0]!.text.text).toBe(`*<${BASE}/p/open|Title open>*\nBody text.`);
    expect(d.record).toHaveBeenCalledWith([WORLD.open]);
  });

  it.each(["private", "admins", "confidential", "trashed", "archived", "unknown"])("never calls Slack for a %s page", async (id) => {
    const d = deps();
    expect(await sendUnfurls(job([id]), d.deps)).toBe("none");
    expect(d.fetch).not.toHaveBeenCalled();
    expect(d.record).not.toHaveBeenCalled();
  });

  it("cards only the company-wide pages of a message that links several", async () => {
    const d = deps();
    expect(await sendUnfurls(job(["private", "open", "confidential"]), d.deps)).toBe("sent");
    expect(Object.keys(sentUnfurls(d.fetch))).toEqual([`${BASE}/p/open`]);
    expect(d.record).toHaveBeenCalledWith([WORLD.open]);
  });

  it("cards a page whose newest version holds a credential without its words", async () => {
    const d = deps();
    await sendUnfurls(job(["secret"]), d.deps);
    expect(JSON.stringify(sentUnfurls(d.fetch))).not.toContain("AKIA");
  });

  it("answers a composer's link by its unfurl id", async () => {
    const d = deps();
    await sendUnfurls(job(["open"], { channel: "COMPOSER", ts: "x", unfurlId: "U.1", source: "composer" }), d.deps);
    const body = new URLSearchParams(String(d.fetch.mock.calls[0]![1]!.body));
    expect(body.get("unfurl_id")).toBe("U.1");
    expect(body.has("channel")).toBe(false);
  });

  it("does nothing while the feature is off", async () => {
    const d = deps();
    expect(await sendUnfurls(job(["open"]), { ...d.deps, config: null })).toBe("off");
    expect(d.fetch).not.toHaveBeenCalled();
  });

  it("drops a job first tried long after the message", async () => {
    const d = deps();
    expect(await sendUnfurls(job(["open"], { at: new Date(now.getTime() - STALE_MS - 1).toISOString() }), d.deps)).toBe("stale");
    expect(d.fetch).not.toHaveBeenCalled();
  });

  it("throws for Slack's transient failures, so the queue tries again, and records nothing", async () => {
    const d = deps({ status: 503 });
    await expect(sendUnfurls(job(["open"]), d.deps)).rejects.toThrow(/retry/);
    expect(d.record).not.toHaveBeenCalled();
  });

  it("gives up quietly on a refusal retrying cannot change", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const d = deps({ body: { ok: false, error: "missing_scope", needed: "links:write" } });
    expect(await sendUnfurls(job(["open"]), d.deps)).toBe("refused");
    expect(d.record).not.toHaveBeenCalled();
    expect(String(warn.mock.calls[0]![0])).not.toContain("xoxb");
    warn.mockRestore();
  });
});

describe("a page's description", () => {
  const store = (html: string) => {
    const read = vi.fn(async () => Readable.from([Buffer.from(html)]));
    return { read, store: () => ({ read }) as unknown as BlobStore };
  };
  const v = (over: Partial<NonNullable<PageRow["latest"]>>) => ({ createdAt: new Date(), markdown: null, blobHash: null, fileName: null, credentialFlagged: false, purgedAt: null, ...over });

  it("is a doc's first words, and none where a credential was found", async () => {
    const s = store("");
    expect(await describePage(page("d", { latest: v({ markdown: "# T\n\nPlain words here." }) }), s.store)).toBe("Plain words here.");
    expect(await describePage(page("d", { latest: v({ markdown: "token: AKIA", credentialFlagged: true }) }), s.store)).toBeNull();
  });
  it("is an artifact's meta description, read from the head of its HTML only", async () => {
    const s = store('<head><meta name="description" content="A pricing calculator"></head>');
    expect(await describePage(page("a", { kind: "artifact", latest: v({ blobHash: "a".repeat(64) }) }), s.store)).toBe("A pricing calculator");
    expect(s.read).toHaveBeenCalledWith("a".repeat(64), { start: 0, end: 64 * 1024 - 1 });
  });
  it("is a file's name and type, and none once its version was purged", async () => {
    const s = store("");
    expect(await describePage(page("f", { kind: "file", latest: v({ fileName: "deck.pdf" }) }), s.store)).toBe("deck.pdf (PDF)");
    expect(await describePage(page("f", { kind: "file", latest: v({ fileName: "deck.pdf", purgedAt: new Date() }) }), s.store)).toBeNull();
  });
});
