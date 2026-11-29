// @vitest-environment jsdom

import { act } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { validateDefinition, type FormDefinition } from "@codefoxai/pampas-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Toaster } from "@/packages/brand/react/Toaster";
import { ActionsEditor } from "../logic/ActionsEditor";
import { Builder, type BuilderInitial } from "./Builder";

const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** The toolbar's save state (the library's SyncState): "Saved", "Saved 11:43" once this visit saved, or what went wrong. */
function saveState(): string {
  return document.querySelector(".fx-sync-state")?.textContent ?? "";
}

function fixture(): FormDefinition {
  const result = validateDefinition({
    schemaVersion: 1,
    pages: [{ id: "page_one", title: "First page" }, { id: "page_two", title: "Second page" }],
    fields: [
      {
        id: "email_field",
        key: "email_address",
        type: "email",
        label: "Email address",
        pageId: "page_one",
      },
    ],
    logic: [],
    variables: [],
    hiddenFields: [],
    screens: { thankYou: { title: "Thank you" } },
  });
  if (!result.ok) throw new Error(JSON.stringify(result.issues));
  return result.definition;
}

function initial(): BuilderInitial {
  return {
    definition: fixture(),
    revision: 4,
    status: "draft",
    keysLocked: false,
    publishedVersionNumber: null,
  };
}

function response(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: vi.fn().mockResolvedValue(body),
  } as unknown as Response;
}

async function advanceAutosave(milliseconds = 1_000) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(milliseconds);
  });
}

