import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Form } from "../src/index";
import { validateDefinition } from "@codefoxai/pampas-core";
import { useState } from "react";

const def = (() => { const r = validateDefinition({ schemaVersion: 1, pages: [{ id: "p1" }, { id: "p2" }], variables: [], hiddenFields: [], screens: { thankYou: { title: "Thanks @{field.name}" } },
  fields: [
    { id: "name", key: "name", type: "short_text", label: "Name", pageId: "p1", required: true },
    { id: "ok", key: "ok", type: "yes_no", label: "Happy?", pageId: "p1" },
    { id: "why", key: "why", type: "long_text", label: "Why not?", pageId: "p1", hiddenByDefault: true },
    { id: "score", key: "score", type: "opinion_scale", label: "Score", pageId: "p2", scale: { min: 0, max: 10 } },
  ],
  logic: [{ id: "r", when: { all: [{ source: "field:ok", operator: "is", value: false }] }, then: [{ action: "show", fieldId: "why" }] }] }); if (!r.ok) throw new Error("def"); return r.definition; })();

describe("<Form> preview mode", () => {
  it("renders page 1 fields, hides logic-hidden fields, shows them on answer", async () => {
    render(<Form definition={def} mode="preview" />);
    expect(screen.getByLabelText(/Name/)).toBeTruthy();
    expect(screen.queryByLabelText(/Why not/)).toBeNull();
    // I5/I6: the yes_no group's accessible name comes from the shell's <span id> via
    // aria-labelledby on the <fieldset> (role="group"), and each radio's own name is its
    // own wrapping <label> text only — "No" must resolve to exactly one radio.
    expect(screen.getByRole("group", { name: /Happy/ })).toBeTruthy();
    expect(screen.getAllByRole("radio", { name: "No" })).toHaveLength(1);
    await userEvent.click(screen.getByRole("radio", { name: "No" }));
    expect(screen.getByLabelText(/Why not/)).toBeTruthy();
  });
  it("blocks Next on a missing required field, focuses the first error, then advances", async () => {
    const onPageChange = vi.fn();
    render(<Form definition={def} mode="preview" onPageChange={onPageChange} />);
    await userEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(screen.getByText("This field is required.")).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByLabelText(/Name/));
    await userEvent.type(screen.getByLabelText(/Name/), "Ada");
    await userEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(onPageChange).toHaveBeenCalledWith("p2", 1);
    expect(screen.getByText("Page 2 of 2", { selector: ".pf-page-eyebrow" })).toBeTruthy();
  });
  it("preview submit calls onSubmitted with a synthetic payload and renders the piped thank-you", async () => {
    const onSubmitted = vi.fn();
    render(<Form definition={def} mode="preview" onSubmitted={onSubmitted} />);
    await userEvent.type(screen.getByLabelText(/Name/), "Ada");
    await userEvent.click(screen.getByRole("button", { name: "Next" }));
    await userEvent.click(screen.getByRole("button", { name: "Submit" }));
    await waitFor(() => expect(onSubmitted).toHaveBeenCalled());
    // C1: the Submit button is type="submit" with no onClick of its own — a single click
    // must drive exactly one call through the form's onSubmit, not two.
    expect(onSubmitted).toHaveBeenCalledTimes(1);
    expect(onSubmitted.mock.calls[0][0]).toMatchObject({ responseId: "preview", answers: { name: "Ada" } });
    expect(screen.getByText("Thanks Ada")).toBeTruthy();
  });
  it("C3: an answer for a field hidden again by logic is dropped from validation and submission, not blocking it", async () => {
    const onSubmitted = vi.fn();
    render(<Form definition={def} mode="preview" onSubmitted={onSubmitted} />);
    await userEvent.type(screen.getByLabelText(/Name/), "Ada");
    // Answer "why" while it's visible (ok = No) ...
    await userEvent.click(screen.getByRole("radio", { name: "No" }));
    await userEvent.type(screen.getByLabelText(/Why not/), "reasons");
    // ... then flip back to Yes, which hides "why" again by logic (its own default is
    // hiddenByDefault) without clearing the in-memory answer.
    await userEvent.click(screen.getByRole("radio", { name: "Yes" }));
    expect(screen.queryByLabelText(/Why not/)).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Next" }));
    await userEvent.click(screen.getByRole("button", { name: "Submit" }));
    await waitFor(() => expect(onSubmitted).toHaveBeenCalled());
    expect(onSubmitted.mock.calls[0][0].answers).not.toHaveProperty("why");
    expect(onSubmitted.mock.calls[0][0].answers).toMatchObject({ name: "Ada", ok: true });
  });
  it("(d): a hiddenByDefault field revealed by logic IS included in the submitted answers", async () => {
    const onSubmitted = vi.fn();
    render(<Form definition={def} mode="preview" onSubmitted={onSubmitted} />);
    await userEvent.type(screen.getByLabelText(/Name/), "Ada");
    await userEvent.click(screen.getByRole("radio", { name: "No" })); // reveals "why"
    await userEvent.type(screen.getByLabelText(/Why not/), "reasons");
    await userEvent.click(screen.getByRole("button", { name: "Next" }));
    await userEvent.click(screen.getByRole("button", { name: "Submit" }));
    await waitFor(() => expect(onSubmitted).toHaveBeenCalled());
    expect(onSubmitted.mock.calls[0][0].answers).toMatchObject({ name: "Ada", ok: false, why: "reasons" });
  });
  it("implicit submission (Enter key) on a non-last page advances the page instead of submitting early", async () => {
    const onSubmitted = vi.fn();
    const onPageChange = vi.fn();
    const { container } = render(<Form definition={def} mode="preview" onSubmitted={onSubmitted} onPageChange={onPageChange} />);
    await userEvent.type(screen.getByLabelText(/Name/), "Ada");
    // jsdom doesn't simulate the browser's implicit-submission-on-Enter behavior itself, but
    // that behavior IS firing the form's native submit event — so dispatching it directly is
    // the correct way to exercise the same code path the browser would trigger.
    const form = container.querySelector("form")!;
    fireEvent.submit(form);
    await waitFor(() => expect(onPageChange).toHaveBeenCalledWith("p2", 1));
    expect(screen.getByText("Page 2 of 2", { selector: ".pf-page-eyebrow" })).toBeTruthy();
    expect(onSubmitted).not.toHaveBeenCalled();
  });
  it("implicit submission (Enter key) on a non-last page still runs that page's validation — a missing required field blocks it", async () => {
    const onPageChange = vi.fn();
    const { container } = render(<Form definition={def} mode="preview" onPageChange={onPageChange} />);
    const form = container.querySelector("form")!;
    fireEvent.submit(form); // "name" is required and empty
    expect(screen.getByText("This field is required.")).toBeTruthy();
    expect(onPageChange).not.toHaveBeenCalled();
  });
  it("implicit submission (Enter key) on the LAST page still submits, same as clicking Submit", async () => {
    const onSubmitted = vi.fn();
    const { container } = render(<Form definition={def} mode="preview" onSubmitted={onSubmitted} />);
    await userEvent.type(screen.getByLabelText(/Name/), "Ada");
    await userEvent.click(screen.getByRole("button", { name: "Next" }));
    const form = container.querySelector("form")!;
    fireEvent.submit(form);
    await waitFor(() => expect(onSubmitted).toHaveBeenCalledTimes(1));
  });
});

