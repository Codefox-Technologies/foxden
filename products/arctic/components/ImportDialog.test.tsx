// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ImportSourcesState, ImportSummary, ListImportsResponse } from "@/lib/import/contract";
import { ImportDialog } from "./ImportDialog";
import { getUploadsSnapshot, cancelUpload } from "@/lib/import-uploads";

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const SOURCES: ImportSourcesState = {
  upload: { maxBytes: 5 * 1024 ** 3, chunkBytes: 8 * 1024 ** 2, maxDurationSec: 18_000 },
  drive: { configured: true, connected: false, connectUrl: "/api/meetings/import/drive/connect" },
  link: { available: true, hostedVideo: false },
};

function summary(over: Partial<ImportSummary> = {}): ImportSummary {
  return {
    meetingId: "m_one",
    title: "Standup notes",
    kind: "upload",
    state: "uploading",
    name: "standup.mp3",
    sizeBytes: 5,
    startedAt: "2026-11-20T10:00:00.000Z",
    requestedAt: "2026-11-27T10:00:00.000Z",
    updatedAt: "2026-11-27T10:00:00.000Z",
    ...over,
  };
}

/** fetch routed by method and path, recording what the dialog sent. */
function mockServer(opts: { sources?: ImportSourcesState; imports?: ImportSummary[]; created?: ImportSummary[] } = {}) {
  const sent: { method: string; path: string; body?: unknown }[] = [];
  const list: ListImportsResponse = { sources: opts.sources ?? SOURCES, imports: opts.imports ?? [] };
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : init?.body;
    sent.push({ method, path, body });
    if (method === "GET" && path === "/api/meetings/import") return json(200, list);
    if (method === "POST" && path === "/api/meetings/import") {
      return json(200, { created: opts.created ?? [], existing: [], rejected: [] });
    }
    if (method === "POST" && path === "/api/meetings/import/resolve") {
      return json(200, {
        items: [
          {
            key: "drive:f1",
            kind: "drive",
            name: "Kickoff.m4a",
            sizeBytes: 2048,
            durationSec: 600,
            createdAt: "2026-10-01T09:00:00.000Z",
            sourceUrl: "https://drive.google.com/file/d/f1",
            input: { kind: "drive", fileId: "f1" },
            container: "Meetings",
          },
          {
            key: "drive:f2",
            kind: "drive",
            name: "Old call.m4a",
            sourceUrl: "https://drive.google.com/file/d/f2",
            input: { kind: "drive", fileId: "f2" },
            existingMeetingId: "m_old",
          },
        ],
        errors: [{ url: "https://bad.example/x", error: "Not a Drive link." }],
        truncated: true,
      });
    }
    if (method === "PUT" && path.includes("/upload?offset=")) return json(200, { receivedBytes: 5, state: "queued" });
    return json(404, { error: "unexpected " + method + " " + path });
  });
  vi.stubGlobal("fetch", fetchMock);
  return { sent, fetchMock };
}

function renderDialog(props: Partial<React.ComponentProps<typeof ImportDialog>> = {}) {
  return render(
    <ImportDialog onClose={() => {}} onImported={() => {}} onOpenMeeting={() => {}} authConfigured={false} orgLabel="Acme" {...props} />,
  );
}

