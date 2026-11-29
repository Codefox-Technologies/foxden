import { describe, expect, it, vi, beforeAll, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Form } from "../src/index";
import { validateDefinition } from "@codefoxai/pampas-core";

const def = (() => {
  const r = validateDefinition({
    schemaVersion: 1, pages: [{ id: "p1" }], variables: [], hiddenFields: [],
    screens: { thankYou: { title: "Thanks" } },
    fields: [{ id: "name", key: "name", type: "short_text", label: "Name", pageId: "p1", required: true }],
    logic: [],
  });
  if (!r.ok) throw new Error("def");
  return r.definition;
})();

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

describe("<Form> live mode — network integration", () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("C1: one click submits exactly once — a single draft POST and a single submit POST", async () => {
    let draftCalls = 0;
    let submitCalls = 0;
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      const u = String(url);
      const method = init?.method ?? "GET";
      if (method === "GET" && u.includes("/forms/")) return jsonResponse({ key: "f1", versionNumber: 1, definition: def, closed: false });
      if (method === "POST" && u.endsWith("/drafts")) { draftCalls++; return jsonResponse({ resumeToken: "tok1", versionNumber: 1, startedAt: "t" }, 201); }
      if (method === "POST" && u.endsWith("/submit")) { submitCalls++; return jsonResponse({ responseId: "r1", rightsToken: "rt1", thankYou: { title: "Thanks" } }, 201); }
      if (method === "PUT") return jsonResponse({ updatedAt: "t" }, 200);
      throw new Error(`unexpected fetch ${method} ${u}`);
    });
    const onSubmitted = vi.fn();
    render(<Form baseUrl="http://x" formKey="f1" definition={def} mode="live" onSubmitted={onSubmitted} />);
    await userEvent.type(screen.getByLabelText(/Name/), "Ada");
    await userEvent.click(screen.getByRole("button", { name: "Submit" }));
    await waitFor(() => expect(onSubmitted).toHaveBeenCalledTimes(1));
    expect(draftCalls).toBe(1);
    expect(submitCalls).toBe(1);
  });

  it("C2: a failed autosave PUT retries with the newest answers, never a stale snapshot; saveState goes saving -> error -> saving -> saved", async () => {
    vi.useFakeTimers();
    let draftCalls = 0;
    let putCalls = 0;
    const putBodies: Record<string, unknown>[] = [];
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      const u = String(url);
      const method = init?.method ?? "GET";
      if (method === "GET" && u.includes("/forms/")) return jsonResponse({ key: "f2", versionNumber: 1, definition: def, closed: false });
      if (method === "POST" && u.endsWith("/drafts")) { draftCalls++; return jsonResponse({ resumeToken: "tok1", versionNumber: 1, startedAt: "t" }, 201); }
      if (method === "PUT") {
        putCalls++;
        putBodies.push(JSON.parse(String(init!.body)).answers);
        if (putCalls === 1) return jsonResponse({ code: "http_error" }, 503);
        return jsonResponse({ updatedAt: "t2" }, 200);
      }
      throw new Error(`unexpected fetch ${method} ${u}`);
    });
    const onSaveStateChange = vi.fn();
    render(<Form baseUrl="http://x" formKey="f2" definition={def} mode="live" onSaveStateChange={onSaveStateChange} />);
    await vi.advanceTimersByTimeAsync(0); // let the initial getForm resolve

    const input = screen.getByLabelText(/Name/) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "Ada" } });
    await vi.advanceTimersByTimeAsync(800); // debounce fires -> flush #1 -> PUT fails (503)
    await vi.advanceTimersByTimeAsync(0);
    expect(putCalls).toBe(1);
    expect(onSaveStateChange.mock.calls.map((c) => c[0])).toEqual(["saving", "error"]);

    // user keeps typing during the backoff window, before the 2s retry timer fires
    fireEvent.change(input, { target: { value: "Ada Lovelace" } });
    await vi.advanceTimersByTimeAsync(800); // the new edit cancels the backoff timer and re-debounces -> flush #2
    await vi.advanceTimersByTimeAsync(0);

    expect(putCalls).toBe(2);
    expect(draftCalls).toBe(1); // same draft reused throughout
    expect(putBodies[1]).toMatchObject({ name: "Ada Lovelace" }); // retry sent the NEWEST answers, not the stale "Ada" snapshot
    expect(onSaveStateChange.mock.calls.map((c) => c[0])).toEqual(["saving", "error", "saving", "saved"]);
  });

  it("I4: submit recovers from a dead resume token (draft_not_found) by minting a new draft and retrying once", async () => {
    let draftCalls = 0;
    let submitCalls = 0;
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      const u = String(url);
      const method = init?.method ?? "GET";
      if (method === "GET" && u.includes("/forms/")) return jsonResponse({ key: "f3", versionNumber: 1, definition: def, closed: false });
      if (method === "POST" && u.endsWith("/drafts")) { draftCalls++; return jsonResponse({ resumeToken: `tok${draftCalls}`, versionNumber: 1, startedAt: "t" }, 201); }
      if (method === "POST" && u.endsWith("/submit")) {
        submitCalls++;
        if (submitCalls === 1) return jsonResponse({ code: "draft_not_found" }, 404);
        return jsonResponse({ responseId: "r1", rightsToken: "rt1", thankYou: {} }, 201);
      }
      if (method === "PUT") return jsonResponse({ updatedAt: "t" }, 200);
      throw new Error(`unexpected fetch ${method} ${u}`);
    });
    const onSubmitted = vi.fn();
    render(<Form baseUrl="http://x" formKey="f3" definition={def} mode="live" onSubmitted={onSubmitted} />);
    await userEvent.type(screen.getByLabelText(/Name/), "Ada");
    await userEvent.click(screen.getByRole("button", { name: "Submit" }));
    await waitFor(() => expect(onSubmitted).toHaveBeenCalledTimes(1));
    expect(draftCalls).toBe(2); // original + one retry-mint
    expect(submitCalls).toBe(2); // failed attempt + successful retry
  });

  it("I4: an autosave PUT on a withdrawn version freezes with the reload message and never re-mints on another version", async () => {
    vi.useFakeTimers();
    let draftCalls = 0;
    let putCalls = 0;
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      const u = String(url);
      const method = init?.method ?? "GET";
      if (method === "GET" && u.includes("/forms/")) return jsonResponse({ key: "f4", versionNumber: 1, definition: def, closed: false });
      if (method === "POST" && u.endsWith("/drafts")) { draftCalls++; return jsonResponse({ resumeToken: `tok${draftCalls}`, versionNumber: 1, startedAt: "t" }, 201); }
      if (method === "PUT") {
        putCalls++;
        if (putCalls === 1) return jsonResponse({ code: "version_withdrawn" }, 410);
        return jsonResponse({ updatedAt: "t2" }, 200);
      }
      throw new Error(`unexpected fetch ${method} ${u}`);
    });
    render(<Form baseUrl="http://x" formKey="f4" definition={def} mode="live" />);
    await vi.advanceTimersByTimeAsync(0);
    const input = screen.getByLabelText(/Name/) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "Ada" } });
    await vi.advanceTimersByTimeAsync(800); // debounce -> flush -> PUT#1 fails -> frozen, no re-mint
    await vi.advanceTimersByTimeAsync(5000);
    expect(draftCalls).toBe(1);
    expect(putCalls).toBe(1);
    expect(screen.getByText(/withdrawn, so it no longer takes answers\. Reload/)).toBeTruthy();
    // The answers stay in the local mirror for the reload; the dead draft does not.
    const mirror = JSON.parse(localStorage.getItem("pampas:draft:f4") ?? "null");
    expect(mirror?.resumeToken ?? "").toBe("");
  });

  it("I4: already_submitted freezes autosave, clears the local mirror, and surfaces the message instead of retrying", async () => {
    let draftCalls = 0;
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      const u = String(url);
      const method = init?.method ?? "GET";
      if (method === "GET" && u.includes("/forms/")) return jsonResponse({ key: "f5", versionNumber: 1, definition: def, closed: false });
      if (method === "POST" && u.endsWith("/drafts")) { draftCalls++; return jsonResponse({ resumeToken: "tok1", versionNumber: 1, startedAt: "t" }, 201); }
      if (method === "POST" && u.endsWith("/submit")) return jsonResponse({ code: "already_submitted" }, 409);
      if (method === "PUT") return jsonResponse({ updatedAt: "t" }, 200);
      throw new Error(`unexpected fetch ${method} ${u}`);
    });
    const onError = vi.fn();
    render(<Form baseUrl="http://x" formKey="f5" definition={def} mode="live" onError={onError} />);
    await userEvent.type(screen.getByLabelText(/Name/), "Ada");
    await userEvent.click(screen.getByRole("button", { name: "Submit" }));
    await waitFor(() => expect(onError).toHaveBeenCalledWith("already_submitted"));
    expect(screen.getByRole("alert").textContent).toMatch(/already been submitted/i);
    expect(draftCalls).toBe(1); // no retry-mint for already_submitted — it's not a dead-token case
  });

  it("C3: form_closed on the autosave draft mint freezes — one draft POST, no retry storm, closed screen with the message", async () => {
    vi.useFakeTimers();
    let draftCalls = 0;
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      const u = String(url);
      const method = init?.method ?? "GET";
      if (method === "GET" && u.includes("/forms/")) return jsonResponse({ key: "f12", versionNumber: 1, definition: def, closed: false, closedMessage: "Closed for the season." });
      if (method === "POST" && u.endsWith("/drafts")) { draftCalls++; return jsonResponse({ code: "form_closed" }, 409); }
      throw new Error(`unexpected fetch ${method} ${u}`);
    });
    render(<Form baseUrl="http://x" formKey="f12" definition={def} mode="live" />);
    await vi.advanceTimersByTimeAsync(0);
    fireEvent.change(screen.getByLabelText(/Name/), { target: { value: "Ada" } });
    await vi.advanceTimersByTimeAsync(800); // debounce -> flush -> createDraft rejects form_closed -> freeze
    await vi.advanceTimersByTimeAsync(0);
    expect(draftCalls).toBe(1);
    expect(document.querySelector(".pf-form--closed")).toBeTruthy();
    expect(screen.getByText("Closed for the season.")).toBeTruthy();
    await vi.advanceTimersByTimeAsync(60000); // frozen: no backoff retry ever fires
    expect(draftCalls).toBe(1);
    expect(localStorage.getItem("pampas:draft:f12")).toBeNull(); // mirror cleared like already_submitted
  });

  it("C3: form_closed on the submit-path draft mint freezes and shows the closed screen instead of an error banner", async () => {
    let draftCalls = 0;
    let submitCalls = 0;
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      const u = String(url);
      const method = init?.method ?? "GET";
      if (method === "GET" && u.includes("/forms/")) return jsonResponse({ key: "f13", versionNumber: 1, definition: def, closed: false });
      if (method === "POST" && u.endsWith("/drafts")) { draftCalls++; return jsonResponse({ code: "form_closed" }, 409); }
      if (method === "POST" && u.endsWith("/submit")) { submitCalls++; return jsonResponse({ responseId: "r1", rightsToken: "rt", thankYou: {} }, 201); }
      throw new Error(`unexpected fetch ${method} ${u}`);
    });
    const onError = vi.fn();
    render(<Form baseUrl="http://x" formKey="f13" definition={def} mode="live" onError={onError} />);
    await waitFor(() => expect(screen.getByLabelText(/Name/)).toBeTruthy());
    fireEvent.change(screen.getByLabelText(/Name/), { target: { value: "Ada" } });
    await userEvent.click(screen.getByRole("button", { name: "Submit" }));
    await waitFor(() => expect(onError).toHaveBeenCalledWith("form_closed"));
    expect(document.querySelector(".pf-form--closed")).toBeTruthy();
    expect(screen.getByText("This form is closed.")).toBeTruthy();
    expect(draftCalls).toBe(1); // no retry-mint — closed is final
    expect(submitCalls).toBe(0);
  });

  it("I8: unmounting clears the pending debounce timer — no autosave PUT ever fires after unmount", async () => {
    vi.useFakeTimers();
    let putCalls = 0;
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      const u = String(url);
      const method = init?.method ?? "GET";
      if (method === "GET" && u.includes("/forms/")) return jsonResponse({ key: "f6", versionNumber: 1, definition: def, closed: false });
      if (method === "POST" && u.endsWith("/drafts")) return jsonResponse({ resumeToken: "tok1", versionNumber: 1, startedAt: "t" }, 201);
      if (method === "PUT") { putCalls++; return jsonResponse({ updatedAt: "t" }, 200); }
      throw new Error(`unexpected fetch ${method} ${u}`);
    });
    const { unmount } = render(<Form baseUrl="http://x" formKey="f6" definition={def} mode="live" />);
    await vi.advanceTimersByTimeAsync(0);
    const input = screen.getByLabelText(/Name/) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "Ada" } }); // schedules an 800ms debounce
    unmount(); // ... before it fires
    await vi.advanceTimersByTimeAsync(5000);
    expect(putCalls).toBe(0);
  });

  it("R1: a draft-creation failure during submit is surfaced, not swallowed — a second click succeeds once the transient error clears", async () => {
    let draftCalls = 0;
    let submitCalls = 0;
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      const u = String(url);
      const method = init?.method ?? "GET";
      if (method === "GET" && u.includes("/forms/")) return jsonResponse({ key: "f9", versionNumber: 1, definition: def, closed: false });
      if (method === "POST" && u.endsWith("/drafts")) {
        draftCalls++;
        if (draftCalls === 1) return jsonResponse({ code: "rate_limited" }, 429); // createDraft itself fails
        return jsonResponse({ resumeToken: "tok1", versionNumber: 1, startedAt: "t" }, 201);
      }
      if (method === "POST" && u.endsWith("/submit")) { submitCalls++; return jsonResponse({ responseId: "r1", rightsToken: "rt1", thankYou: {} }, 201); }
      if (method === "PUT") return jsonResponse({ updatedAt: "t" }, 200);
      throw new Error(`unexpected fetch ${method} ${u}`);
    });
    const onError = vi.fn();
    const onSubmitted = vi.fn();
    render(<Form baseUrl="http://x" formKey="f9" definition={def} mode="live" onError={onError} onSubmitted={onSubmitted} />);
    await userEvent.type(screen.getByLabelText(/Name/), "Ada");

    // first click: createDraft (not submit) fails — must surface as a form error, never an
    // unhandled rejection, and must never silently do nothing.
    await userEvent.click(screen.getByRole("button", { name: "Submit" }));
    await waitFor(() => expect(onError).toHaveBeenCalledWith("rate_limited"));
    expect(screen.getByRole("alert")).toBeTruthy();
    expect(submitCalls).toBe(0);
    expect(onSubmitted).not.toHaveBeenCalled();

    // second click: the failed draftPromise/resumeToken were reset, so this mints
    // successfully and the submit goes through.
    await userEvent.click(screen.getByRole("button", { name: "Submit" }));
    await waitFor(() => expect(onSubmitted).toHaveBeenCalledTimes(1));
    expect(draftCalls).toBe(2);
    expect(submitCalls).toBe(1);
  });

  it("R2: a re-mint failure during flush's dead-token recovery falls through to backoff instead of getting stuck on 'saving'", async () => {
    vi.useFakeTimers();
    let draftCalls = 0;
    let putCalls = 0;
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      const u = String(url);
      const method = init?.method ?? "GET";
      if (method === "GET" && u.includes("/forms/")) return jsonResponse({ key: "f10", versionNumber: 1, definition: def, closed: false });
      if (method === "POST" && u.endsWith("/drafts")) {
        draftCalls++;
        if (draftCalls === 2) return jsonResponse({ code: "rate_limited" }, 429); // the re-mint attempt itself fails
        return jsonResponse({ resumeToken: `tok${draftCalls}`, versionNumber: 1, startedAt: "t" }, 201);
      }
      if (method === "PUT") {
        putCalls++;
        if (putCalls === 1) return jsonResponse({ code: "draft_not_found" }, 404);
        return jsonResponse({ updatedAt: "t2" }, 200);
      }
      throw new Error(`unexpected fetch ${method} ${u}`);
    });
    const onSaveStateChange = vi.fn();
    render(<Form baseUrl="http://x" formKey="f10" definition={def} mode="live" onSaveStateChange={onSaveStateChange} />);
    await vi.advanceTimersByTimeAsync(0);
    const input = screen.getByLabelText(/Name/) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "Ada" } });
    // debounce -> flush -> draft#1 -> PUT#1 fails (draft_not_found) -> re-mint (draft#2) fails
    // (429) -> must fall through to the normal backoff path, not escape unhandled.
    await vi.advanceTimersByTimeAsync(800);
    await vi.advanceTimersByTimeAsync(0);

    expect(draftCalls).toBe(2);
    expect(putCalls).toBe(1);
    const states = onSaveStateChange.mock.calls.map((c) => c[0]);
    expect(states[states.length - 1]).not.toBe("saving"); // not stuck
    expect(["error", "offline"]).toContain(states[states.length - 1]);

    // the armed backoff timer fires on its own, with no new user edit, and this time
    // succeeds via a fresh draft#3 + PUT#2.
    await vi.advanceTimersByTimeAsync(2000);
    await vi.advanceTimersByTimeAsync(0);
    expect(draftCalls).toBe(3);
    expect(putCalls).toBe(2);
    expect(onSaveStateChange.mock.calls.map((c) => c[0]).pop()).toBe("saved");
  });

  it("R3: the local mirror persists the resume token once minted — a remount reuses the same draft instead of orphaning it", async () => {
    vi.useFakeTimers();
    let draftCalls = 0;
    let putCalls = 0;
    const putUrls: string[] = [];
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      const u = String(url);
      const method = init?.method ?? "GET";
      if (method === "GET" && u.includes("/forms/")) return jsonResponse({ key: "f11", versionNumber: 1, definition: def, closed: false });
      if (method === "POST" && u.endsWith("/drafts")) { draftCalls++; return jsonResponse({ resumeToken: "tok1", versionNumber: 1, startedAt: "t" }, 201); }
      if (method === "PUT") { putCalls++; putUrls.push(u); return jsonResponse({ updatedAt: "t" }, 200); }
      throw new Error(`unexpected fetch ${method} ${u}`);
    });
    const { unmount } = render(<Form baseUrl="http://x" formKey="f11" definition={def} mode="live" />);
    await vi.advanceTimersByTimeAsync(0);
    const input = screen.getByLabelText(/Name/) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "Ada" } });
    await vi.advanceTimersByTimeAsync(800);
    await vi.advanceTimersByTimeAsync(0);
    expect(draftCalls).toBe(1);
    expect(putCalls).toBe(1);

    const mirror = JSON.parse(localStorage.getItem("pampas:draft:f11")!);
    expect(mirror.resumeToken).toBe("tok1"); // not "" — the mirror was patched once the draft was minted

    unmount();
    const remount = render(<Form baseUrl="http://x" formKey="f11" definition={def} mode="live" />);
    await vi.advanceTimersByTimeAsync(0);
    const input2 = screen.getByLabelText(/Name/) as HTMLInputElement;
    fireEvent.change(input2, { target: { value: "Ada 2" } });
    await vi.advanceTimersByTimeAsync(800);
    await vi.advanceTimersByTimeAsync(0);

    expect(draftCalls).toBe(1); // restored the persisted token — no second draft, no orphan
    expect(putCalls).toBe(2);
    expect(putUrls[1]).toContain("tok1");
    remount.unmount();
  });

  it("prefill: a mirror-restored answer beats the URL prefill; fields the mirror lacks still seed", async () => {
    const r = validateDefinition({
      schemaVersion: 1, pages: [{ id: "p1" }], variables: [], hiddenFields: [],
      screens: { thankYou: { title: "Thanks" } },
      fields: [
        { id: "email", key: "email", type: "email", label: "Email", pageId: "p1", prefillable: true },
        { id: "plan", key: "plan", type: "select", label: "Plan", pageId: "p1", prefillable: true, options: [{ id: "basic", label: "Basic" }, { id: "pro", label: "Pro" }] },
      ], logic: [],
    });
    if (!r.ok) throw new Error("def");
    const pdef = r.definition;
    localStorage.setItem("pampas:draft:pf1", JSON.stringify({ resumeToken: "", answers: { email: "mirror@x.dev" }, currentPageId: "p1", updatedAt: "t" }));
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      if (method === "GET" && String(url).includes("/forms/")) return jsonResponse({ key: "pf1", versionNumber: 1, definition: pdef, closed: false });
      throw new Error(`unexpected fetch ${method} ${url}`);
    });
    render(<Form baseUrl="http://x" formKey="pf1" definition={pdef} mode="live" prefill={{ email: "url@x.dev", plan: "pro" }} />);
    // Local mirror > URL prefill (this plan's analogue of §5's server-prefill precedence).
    await waitFor(() => expect((screen.getByLabelText(/Email/) as HTMLInputElement).value).toBe("mirror@x.dev"));
    expect((screen.getByRole("radio", { name: "Pro" }) as HTMLInputElement).checked).toBe(true);
    localStorage.removeItem("pampas:draft:pf1");
  });

  describe("password gate", () => {
    beforeEach(() => { sessionStorage.clear(); });
    // the proof travels as the x-pampas-pw header (never a query param — it would land in server access logs)
    const pwProofOf = (init?: RequestInit) => (init?.headers as Record<string, string> | undefined)?.["x-pampas-pw"];

    it("P1: getForm 401 password_required renders the gate — no form fields, even with a definition prop", async () => {
      fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
        const method = init?.method ?? "GET";
        if (method === "GET" && String(url).includes("/forms/")) return jsonResponse({ code: "password_required" }, 401);
        throw new Error(`unexpected fetch ${method} ${url}`);
      });
      render(<Form baseUrl="http://x" formKey="pw1" definition={def} mode="live" />);
      await waitFor(() => expect(document.querySelector(".pf-form--password")).toBeTruthy());
      expect(screen.getByRole("heading").textContent).toBe("This form is password-protected.");
      expect(screen.getByLabelText("Password")).toBeTruthy();
      expect(screen.getByRole("button", { name: "Continue" })).toBeTruthy();
      expect(screen.queryByLabelText(/Name/)).toBeNull(); // gate leaks no fields
    });

    it("P2: a wrong password shows the inline error with focus kept; the right one stores the proof and opens the form", async () => {
      fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
        const u = String(url);
        const method = init?.method ?? "GET";
        if (method === "GET" && u.includes("/forms/")) {
          if (pwProofOf(init) === "proof-1") return jsonResponse({
            key: "pw2",
            versionNumber: 1,
            definition: def,
            disclosure: { text: "This form is operated by Codefox." },
            closed: false,
            passwordProtected: true,
          });
          return jsonResponse({ code: "password_required" }, 401);
        }
        if (method === "POST" && u.endsWith("/password")) {
          const body = JSON.parse(String(init?.body)) as { password: string };
          if (body.password === "right-away-42") return jsonResponse({ pw: "proof-1", expiresAt: "2099-01-01T00:00:00.000Z" });
          return jsonResponse({ code: "password_incorrect" }, 403);
        }
        throw new Error(`unexpected fetch ${method} ${u}`);
      });
      render(<Form baseUrl="http://x" formKey="pw2" mode="live" />);
      await waitFor(() => expect(screen.getByLabelText("Password")).toBeTruthy());

      await userEvent.type(screen.getByLabelText("Password"), "wrong-guess");
      await userEvent.click(screen.getByRole("button", { name: "Continue" }));
      await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("That password isn't right."));
      expect(document.activeElement).toBe(screen.getByLabelText("Password")); // field kept focused for a retry

      await userEvent.clear(screen.getByLabelText("Password"));
      await userEvent.type(screen.getByLabelText("Password"), "right-away-42");
      await userEvent.click(screen.getByRole("button", { name: "Continue" }));
      await waitFor(() => expect(screen.getByLabelText(/Name/)).toBeTruthy());
      expect(document.querySelector(".pf-form--password")).toBeNull();
      expect(document.querySelector(".pf-disclosure")?.textContent).toContain("This form is operated by Codefox.");
      expect(sessionStorage.getItem("pampas:pw:pw2")).toBe("proof-1");
    });

    it("P3: an expired proof on the autosave draft mint re-gates without losing typed answers", async () => {
      vi.useFakeTimers();
      sessionStorage.setItem("pampas:pw:pw3", "stale-proof");
      let draftCalls = 0;
      let draftBody: Record<string, unknown> | undefined;
      fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
        const u = String(url);
        const method = init?.method ?? "GET";
        if (method === "GET" && u.includes("/forms/")) {
          // the stored proof is honored at load time; it expires between load and the draft mint
          const proof = pwProofOf(init);
          if (proof === "stale-proof" || proof === "fresh-proof") return jsonResponse({ key: "pw3", versionNumber: 1, definition: def, closed: false, passwordProtected: true });
          return jsonResponse({ code: "password_required" }, 401);
        }
        if (method === "POST" && u.endsWith("/password")) return jsonResponse({ pw: "fresh-proof", expiresAt: "2099-01-01T00:00:00.000Z" });
        if (method === "POST" && u.endsWith("/drafts")) { draftCalls++; draftBody = JSON.parse(String(init?.body)) as Record<string, unknown>; return jsonResponse({ code: "password_required" }, 401); }
        throw new Error(`unexpected fetch ${method} ${u}`);
      });
      render(<Form baseUrl="http://x" formKey="pw3" mode="live" />);
      await vi.advanceTimersByTimeAsync(0); // getForm (with the stored proof) resolves
      await vi.advanceTimersByTimeAsync(0); // json parsing spans two ticks under fake timers
      const input = screen.getByLabelText(/Name/) as HTMLInputElement;
      fireEvent.change(input, { target: { value: "Ada" } });
      await vi.advanceTimersByTimeAsync(800); // debounce -> flush -> createDraft 401 password_required
      await vi.advanceTimersByTimeAsync(0);
      expect(draftCalls).toBe(1);
      expect(draftBody).toMatchObject({ pw: "stale-proof" }); // the proof travels on createDraft
      expect(document.querySelector(".pf-form--password")).toBeTruthy(); // re-gated in place
      expect(sessionStorage.getItem("pampas:pw:pw3")).toBeNull(); // dead proof dropped

      fireEvent.change(screen.getByLabelText("Password"), { target: { value: "hunter42" } });
      fireEvent.click(screen.getByRole("button", { name: "Continue" }));
      await vi.advanceTimersByTimeAsync(0); // password POST resolves
      await vi.advanceTimersByTimeAsync(0); // re-fetch getForm resolves
      await vi.advanceTimersByTimeAsync(0); // and its json parsing, a second tick
      const name = screen.getByLabelText(/Name/) as HTMLInputElement;
      expect(name.value).toBe("Ada"); // §9: re-auth inline, never lose work
      expect(sessionStorage.getItem("pampas:pw:pw3")).toBe("fresh-proof");

      await vi.advanceTimersByTimeAsync(60000); // no retry storm was left armed while gated
      expect(draftCalls).toBe(1);
    });

    it("P4: a stored sessionStorage proof is reused on the initial getForm — no gate shown", async () => {
      sessionStorage.setItem("pampas:pw:pw4", "proof-xyz");
      const urls: string[] = [];
      const proofs: Array<string | undefined> = [];
      fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
        const u = String(url);
        const method = init?.method ?? "GET";
        if (method === "GET" && u.includes("/forms/")) {
          urls.push(u);
          proofs.push(pwProofOf(init));
          if (pwProofOf(init) === "proof-xyz") return jsonResponse({ key: "pw4", versionNumber: 1, definition: def, closed: false, passwordProtected: true });
          return jsonResponse({ code: "password_required" }, 401);
        }
        throw new Error(`unexpected fetch ${method} ${u}`);
      });
      render(<Form baseUrl="http://x" formKey="pw4" mode="live" />);
      await waitFor(() => expect(screen.getByLabelText(/Name/)).toBeTruthy());
      expect(proofs[0]).toBe("proof-xyz");
      expect(urls[0]).not.toContain("pw="); // the proof never rides the URL
      expect(document.querySelector(".pf-form--password")).toBeNull();
    });
  });

  describe("honeypot (spec \u00a79 a)", () => {
    const HP = "hp_1a2b3c4d5e6f";
    function mockWithHoneypot(record: { submitBody?: Record<string, unknown> }) {
      fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
        const u = String(url);
        const method = init?.method ?? "GET";
        if (method === "GET" && u.includes("/forms/")) return jsonResponse({ key: "hpf", versionNumber: 1, definition: def, closed: false, honeypot: HP });
        if (method === "POST" && u.endsWith("/drafts")) return jsonResponse({ resumeToken: "tok1", versionNumber: 1, startedAt: "t", testMode: false }, 201);
        if (method === "POST" && u.endsWith("/submit")) { record.submitBody = JSON.parse(String(init?.body)) as Record<string, unknown>; return jsonResponse({ responseId: "r1", rightsToken: "rt", thankYou: {} }, 201); }
        if (method === "PUT") return jsonResponse({ updatedAt: "t" }, 200);
        throw new Error(`unexpected fetch ${method} ${u}`);
      });
    }

    it("an untouched honeypot rides the submit body as hp: \"\"", async () => {
      const record: { submitBody?: Record<string, unknown> } = {};
      mockWithHoneypot(record);
      const onSubmitted = vi.fn();
      render(<Form baseUrl="http://x" formKey="hp2" mode="live" onSubmitted={onSubmitted} />);
      await waitFor(() => expect(screen.getByLabelText(/Name/)).toBeTruthy());
      await userEvent.type(screen.getByLabelText(/Name/), "Ada");
      await userEvent.click(screen.getByRole("button", { name: "Submit" }));
      await waitFor(() => expect(onSubmitted).toHaveBeenCalledTimes(1));
      expect(record.submitBody).toMatchObject({ hp: "" });
    });

    it("a filled honeypot value rides the submit body as hp", async () => {
      const record: { submitBody?: Record<string, unknown> } = {};
      mockWithHoneypot(record);
      const onSubmitted = vi.fn();
      const { container } = render(<Form baseUrl="http://x" formKey="hp3" mode="live" onSubmitted={onSubmitted} />);
      await waitFor(() => expect(screen.getByLabelText(/Name/)).toBeTruthy());
      await userEvent.type(screen.getByLabelText(/Name/), "Ada");
      const hp = container.querySelector(`input[name="${HP}"]`) as HTMLInputElement;
      fireEvent.change(hp, { target: { value: "bot-was-here" } });
      await userEvent.click(screen.getByRole("button", { name: "Submit" }));
      await waitFor(() => expect(onSubmitted).toHaveBeenCalledTimes(1));
      expect(record.submitBody).toMatchObject({ hp: "bot-was-here" });
    });
  });

  describe("upload handle (Form-provided UploadContext)", () => {
    const updef = (() => {
      const r = validateDefinition({
        schemaVersion: 1, pages: [{ id: "p1" }], variables: [], hiddenFields: [],
        screens: { thankYou: { title: "Thanks" } },
        fields: [{ id: "doc", key: "doc", type: "file_upload", label: "Doc", pageId: "p1" }],
        logic: [],
      });
      if (!r.ok) throw new Error("updef");
      return r.definition;
    })();

    // UploadField is a lazy chunk since task 16: resolve it once with REAL timers so the
    // fake-timer tests below render it synchronously (React.lazy caches the resolution).
    beforeAll(async () => {
      const warm = render(<Form definition={updef} mode="preview" />);
      await screen.findByLabelText("Add file");
      warm.unmount();
    });

    it("U1: upload_too_early on createUpload retries ONCE after 1600ms, transparently", async () => {
      vi.useFakeTimers();
      let createCalls = 0; let partCalls = 0; let completeCalls = 0;
      fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
        const u = String(url);
        const method = init?.method ?? "GET";
        if (method === "GET" && u.includes("/forms/")) return jsonResponse({ key: "u1", versionNumber: 1, definition: updef, closed: false });
        if (method === "POST" && u.endsWith("/drafts")) return jsonResponse({ resumeToken: "tok1", versionNumber: 1, startedAt: "t", testMode: false }, 201);
        if (method === "POST" && u.endsWith("/uploads")) {
          createCalls++;
          if (createCalls === 1) return jsonResponse({ code: "upload_too_early" }, 425);
          return jsonResponse({ uploadId: "up1", partSize: 1048576, expiresAt: "t" }, 201);
        }
        if (method === "PUT" && u.includes("/parts/")) { partCalls++; return jsonResponse({ received: 5, nextPart: 1 }, 200); }
        if (method === "POST" && u.endsWith("/complete")) { completeCalls++; return jsonResponse({ fileId: "file-1", name: "a.txt", size: 5 }, 200); }
        if (method === "PUT") return jsonResponse({ updatedAt: "t" }, 200);
        throw new Error(`unexpected fetch ${method} ${u}`);
      });
      render(<Form baseUrl="http://x" formKey="u1" mode="live" />);
      await vi.advanceTimersByTimeAsync(0); // getForm resolves (json parsing spans two ticks under fake timers)
      await vi.advanceTimersByTimeAsync(0);
      const input = screen.getByLabelText("Add file") as HTMLInputElement;
      fireEvent.change(input, { target: { files: [new File(["hello"], "a.txt", { type: "text/plain" })] } });
      await vi.advanceTimersByTimeAsync(0); // ensureDraft + createUpload #1 (425)
      expect(createCalls).toBe(1);
      expect(completeCalls).toBe(0);
      await vi.advanceTimersByTimeAsync(1600); // the single transparent retry
      await vi.advanceTimersByTimeAsync(0);
      expect(createCalls).toBe(2);
      expect(partCalls).toBe(1);
      expect(completeCalls).toBe(1);
      expect(screen.getByText("a.txt")).toBeTruthy(); // committed row, no error surfaced
      expect(screen.queryByText("Upload failed.")).toBeNull();
    });

    it("U2: a failed part retries ONCE in place, then the upload completes", async () => {
      let createCalls = 0; let partCalls = 0; let completeCalls = 0;
      fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
        const u = String(url);
        const method = init?.method ?? "GET";
        if (method === "GET" && u.includes("/forms/")) return jsonResponse({ key: "u2", versionNumber: 1, definition: updef, closed: false });
        if (method === "POST" && u.endsWith("/drafts")) return jsonResponse({ resumeToken: "tok1", versionNumber: 1, startedAt: "t", testMode: false }, 201);
        if (method === "POST" && u.endsWith("/uploads")) { createCalls++; return jsonResponse({ uploadId: "up2", partSize: 1048576, expiresAt: "t" }, 201); }
        if (method === "PUT" && u.includes("/parts/")) {
          partCalls++;
          if (partCalls === 1) return jsonResponse({ code: "http_error" }, 503);
          return jsonResponse({ received: 5, nextPart: 1 }, 200);
        }
        if (method === "POST" && u.endsWith("/complete")) { completeCalls++; return jsonResponse({ fileId: "file-2", name: "b.txt", size: 5 }, 200); }
        if (method === "PUT") return jsonResponse({ updatedAt: "t" }, 200);
        throw new Error(`unexpected fetch ${method} ${u}`);
      });
      render(<Form baseUrl="http://x" formKey="u2" mode="live" />);
      await waitFor(() => expect(screen.getByLabelText("Add file")).toBeTruthy());
      fireEvent.change(screen.getByLabelText("Add file"), { target: { files: [new File(["hello"], "b.txt", { type: "text/plain" })] } });
      await waitFor(() => expect(completeCalls).toBe(1));
      expect(createCalls).toBe(1);
      expect(partCalls).toBe(2); // the failed part retried alone, in place
      expect(screen.getByText("b.txt")).toBeTruthy();
      expect(screen.queryByText("Upload failed.")).toBeNull();
    });

    it("U3: an upload that still fails after its retry is released on the server, so it holds no Max files slot", async () => {
      const deleted: string[] = [];
      fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
        const u = String(url);
        const method = init?.method ?? "GET";
        if (method === "GET" && u.includes("/forms/")) return jsonResponse({ key: "u3", versionNumber: 1, definition: updef, closed: false });
        if (method === "POST" && u.endsWith("/drafts")) return jsonResponse({ resumeToken: "tok1", versionNumber: 1, startedAt: "t", testMode: false }, 201);
        if (method === "POST" && u.endsWith("/uploads")) return jsonResponse({ uploadId: "up3", partSize: 1048576, expiresAt: "t" }, 201);
        if (method === "PUT" && u.includes("/parts/")) return jsonResponse({ code: "http_error" }, 503);
        if (method === "DELETE" && u.includes("/uploads/")) { deleted.push(u); return new Response(null, { status: 204 }); }
        if (method === "PUT") return jsonResponse({ updatedAt: "t" }, 200);
        throw new Error(`unexpected fetch ${method} ${u}`);
      });
      render(<Form baseUrl="http://x" formKey="u3" mode="live" />);
      await waitFor(() => expect(screen.getByLabelText("Add file")).toBeTruthy());
      fireEvent.change(screen.getByLabelText("Add file"), { target: { files: [new File(["hello"], "c.txt", { type: "text/plain" })] } });
      await waitFor(() => expect(deleted).toHaveLength(1));
      expect(deleted[0]).toMatch(/\/uploads\/up3$/);
    });
  });
});
