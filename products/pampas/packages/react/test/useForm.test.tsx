import { act, renderHook, waitFor } from "@testing-library/react";
import { validateDefinition } from "@codefoxai/pampas-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useForm } from "../src/index";

const def = (() => {
  const r = validateDefinition({
    schemaVersion: 1,
    pages: [{ id: "p1" }, { id: "p2" }],
    variables: [],
    hiddenFields: [],
    screens: { thankYou: { title: "Thanks @{field.name}", message: "See you soon" } },
    fields: [
      { id: "name", key: "name", type: "short_text", label: "Name", pageId: "p1", required: true },
      { id: "ok", key: "ok", type: "yes_no", label: "Happy?", pageId: "p1" },
      { id: "why", key: "why", type: "long_text", label: "Why not?", pageId: "p1", hiddenByDefault: true, required: true },
      { id: "score", key: "score", type: "opinion_scale", label: "Score", pageId: "p2", scale: { min: 0, max: 10 } },
    ],
    logic: [{ id: "r", when: { all: [{ source: "field:ok", operator: "is", value: false }] }, then: [{ action: "show", fieldId: "why" }] }],
  });
  if (!r.ok) throw new Error(JSON.stringify(r.issues));
  return r.definition;
})();

describe("useForm — preview controller", () => {

  it("visible and required react to a show-rule", () => {
    const { result } = renderHook(() => useForm({ definition: def, mode: "preview" }));
    expect(result.current.visible.has("why")).toBe(false);
    expect(result.current.required.has("why")).toBe(false);
    act(() => { result.current.setAnswer("ok", false); });
    expect(result.current.visible.has("why")).toBe(true);
    expect(result.current.required.has("why")).toBe(true);
  });

  it("submit in preview resolves and fires onSubmitted with the would-be payload", async () => {
    const onSubmitted = vi.fn();
    const { result } = renderHook(() => useForm({ definition: def, mode: "preview", onSubmitted }));
    act(() => { result.current.setAnswer("name", "Ada"); });
    await act(async () => { await result.current.submit(); });
    expect(onSubmitted).toHaveBeenCalledTimes(1);
    expect(onSubmitted.mock.calls[0][0]).toMatchObject({
      responseId: "preview",
      rightsToken: "preview",
      thankYou: { title: "Thanks Ada", message: "See you soon" },
      answers: { name: "Ada" },
    });
    expect(result.current.status).toBe("done");
  });
});

describe("useForm — live loading and PampasProvider", () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    fetchMock = vi.fn(async () => new Response(
      JSON.stringify({ key: "contact", versionNumber: 1, definition: def, closed: false }),
      { status: 200, headers: { "content-type": "application/json" } },
    ));
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  it("status walks loading -> ready as the live definition resolves", async () => {
    const { result } = renderHook(() => useForm({ formKey: "contact", baseUrl: "https://opt.example" }));
    expect(result.current.status).toBe("loading");
    await waitFor(() => expect(result.current.status).toBe("ready"));
    expect(result.current.pages).toHaveLength(2);
    expect(String(fetchMock.mock.calls[0][0])).toBe("https://opt.example/api/public/forms/contact");
  });
});