describe("<Form> page jumps", () => {
  const jumpDef = (pages: string[]) => { const r = validateDefinition({ schemaVersion: 1, pages: pages.map((id) => ({ id })), variables: [], hiddenFields: [], screens: { thankYou: { title: "T" } },
    fields: [
      { id: "cust", key: "cust", type: "yes_no", label: "Customer?", pageId: "p1" },
      { id: "acct", key: "acct", type: "short_text", label: "Account", pageId: "p2", required: true },
      { id: "c", key: "c", type: "short_text", label: "Comment", pageId: "p3" },
      ...(pages.includes("p4") ? [{ id: "d", key: "d", type: "short_text", label: "Last", pageId: "p4" }] : []),
    ],
    logic: [{ id: "r", when: { all: [{ source: "field:cust", operator: "is", value: false }] }, then: [{ action: "jump", pageId: "p3" }] }] }); if (!r.ok) throw new Error(JSON.stringify(r.issues)); return r.definition; };

  it("goes on past the jump target, and Back skips the jumped-over page", async () => {
    render(<Form definition={jumpDef(["p1", "p2", "p3", "p4"])} mode="preview" />);
    await userEvent.click(screen.getByRole("radio", { name: "No" }));
    await userEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(screen.getByLabelText(/Comment/)).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(screen.getByLabelText(/Last/)).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByLabelText(/Comment/)).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByRole("group", { name: /Customer/ })).toBeTruthy();
  });
  it("submits without the required field on a jumped-over page", async () => {
    const onSubmitted = vi.fn();
    render(<Form definition={jumpDef(["p1", "p2", "p3"])} mode="preview" onSubmitted={onSubmitted} />);
    await userEvent.click(screen.getByRole("radio", { name: "No" }));
    await userEvent.click(screen.getByRole("button", { name: "Next" }));
    await userEvent.click(screen.getByRole("button", { name: "Submit" }));
    await waitFor(() => expect(onSubmitted).toHaveBeenCalledTimes(1));
    expect(onSubmitted.mock.calls[0][0].answers).toEqual({ cust: false });
  });
});