describe("Builder", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response(200, { revision: 5 })));
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("validates, confirms, and refreshes the snapshot when publishing", async () => {
    const fetchMock = vi.mocked(fetch);
    const refreshed = { ...initial(), status: "published", publishedVersionNumber: 1 };
    fetchMock
      .mockResolvedValueOnce(response(200, {
        ok: true,
        diff: {
          fieldsAdded: [], fieldsRemoved: [], fieldsRetyped: [], requiredToggled: [],
          optionsAdded: [], optionsRemoved: [], rulesAdded: 0, rulesRemoved: 0,
        },
        draftsInFlight: 0,
        nextVersion: 1,
        warnings: ["privacy_url_missing"],
      }))
      .mockResolvedValueOnce(response(200, { versionId: "version_1", number: 1 }))
      .mockResolvedValueOnce(response(200, refreshed));
    render(<><Builder formId="form_1" aiConfigured formName="Customer survey" initial={initial()} /><Toaster /></>);

    fireEvent.click(screen.getByRole("button", { name: "Publish" }));
    expect(await screen.findByRole("heading", { name: "Publish v1" })).toBeTruthy();
    expect(screen.getByText("This is the first published version.")).toBeTruthy();
    expect(screen.getByText(/has no\s+privacy policy link/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Confirm v1" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Confirm v1" }));

    expect((await screen.findByText("Published v1")).closest(".fx-toast-success")).toBeTruthy();
    // The shell's status and Versions badge re-read the layout.
    expect(refresh).toHaveBeenCalled();
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      "/api/admin/forms/form_1/publish",
      expect.objectContaining({ method: "POST" }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      3,
      "/api/admin/forms/form_1/definition",
      { cache: "no-store" },
    );
  });

  it("lists an unlabelled question among the issues to fix before publishing", async () => {
    const start = initial();
    const definition = {
      ...start.definition,
      fields: [
        { ...start.definition.fields[0], label: "" },
        { ...start.definition.fields[0], id: "phone_field", key: "phone", type: "phone" as const, label: "Phone" },
      ],
    };
    vi.mocked(fetch).mockResolvedValueOnce(response(200, {
      issues: [{ path: "fields.1.key", code: "duplicate_key", message: "field key phone reused" }],
    }));
    render(<Builder formId="form_1" aiConfigured initial={{ ...start, definition }} />);

    fireEvent.click(screen.getByRole("button", { name: "Publish" }));
    expect(await screen.findByRole("heading", { name: "Fix these issues first" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Phone: Another field already uses this key." })).toBeTruthy();
    const unlabelled = screen.getByRole("button", { name: "email_address: Give this question a label before publishing." });
    fireEvent.click(unlabelled);
    expect(screen.queryByRole("heading", { name: "Fix these issues first" })).toBeNull();
  });

  it("says a past close time closes the live form only once it is published", () => {
    const start = initial();
    const definition = {
      ...start.definition,
      settings: { ...start.definition.settings, closing: { closeAt: "2020-01-01T00:00:00.000Z" } },
    };
    render(<Builder formId="form_1" aiConfigured initial={{ ...start, definition }} />);
    expect(screen.getByText(/stops taking responses once a version with\s+this close time is published/)).toBeTruthy();
    expect(screen.queryByText(/the form is closed to new responses/)).toBeNull();
  });

  it("sends the waiting save at once, with keepalive, when the tab is hidden", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.mocked(fetch);
    render(<Builder formId="form_1" aiConfigured initial={initial()} />);

    fireEvent.click(screen.getByRole("button", { name: "Add Number field" }));
    await advanceAutosave(100);
    expect(fetchMock).not.toHaveBeenCalled();
    await act(async () => {
      window.dispatchEvent(new Event("pagehide"));
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect((fetchMock.mock.calls[0][1] as RequestInit).keepalive).toBe(true);
    await advanceAutosave(2_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("autosaves once after the debounce with the current definition and revision", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.mocked(fetch);
    render(<Builder formId="form_1" aiConfigured initial={initial()} />);

    fireEvent.click(screen.getByRole("button", { name: "Add Number field" }));
    await advanceAutosave(599);
    expect(fetchMock).not.toHaveBeenCalled();
    await advanceAutosave(1);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/admin/forms/form_1/definition",
      expect.objectContaining({ method: "PUT", headers: { "Content-Type": "application/json" } }),
    );
    const request = fetchMock.mock.calls[0][1] as RequestInit;
    const body = JSON.parse(request.body as string) as { definition: FormDefinition; revision: number };
    expect(body.revision).toBe(4);
    expect(body.definition.fields.map((field) => field.type)).toEqual(["email", "number"]);
    expect(saveState()).toMatch(/^Saved \d{2}:\d{2}$/);
  });

  it("surfaces 422 definition issues without retrying or marking the draft saved", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.mocked(fetch);
    const issues = [{
      path: "fields.0.label",
      code: "invalid_label",
      message: "Label needs attention",
    }];
    fetchMock.mockResolvedValueOnce(response(422, {
      code: "definition_invalid",
      issues,
    }));
    render(<><Builder formId="form_1" aiConfigured initial={initial()} /><Toaster /></>);

    fireEvent.click(screen.getByRole("button", { name: "Add Number field" }));
    await advanceAutosave();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "1 issue" })).toBeTruthy();
    expect(screen.getAllByText("Can't save, fix the issues")).toHaveLength(1);
    expect(saveState()).not.toMatch(/^Saved/);

    await advanceAutosave(10_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(saveState()).toBe("Can't save, fix the issues");
  });

  it("shows a conflict banner and keeps autosave paused after more edits", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockResolvedValueOnce(response(409, { code: "revision_conflict", revision: 8 }));
    render(<Builder formId="form_1" aiConfigured initial={initial()} />);

    fireEvent.click(screen.getByRole("button", { name: "Add Rating field" }));
    await advanceAutosave();
    expect(screen.getByRole("alert").textContent).toContain(
      "This form changed elsewhere. Reload to continue.",
    );

    fireEvent.click(screen.getByRole("button", { name: "Add Long text field" }));
    await advanceAutosave(10_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("ActionsEditor", () => {
  afterEach(cleanup);

  it("never offers a statement or section as the target of a require action", () => {
    const base = fixture();
    const def: FormDefinition = {
      ...base,
      fields: [
        { ...base.fields[0], id: "intro", key: "intro", type: "statement", label: "Intro" },
        { ...base.fields[0], id: "part", key: "part", type: "section", label: "Part two" },
        base.fields[0],
      ],
    };
    const onCommit = vi.fn();
    render(<ActionsEditor actions={[{ action: "show", fieldId: "intro" }]} def={def} onCommit={onCommit} />);
    const targets = () => Array.from((screen.getByLabelText("Target field") as HTMLSelectElement).options).map((option) => option.value);
    expect(targets()).toEqual(["intro", "part", "email_field"]);

    fireEvent.change(screen.getByLabelText("Action"), { target: { value: "require" } });
    expect(onCommit).toHaveBeenLastCalledWith([{ action: "require", fieldId: "email_field" }]);

    cleanup();
    render(<ActionsEditor actions={[{ action: "require", fieldId: "email_field" }]} def={def} onCommit={onCommit} />);
    expect(targets()).toEqual(["email_field"]);
  });
});
