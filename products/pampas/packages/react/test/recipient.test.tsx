import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import { createRoot } from "react-dom/client";
import userEvent from "@testing-library/user-event";
import { Form } from "../src/index";
import { validateDefinition } from "@codefoxai/pampas-core";

const rdef = (() => {
  const r = validateDefinition({
    schemaVersion: 1, pages: [{ id: "p1" }], variables: [], hiddenFields: [],
    screens: { thankYou: { title: "Thanks" } },
    fields: [
      { id: "name", key: "name", type: "short_text", label: "Name", pageId: "p1" },
      { id: "email", key: "email", type: "email", label: "Email", pageId: "p1", prefillable: true },
    ],
    logic: [],
  });
  if (!r.ok) throw new Error("rdef");
  return r.definition;
})();

// passwordProtected: true on EVERY payload — ruling 16: the recipient link bypasses the
// password gate; these tests fail if the renderer ever gates on the flag.
const pubForm = () => ({ key: "rf", versionNumber: 1, definition: rdef, closed: false, passwordProtected: true });

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

const authOf = (init?: RequestInit) => (init?.headers as Record<string, string> | undefined)?.authorization;

// fake-timer helper: one advance is not enough for a fetch -> json -> setState chain
const tick = async (n = 6) => { for (let i = 0; i < n; i++) await vi.advanceTimersByTimeAsync(0); };