const pdef = (() => { const r = validateDefinition({ schemaVersion: 1, pages: [{ id: "p1" }], variables: [], hiddenFields: [], screens: { thankYou: { title: "Thanks" } },
  fields: [
    { id: "email", key: "email", type: "email", label: "Email", pageId: "p1", prefillable: true },
    { id: "nick", key: "nick", type: "short_text", label: "Nickname", pageId: "p1" }, // NOT prefillable
    { id: "plan", key: "plan", type: "select", label: "Plan", pageId: "p1", prefillable: true, options: [{ id: "basic", label: "Basic" }, { id: "pro", label: "Pro" }] },
    { id: "score", key: "score", type: "opinion_scale", label: "Score", pageId: "p1", prefillable: true, scale: { min: 0, max: 10 } },
    { id: "ok", key: "ok", type: "yes_no", label: "Happy?", pageId: "p1", prefillable: true },
    { id: "when", key: "when", type: "date", label: "When", pageId: "p1", prefillable: true },
  ], logic: [] }); if (!r.ok) throw new Error("pdef"); return r.definition; })();

describe("<Form> prefill", () => {
  it("seeds a prefillable field's input from the prefill map", () => {
    render(<Form definition={pdef} mode="preview" prefill={{ email: "a@b.c" }} />);
    expect((screen.getByLabelText(/Email/) as HTMLInputElement).value).toBe("a@b.c");
  });
  it("ignores a param whose field is not prefillable", () => {
    render(<Form definition={pdef} mode="preview" prefill={{ nick: "Mallory" }} />);
    expect((screen.getByLabelText(/Nickname/) as HTMLInputElement).value).toBe("");
  });
});

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

const sdef = (() => { const r = validateDefinition({ schemaVersion: 1, pages: [{ id: "p1" }], variables: [], hiddenFields: [], screens: { thankYou: { title: "Thanks" } },
  fields: [{ id: "name", key: "name", type: "short_text", label: "Name", pageId: "p1", required: true }], logic: [] }); if (!r.ok) throw new Error("sdef"); return r.definition; })();