describe("ImportDialog", () => {
  beforeEach(() => {
    vi.stubGlobal("matchMedia", (q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} }));
  });
  afterEach(() => {
    for (const p of getUploadsSnapshot()) cancelUpload(p.meetingId);
    cleanup();
    vi.unstubAllGlobals();
  });

  it("shows the four ways in", async () => {
    mockServer();
    renderDialog();
    const tabs = screen.getAllByRole("tab").map((t) => t.textContent);
    expect(tabs).toEqual(["Upload", "Google Drive", "Link", "Record"]);
    expect(screen.getByText("Import recordings", { selector: "h2, [id]" })).toBeTruthy();
    await screen.findAllByRole("tab");
  });

  it("offers Connect when Drive is not connected, and says so when the server has no Google", async () => {
    mockServer();
    const first = renderDialog({ initialTab: "drive" });
    const connect = await screen.findByRole("link", { name: "Connect Google Drive" });
    expect(connect.getAttribute("href")).toBe("/api/meetings/import/drive/connect");
    expect(screen.getByText("Arctic reads only the files you import.")).toBeTruthy();
    first.unmount();

    mockServer({ sources: { ...SOURCES, drive: { ...SOURCES.drive, configured: false } } });
    renderDialog({ initialTab: "drive" });
    expect(await screen.findByText("Google is not set up on this server")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Connect Google Drive" })).toBeNull();
  });

  it("lists the links' recordings when Drive is connected, and leaves out the ones already imported", async () => {
    const { sent } = mockServer({
      sources: { ...SOURCES, drive: { ...SOURCES.drive, connected: true, email: "ana@example.com" } },
    });
    renderDialog({ initialTab: "drive" });
    expect(await screen.findByText("ana@example.com")).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Paste links to Drive files or folders, one per line"), {
      target: { value: "https://drive.google.com/drive/folders/abc\nhttps://bad.example/x" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Find recordings" }));

    const kickoff = (await screen.findByRole("checkbox", { name: /Kickoff\.m4a/ })) as HTMLInputElement;
    expect(sent.find((s) => s.path.endsWith("/resolve"))?.body).toEqual({
      urls: ["https://drive.google.com/drive/folders/abc", "https://bad.example/x"],
    });
    expect(kickoff.checked).toBe(true);
    const old = screen.getByRole("checkbox", { name: /Old call\.m4a/ }) as HTMLInputElement;
    expect(old.disabled).toBe(true);
    expect(old.checked).toBe(false);
    expect(screen.getByText("Imported")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open Old call.m4a" })).toBeTruthy();
    expect(screen.getByText(/Not a Drive link\./)).toBeTruthy();
    expect(screen.getByText(/Only the first 200 are listed/)).toBeTruthy();
    expect(screen.getByText("1 of 1 selected")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Import 1 recording" })).toBeTruthy();
  });

  it("creates the imports, then uploads each file, then lists them with their progress", async () => {
    const { sent } = mockServer({ created: [summary()] });
    const onImported = vi.fn();
    const { container } = renderDialog({ onImported });

    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File(["12345"], "standup.mp3", { type: "audio/mpeg", lastModified: Date.UTC(2026, 10, 20, 10) });
    fireEvent.change(input, { target: { files: [file] } });

    const submit = await screen.findByRole("button", { name: "Import 1 recording" });
    fireEvent.click(submit);

    await waitFor(() => expect(onImported).toHaveBeenCalledWith(["m_one"]));
    const create = sent.find((s) => s.method === "POST" && s.path === "/api/meetings/import");
    expect(create?.body).toEqual({
      items: [{ kind: "upload", name: "standup.mp3", sizeBytes: 5, mimeType: "audio/mpeg", lastModified: "2026-11-20T10:00:00.000Z" }],
    });

    await waitFor(() => expect(sent.some((s) => s.method === "PUT" && s.path === "/api/meetings/import/m_one/upload?offset=0")).toBe(true));

    const progress = screen.getByRole("region", { name: "Import progress" });
    expect(within(progress).getByText("Standup notes")).toBeTruthy();
    expect(within(progress).getByRole("link", { name: "Open Standup notes" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Done" })).toBeTruthy();
  });

  it("sends the people in the meeting as attendees, and keeps only email addresses", async () => {
    // jsdom has neither; the token field's suggestion list measures and scrolls.
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    Element.prototype.scrollIntoView = () => {};
    const { sent } = mockServer({ created: [summary()] });
    const { container } = renderDialog({ onImported: vi.fn() });
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [new File(["12345"], "standup.mp3", { type: "audio/mpeg", lastModified: Date.UTC(2026, 10, 20, 10) })] } });

    const people = await screen.findByRole("combobox", { name: /People in this meeting/ });
    fireEvent.change(people, { target: { value: "not an email" } });
    fireEvent.keyDown(people, { key: "Enter" });
    expect(await screen.findByText(/is not an email address/)).toBeTruthy();
    fireEvent.change(people, { target: { value: "ada@client.com" } });
    fireEvent.keyDown(people, { key: "Enter" });
    expect(await screen.findByText("ada@client.com")).toBeTruthy();

    fireEvent.click(await screen.findByRole("button", { name: "Import 1 recording" }));
    await waitFor(() => expect(sent.some((s) => s.method === "POST" && s.path === "/api/meetings/import")).toBe(true));
    const create = sent.find((s) => s.method === "POST" && s.path === "/api/meetings/import");
    expect((create?.body as { attendees?: string[] }).attendees).toEqual(["ada@client.com"]);
  });

  it("shows recent imports above the tabs, open while one is going", async () => {
    mockServer({ imports: [summary({ state: "transcribing", title: "Board call" })] });
    renderDialog();
    expect(await screen.findByText("Board call")).toBeTruthy();
    expect(screen.getByText("Transcribing")).toBeTruthy();
  });
});