describe("<Form> recipient mode — addressed links, OTP gate, session replay", () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    sessionStorage.clear();
    localStorage.clear();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("L1: link recipient renders from /r and drafts via /r/{token}/drafts — never /forms/* — with server prefill beating URL prefill, and no password gate", async () => {
    vi.useFakeTimers();
    const urls: string[] = [];
    let draftCalls = 0; let putCalls = 0;
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      const u = String(url);
      const method = init?.method ?? "GET";
      urls.push(`${method} ${u}`);
      if (method === "GET" && u.includes("/r/")) return jsonResponse({ authMode: "link", status: "sent", form: pubForm() });
      if (method === "POST" && u.endsWith("/r/rcp-link-1/drafts")) { draftCalls++; return jsonResponse({ resumeToken: "rtok1", versionNumber: 1, startedAt: "t", testMode: false, prefill: { email: "server@x.dev" } }, 201); }
      if (method === "PUT" && u.includes("/drafts/")) { putCalls++; return jsonResponse({ updatedAt: "t" }, 200); }
      throw new Error(`unexpected fetch ${method} ${u}`);
    });
    render(<Form baseUrl="http://x" recipientToken="rcp-link-1" prefill={{ email: "url@x.dev" }} />);
    await tick();
    expect(document.querySelector(".pf-form--password")).toBeNull(); // ruling 16: never the password gate
    expect((screen.getByLabelText(/Email/) as HTMLInputElement).value).toBe("url@x.dev"); // URL prefill until the draft delivers the server's

    fireEvent.change(screen.getByLabelText(/Name/), { target: { value: "Ada" } });
    await vi.advanceTimersByTimeAsync(800); // debounce -> ensureDraft -> /r drafts -> PUT
    await tick();
    expect(draftCalls).toBe(1);
    expect(putCalls).toBe(1);
    expect((screen.getByLabelText(/Email/) as HTMLInputElement).value).toBe("server@x.dev"); // §5: recipient prefill > URL prefill
    expect(urls.some((x) => x.includes("/forms/"))).toBe(false); // addressed mode never touches /forms/*
  });

  it("O1: otp recipient gates with the masked email — no field labels leak, zero /otp/request calls before the click", async () => {
    let otpRequests = 0;
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      const u = String(url);
      const method = init?.method ?? "GET";
      if (method === "GET" && u.includes("/r/")) return jsonResponse({ authMode: "otp", maskedEmail: "a***@client.com" });
      if (method === "POST" && u.endsWith("/otp/request")) { otpRequests++; return jsonResponse({ maskedEmail: "a***@client.com", expiresAt: "t", reissued: false }); }
      throw new Error(`unexpected fetch ${method} ${u}`);
    });
    const onReady = vi.fn();
    render(<Form baseUrl="http://x" recipientToken="rcp-otp-1" onReady={onReady} />);
    await waitFor(() => expect(screen.getByText(/a\*\*\*@client\.com/)).toBeTruthy());
    expect(onReady).toHaveBeenCalledTimes(1); // the gate IS a ready surface
    expect(screen.queryByLabelText(/Name/)).toBeNull();
    expect(document.body.textContent).not.toContain("Name"); // no-oracle: nothing of the form leaks pre-verify
    expect(otpRequests).toBe(0); // §9: gesture-only — nothing fires on load

    await userEvent.click(screen.getByRole("button", { name: "Email me a code" }));
    await waitFor(() => expect(otpRequests).toBe(1));
    const code = screen.getByLabelText("Six-digit code");
    expect(code.getAttribute("inputmode")).toBe("numeric");
  });

  it("O2: verify unlocks the form, saves carry the session bearer, and onReady fires exactly once across gate -> verify -> form", async () => {
    let putCalls = 0; let putAuth: string | undefined;
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      const u = String(url);
      const method = init?.method ?? "GET";
      if (method === "GET" && u.includes("/r/")) {
        if (authOf(init) === "Respondent rss-1") return jsonResponse({ authMode: "otp", status: "opened", form: pubForm(), verifiedEmail: "a***@client.com" });
        return jsonResponse({ authMode: "otp", maskedEmail: "a***@client.com" });
      }
      if (method === "POST" && u.endsWith("/otp/request")) return jsonResponse({ maskedEmail: "a***@client.com", expiresAt: "t", reissued: false });
      if (method === "POST" && u.endsWith("/otp/verify")) return jsonResponse({ session: "rss-1", expiresAt: "t" });
      if (method === "POST" && u.endsWith("/drafts")) return jsonResponse({ resumeToken: "rtok2", versionNumber: 1, startedAt: "t", testMode: false, prefill: {} }, 201);
      if (method === "PUT" && u.includes("/drafts/")) { putCalls++; putAuth = authOf(init); return jsonResponse({ updatedAt: "t" }, 200); }
      throw new Error(`unexpected fetch ${method} ${u}`);
    });
    const onReady = vi.fn();
    const onSessionChange = vi.fn();
    render(<Form baseUrl="http://x" recipientToken="rcp-otp-2" onReady={onReady} onSessionChange={onSessionChange} />);
    await waitFor(() => expect(screen.getByRole("button", { name: "Email me a code" })).toBeTruthy());
    await userEvent.click(screen.getByRole("button", { name: "Email me a code" }));
    await userEvent.type(await screen.findByLabelText("Six-digit code"), "123456");
    await userEvent.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() => expect(screen.getByLabelText(/Name/)).toBeTruthy());
    expect(onSessionChange).toHaveBeenCalledWith("rss-1");
    expect(sessionStorage.getItem("pampas:rss")).toBe("rss-1"); // written by the Form, in an effect

    fireEvent.change(screen.getByLabelText(/Name/), { target: { value: "Ada" } });
    await waitFor(() => expect(putCalls).toBe(1), { timeout: 3000 });
    expect(putAuth).toBe("Respondent rss-1"); // every call rides the bearer while set
    expect(onReady).toHaveBeenCalledTimes(1); // gate -> verify -> form: still exactly once
  });

  it("O3: a wrong code maps otp_incorrect to its string; otp_locked disables the gate", async () => {
    let verifies = 0;
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      const u = String(url);
      const method = init?.method ?? "GET";
      if (method === "GET" && u.includes("/r/")) return jsonResponse({ authMode: "otp", maskedEmail: "a***@client.com" });
      if (method === "POST" && u.endsWith("/otp/request")) return jsonResponse({ maskedEmail: "a***@client.com", expiresAt: "t", reissued: false });
      if (method === "POST" && u.endsWith("/otp/verify")) {
        verifies++;
        if (verifies === 1) return jsonResponse({ code: "otp_incorrect", attemptsRemaining: 3 }, 403);
        return jsonResponse({ code: "otp_locked" }, 429);
      }
      throw new Error(`unexpected fetch ${method} ${u}`);
    });
    render(<Form baseUrl="http://x" recipientToken="rcp-otp-4" />);
    await waitFor(() => expect(screen.getByRole("button", { name: "Email me a code" })).toBeTruthy());
    await userEvent.click(screen.getByRole("button", { name: "Email me a code" }));
    await userEvent.type(await screen.findByLabelText("Six-digit code"), "111111");
    await userEvent.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Incorrect code. 3 left."));

    await userEvent.clear(screen.getByLabelText("Six-digit code"));
    await userEvent.type(screen.getByLabelText("Six-digit code"), "222222");
    await userEvent.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/Too many attempts/));
    expect((screen.getByLabelText("Six-digit code") as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Continue" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("S1: a save rejected with respondent_session_expired overlays the gate WITHOUT unmounting, then replays the SAME save after re-verify", async () => {
    vi.useFakeTimers();
    sessionStorage.setItem("pampas:rss", "rss-old");
    const putBodies: string[] = [];
    const putAuths: Array<string | undefined> = [];
    let putCalls = 0;
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      const u = String(url);
      const method = init?.method ?? "GET";
      if (method === "GET" && u.includes("/r/")) {
        // the stored session unlocks the verified view at load; it expires before the save
        return jsonResponse({ authMode: "otp", status: "started", form: pubForm(), verifiedEmail: "a***@client.com" });
      }
      if (method === "POST" && u.endsWith("/drafts")) return jsonResponse({ resumeToken: "rtok3", versionNumber: 1, startedAt: "t", testMode: false, prefill: {} }, 201);
      if (method === "PUT" && u.includes("/drafts/")) {
        putCalls++;
        putBodies.push(String(init?.body));
        putAuths.push(authOf(init));
        if (putCalls === 1) return jsonResponse({ code: "respondent_session_expired" }, 401);
        return jsonResponse({ updatedAt: "t" }, 200);
      }
      if (method === "POST" && u.endsWith("/otp/request")) return jsonResponse({ maskedEmail: "a***@client.com", expiresAt: "t", reissued: false });
      if (method === "POST" && u.endsWith("/otp/verify")) return jsonResponse({ session: "rss-new", expiresAt: "t" });
      throw new Error(`unexpected fetch ${method} ${u}`);
    });
    const onSessionChange = vi.fn();
    render(<Form baseUrl="http://x" recipientToken="rcp-otp-3" onSessionChange={onSessionChange} />);
    await tick();
    expect(document.querySelector(".pf-otp")).toBeNull(); // the stored session was tried first — no gate
    fireEvent.change(screen.getByLabelText(/Name/), { target: { value: "Ada" } });
    await vi.advanceTimersByTimeAsync(800); // debounce -> draft mint -> PUT #1 -> 401
    await tick();
    expect(putCalls).toBe(1);

    // gate floats over the mounted form — answers still in the DOM
    expect(document.querySelector(".pf-otp--overlay")).toBeTruthy();
    expect((screen.getByLabelText(/Name/) as HTMLInputElement).value).toBe("Ada");
    expect(onSessionChange).toHaveBeenCalledWith(null);
    expect(sessionStorage.getItem("pampas:rss")).toBeNull(); // the dead session was dropped

    fireEvent.click(screen.getByRole("button", { name: "Email me a code" }));
    await tick();
    fireEvent.change(screen.getByLabelText("Six-digit code"), { target: { value: "654321" } });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await tick();

    expect(document.querySelector(".pf-otp--overlay")).toBeNull();
    expect(onSessionChange).toHaveBeenLastCalledWith("rss-new");
    expect(sessionStorage.getItem("pampas:rss")).toBe("rss-new");
    expect(putCalls).toBe(2); // the stashed save replayed exactly once
    expect(putBodies[1]).toBe(putBodies[0]); // byte-identical PUT body — the SAME save
    expect(putAuths[1]).toBe("Respondent rss-new");
    await vi.advanceTimersByTimeAsync(60000);
    await tick();
    expect(putCalls).toBe(2); // nothing else replays, no retry storm
  });

  it("S2: a dead stored session at mount is cleared by the retried getRecipient and lands on the gate", async () => {
    sessionStorage.setItem("pampas:rss", "rss-dead");
    const gets: Array<string | undefined> = [];
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      const u = String(url);
      const method = init?.method ?? "GET";
      if (method === "GET" && u.includes("/r/")) {
        gets.push(authOf(init));
        if (authOf(init)) return jsonResponse({ code: "respondent_session_expired" }, 401);
        return jsonResponse({ authMode: "otp", maskedEmail: "a***@client.com" });
      }
      throw new Error(`unexpected fetch ${method} ${u}`);
    });
    render(<Form baseUrl="http://x" recipientToken="rcp-otp-5" />);
    await waitFor(() => expect(document.querySelector(".pf-otp")).toBeTruthy());
    expect(gets).toEqual(["Respondent rss-dead", undefined]); // tried first, then retried bare
    expect(sessionStorage.getItem("pampas:rss")).toBeNull();
    expect(screen.getByText(/a\*\*\*@client\.com/)).toBeTruthy();
  });

  it("S2b: a dead stored session is cleared even when the 401 lands before the adopted session renders", async () => {
    // CI hit this by timing alone (#2056). Outside act() React renders on a later task,
    // while the mocked 401 settles in microtasks, so the adoption and the clear land in
    // one render: the persist effect never saw a session held and "rss-dead" stayed stored.
    sessionStorage.setItem("pampas:rss", "rss-dead");
    fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => {
      if (authOf(init)) return jsonResponse({ code: "respondent_session_expired" }, 401);
      return jsonResponse({ authMode: "otp", maskedEmail: "a***@client.com" });
    });
    const g = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const wasAct = g.IS_REACT_ACT_ENVIRONMENT;
    g.IS_REACT_ACT_ENVIRONMENT = false;
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    try {
      root.render(<Form baseUrl="http://x" recipientToken="rcp-otp-6" />);
      await waitFor(() => expect(host.querySelector(".pf-otp")).toBeTruthy());
      expect(sessionStorage.getItem("pampas:rss")).toBeNull();
    } finally {
      root.unmount();
      host.remove();
      g.IS_REACT_ACT_ENVIRONMENT = wasAct;
    }
  });
});