describe("<Form> captcha seam", () => {
  afterEach(() => { vi.unstubAllGlobals(); });
  const renderCaptcha = (ctx: { provider: "turnstile" | "hcaptcha"; siteKey: string; onToken(token: string): void }) => (
    <button type="button" onClick={() => ctx.onToken("tok-123")}>solve {ctx.provider} {ctx.siteKey}</button>
  );

  it("captcha_required from submit surfaces the message, mounts the widget, and the token rides the retried submit body", async () => {
    const submitBodies: Record<string, unknown>[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      const u = String(url); const method = init?.method ?? "GET";
      if (method === "GET" && u.includes("/forms/")) return jsonResponse({ key: "cap2", versionNumber: 1, definition: sdef, closed: false, captcha: { provider: "turnstile", siteKey: "sk2", mode: "on_signal" } });
      if (method === "POST" && u.endsWith("/drafts")) return jsonResponse({ resumeToken: "tok1", versionNumber: 1, startedAt: "t", testMode: false }, 201);
      if (method === "POST" && u.endsWith("/submit")) {
        submitBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        if (submitBodies.length === 1) return jsonResponse({ code: "captcha_required" }, 403);
        return jsonResponse({ responseId: "r1", rightsToken: "rt", thankYou: {} }, 201);
      }
      if (method === "PUT") return jsonResponse({ updatedAt: "t" }, 200);
      throw new Error(`unexpected fetch ${method} ${u}`);
    }));
    render(<Form baseUrl="http://x" formKey="cap2" mode="live" renderCaptcha={renderCaptcha} />);
    await waitFor(() => expect(screen.getByLabelText(/Name/)).toBeTruthy());
    expect(screen.queryByRole("button", { name: /solve/ })).toBeNull(); // on_signal: nothing until the server asks
    await userEvent.type(screen.getByLabelText(/Name/), "Ada");
    await userEvent.click(screen.getByRole("button", { name: "Submit" }));
    await waitFor(() => expect(screen.getByText("Please complete the verification, then submit again.")).toBeTruthy());
    expect(submitBodies[0]).not.toHaveProperty("captchaToken");
    await userEvent.click(screen.getByRole("button", { name: "solve turnstile sk2" }));
    await userEvent.click(screen.getByRole("button", { name: "Submit" }));
    await waitFor(() => expect(document.querySelector(".pf-thankyou")).toBeTruthy());
    expect(submitBodies[1]).toMatchObject({ captchaToken: "tok-123" });
  });

  it("a rejected token is spent: the widget remounts and the next submit waits for a fresh token", async () => {
    const submitBodies: Record<string, unknown>[] = [];
    let mounts = 0;
    function Widget({ onToken }: { onToken(token: string): void }) {
      const [n] = useState(() => ++mounts);
      return <button type="button" onClick={() => onToken(`tok-${n}`)}>solve</button>;
    }
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      const u = String(url); const method = init?.method ?? "GET";
      if (method === "GET" && u.includes("/forms/")) return jsonResponse({ key: "cap3", versionNumber: 1, definition: sdef, closed: false, captcha: { provider: "turnstile", siteKey: "sk3", mode: "always" } });
      if (method === "POST" && u.endsWith("/drafts")) return jsonResponse({ resumeToken: "tok1", versionNumber: 1, startedAt: "t", testMode: false }, 201);
      if (method === "POST" && u.endsWith("/submit")) {
        submitBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        if (submitBodies.length < 3) return jsonResponse({ code: "captcha_required" }, 403);
        return jsonResponse({ responseId: "r1", rightsToken: "rt", thankYou: {} }, 201);
      }
      if (method === "PUT") return jsonResponse({ updatedAt: "t" }, 200);
      throw new Error(`unexpected fetch ${method} ${u}`);
    }));
    render(<Form baseUrl="http://x" formKey="cap3" mode="live" renderCaptcha={(ctx) => <Widget onToken={ctx.onToken} />} />);
    await waitFor(() => expect(screen.getByRole("button", { name: "solve" })).toBeTruthy());
    await userEvent.type(screen.getByLabelText(/Name/), "Ada");
    await userEvent.click(screen.getByRole("button", { name: "solve" }));
    await userEvent.click(screen.getByRole("button", { name: "Submit" }));
    await waitFor(() => expect(submitBodies).toHaveLength(1));
    expect(submitBodies[0]).toMatchObject({ captchaToken: "tok-1" });
    await waitFor(() => expect(mounts).toBe(2)); // a fresh widget for a fresh token
    // Submitting again before solving the new widget sends no token rather than the spent one.
    await userEvent.click(screen.getByRole("button", { name: "Submit" }));
    await waitFor(() => expect(submitBodies).toHaveLength(2));
    expect(submitBodies[1]).not.toHaveProperty("captchaToken");
    await userEvent.click(screen.getByRole("button", { name: "solve" }));
    await userEvent.click(screen.getByRole("button", { name: "Submit" }));
    await waitFor(() => expect(document.querySelector(".pf-thankyou")).toBeTruthy());
    expect(submitBodies[2]).toMatchObject({ captchaToken: "tok-2" });
  });

  it("an empty token from the widget (expired or errored) clears the one it held", async () => {
    const submitBodies: Record<string, unknown>[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      const u = String(url); const method = init?.method ?? "GET";
      if (method === "GET" && u.includes("/forms/")) return jsonResponse({ key: "cap4", versionNumber: 1, definition: sdef, closed: false, captcha: { provider: "hcaptcha", siteKey: "sk4", mode: "always" } });
      if (method === "POST" && u.endsWith("/drafts")) return jsonResponse({ resumeToken: "tok1", versionNumber: 1, startedAt: "t", testMode: false }, 201);
      if (method === "POST" && u.endsWith("/submit")) { submitBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>); return jsonResponse({ code: "captcha_required" }, 403); }
      if (method === "PUT") return jsonResponse({ updatedAt: "t" }, 200);
      throw new Error(`unexpected fetch ${method} ${u}`);
    }));
    render(<Form baseUrl="http://x" formKey="cap4" mode="live" renderCaptcha={(ctx) => <>
      <button type="button" onClick={() => ctx.onToken("tok-live")}>solve</button>
      <button type="button" onClick={() => ctx.onToken("")}>expire</button>
    </>} />);
    await waitFor(() => expect(screen.getByRole("button", { name: "solve" })).toBeTruthy());
    await userEvent.type(screen.getByLabelText(/Name/), "Ada");
    await userEvent.click(screen.getByRole("button", { name: "solve" }));
    await userEvent.click(screen.getByRole("button", { name: "expire" }));
    await userEvent.click(screen.getByRole("button", { name: "Submit" }));
    await waitFor(() => expect(submitBodies).toHaveLength(1));
    expect(submitBodies[0]).not.toHaveProperty("captchaToken");
  });
});

describe("<Form> session-expiry OTP overlay", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    sessionStorage.clear();
  });

  it("is a trapped modal that ignores Escape, restores focus, and replays the failed save once", async () => {
    sessionStorage.setItem("pampas:rss", "rss-old");
    let saves = 0;
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      const u = String(url);
      const method = init?.method ?? "GET";
      if (method === "GET" && u.includes("/r/")) {
        return jsonResponse({ authMode: "otp", status: "started", form: { key: "otp-overlay", versionNumber: 1, definition: sdef, closed: false }, verifiedEmail: "a***@client.com" });
      }
      if (method === "POST" && u.endsWith("/drafts")) {
        return jsonResponse({ resumeToken: "otp-draft", versionNumber: 1, startedAt: "t", testMode: false, prefill: {} }, 201);
      }
      if (method === "PUT" && u.endsWith("/drafts/otp-draft")) {
        saves += 1;
        return saves === 1
          ? jsonResponse({ code: "respondent_session_expired" }, 401)
          : jsonResponse({ updatedAt: "t" });
      }
      if (method === "POST" && u.endsWith("/otp/request")) {
        return jsonResponse({ maskedEmail: "a***@client.com", expiresAt: "t", reissued: false });
      }
      if (method === "POST" && u.endsWith("/otp/verify")) {
        return jsonResponse({ session: "rss-new", expiresAt: "t" });
      }
      throw new Error(`unexpected fetch ${method} ${u}`);
    }));

    render(<Form baseUrl="http://x" recipientToken="rcp-overlay" />);
    const answer = await screen.findByLabelText(/Name/);
    await userEvent.type(answer, "Ada");

    const dialog = await screen.findByRole("dialog", { name: "Confirm it's you" }, { timeout: 3000 });
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    const request = screen.getByRole("button", { name: "Email me a code" });
    await waitFor(() => expect(document.activeElement).toBe(request));
    await userEvent.tab();
    expect(document.activeElement).toBe(request);

    await userEvent.click(request);
    const code = await screen.findByLabelText("Six-digit code");
    await waitFor(() => expect(document.activeElement).toBe(code));
    await userEvent.tab();
    // Continue stays reachable with an empty code (it answers with a field error); the resend
    // waits out the server's cooldown, disabled and so out of the trap's cycle.
    const verify = screen.getByRole("button", { name: "Continue" });
    expect(document.activeElement).toBe(verify);
    expect(screen.getByRole("button", { name: /^Send a new code in \d+s$/ })).toHaveProperty("disabled", true);
    await userEvent.tab();
    expect(document.activeElement).toBe(code);
    await userEvent.tab({ shift: true });
    expect(document.activeElement).toBe(verify);
    await userEvent.tab();
    expect(document.activeElement).toBe(code);

    await userEvent.keyboard("{Escape}");
    expect(screen.getByRole("dialog", { name: "Confirm it's you" })).toBe(dialog);

    await userEvent.type(code, "654321");
    await userEvent.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(answer);
    await waitFor(() => expect(saves).toBe(2));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(saves).toBe(2);
  });
});