describe("<Form> resume mode — /e resume links", () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    sessionStorage.clear();
    localStorage.clear();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("E1: resumeToken adopts the draft's definition and answers, then saves PUT to the SAME token — never a create", async () => {
    vi.useFakeTimers();
    const urls: string[] = [];
    let putCalls = 0;
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      const u = String(url);
      const method = init?.method ?? "GET";
      urls.push(`${method} ${u}`);
      if (method === "GET" && u.endsWith("/drafts/rtok-9")) {
        return jsonResponse({ status: "draft", formKey: "rf", versionNumber: 1, definition: rdef, answers: { name: "Saved Name" }, currentPageId: "p1", updatedAt: "t", startedAt: "t" });
      }
      if (method === "PUT" && u.endsWith("/drafts/rtok-9")) { putCalls++; return jsonResponse({ updatedAt: "t" }, 200); }
      throw new Error(`unexpected fetch ${method} ${u}`);
    });
    render(<Form baseUrl="http://x" resumeToken="rtok-9" />);
    await tick();
    expect((screen.getByLabelText(/Name/) as HTMLInputElement).value).toBe("Saved Name"); // adopted from the draft

    fireEvent.change(screen.getByLabelText(/Name/), { target: { value: "Edited" } });
    await vi.advanceTimersByTimeAsync(800); // debounce -> flush
    await tick();
    expect(putCalls).toBe(1); // saved against the SAME token
    expect(urls.filter((x) => x.startsWith("POST"))).toEqual([]); // no createDraft of any kind
  });

  it("E2: a submitted draft renders the resumeAlready card and no form", async () => {
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      const u = String(url);
      const method = init?.method ?? "GET";
      if (method === "GET" && u.endsWith("/drafts/rtok-10")) return jsonResponse({ status: "submitted" });
      throw new Error(`unexpected fetch ${method} ${u}`);
    });
    render(<Form baseUrl="http://x" resumeToken="rtok-10" />);
    await waitFor(() => expect(screen.getByText("This response was already submitted.")).toBeTruthy());
    expect(screen.queryByLabelText(/Name/)).toBeNull();
  });

  it("E3: the resume-link footer control sends POST /drafts/{token}/resume-link with the typed email and shows the sent copy", async () => {
    let sendUrl = ""; let sendBody: string | undefined;
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      const u = String(url);
      const method = init?.method ?? "GET";
      if (method === "GET" && u.endsWith("/drafts/rtok-11")) {
        return jsonResponse({ status: "draft", formKey: "rf", versionNumber: 1, definition: rdef, answers: {}, currentPageId: "p1", updatedAt: "t", startedAt: "t" });
      }
      if (method === "POST" && u.endsWith("/drafts/rtok-11/resume-link")) { sendUrl = u; sendBody = String(init?.body); return jsonResponse({ sent: true }); }
      throw new Error(`unexpected fetch ${method} ${u}`);
    });
    render(<Form baseUrl="http://x" resumeToken="rtok-11" />);
    await waitFor(() => expect(screen.getByLabelText(/Name/)).toBeTruthy());

    await userEvent.click(screen.getByRole("button", { name: "Save and continue later" }));
    await userEvent.type(screen.getByLabelText("Your email address"), "me@client.com");
    await userEvent.click(screen.getByRole("button", { name: "Email me a resume link" }));
    await waitFor(() => expect(sendUrl).toContain("/drafts/rtok-11/resume-link"));
    expect(JSON.parse(String(sendBody))).toEqual({ email: "me@client.com" });
    await waitFor(() => expect(screen.getByText(/Check your inbox/)).toBeTruthy());
  });

  it("E6: a resumed draft's stored hidden values drive logic, as they do at submit", async () => {
    const r = validateDefinition({
      schemaVersion: 1, pages: [{ id: "p1" }], variables: [], hiddenFields: ["plan"],
      screens: { thankYou: { title: "Thanks" } },
      fields: [{ id: "company", key: "company", type: "short_text", label: "Company", pageId: "p1", hiddenByDefault: true }],
      logic: [{ id: "r1", when: { all: [{ source: "hidden:plan", operator: "is", value: "pro" }] }, then: [{ action: "show", fieldId: "company" }] }],
    });
    if (!r.ok) throw new Error("hdef");
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      const u = String(url);
      const method = init?.method ?? "GET";
      if (method === "GET" && u.endsWith("/drafts/rtok-15")) {
        return jsonResponse({ status: "draft", formKey: "rf", versionNumber: 1, definition: r.definition, answers: {}, hidden: { plan: "pro" }, currentPageId: "p1", updatedAt: "t", startedAt: "t" });
      }
      throw new Error(`unexpected fetch ${method} ${u}`);
    });
    render(<Form baseUrl="http://x" resumeToken="rtok-15" />);
    await waitFor(() => expect(screen.getByLabelText(/Company/)).toBeTruthy());
  });

  it("E5: an OTP-owned draft 401s and the shell-provided recipientToken resolves the gate's masked email", async () => {
    const urls: string[] = [];
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      const u = String(url);
      const method = init?.method ?? "GET";
      urls.push(`${method} ${u}`);
      if (method === "GET" && u.endsWith("/drafts/rtok-13")) return jsonResponse({ code: "respondent_session_expired" }, 401);
      if (method === "GET" && u.endsWith("/r/rcp-x")) return jsonResponse({ authMode: "otp", maskedEmail: "a***@client.com" });
      throw new Error(`unexpected fetch ${method} ${u}`);
    });
    render(<Form baseUrl="http://x" resumeToken="rtok-13" recipientToken="rcp-x" />);
    await waitFor(() => expect(screen.getByText(/a\*\*\*@client\.com/)).toBeTruthy());
    expect(urls[0]).toContain("/drafts/rtok-13"); // resume mode loads via getDraft — the recipient token only powers the gate
    expect(screen.queryByLabelText(/Name/)).toBeNull(); // no-oracle: nothing of the form pre-verify
  });
});
