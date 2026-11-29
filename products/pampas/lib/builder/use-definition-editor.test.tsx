// @vitest-environment jsdom
import { act } from "react";
import { render } from "@testing-library/react";
import { validateDefinition, type FormDefinition } from "@codefoxai/pampas-core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useDefinitionEditor } from "./use-definition-editor";
import { updateField, updateRule } from "./commands";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function definition(input: Record<string, unknown>): FormDefinition {
  const r = validateDefinition({ schemaVersion: 1, variables: [], hiddenFields: [], logic: [], screens: { thankYou: { title: "T" } }, ...input });
  if (!r.ok) throw new Error(JSON.stringify(r.issues));
  return r.definition;
}
const wait = (ms: number) => act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });

function mount(def: FormDefinition) {
  const api: { current: ReturnType<typeof useDefinitionEditor> | null } = { current: null };
  function Probe() { api.current = useDefinitionEditor("f1", { definition: def, revision: 1, keysLocked: true }); return null; }
  const view = render(<Probe />);
  return { api, view };
}

afterEach(() => { vi.unstubAllGlobals(); });

describe("useDefinitionEditor autosave", () => {
  it("sends a waiting edit when the editor unmounts inside the debounce (an in-app link)", async () => {
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => new Response(JSON.stringify({ revision: 2 }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const { api, view } = mount(definition({ pages: [{ id: "p1" }], fields: [{ id: "a", key: "a", type: "short_text", label: "A", pageId: "p1" }] }));
    act(() => api.current!.dispatch(updateField("a", { label: "Renamed" }, { keysLocked: true })));
    view.unmount();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const init = fetchMock.mock.calls[0][1];
    expect(init.keepalive).toBe(true);
    expect(JSON.parse(String(init.body)).definition.fields[0].label).toBe("Renamed");
  });

  it("an edit made while a save is in flight is sent when that save lands after the editor unmounts", async () => {
    let finishFirst: (() => void) | null = null;
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => {
      if (fetchMock.mock.calls.length === 1) await new Promise<void>((resolve) => { finishFirst = resolve; });
      return new Response(JSON.stringify({ revision: fetchMock.mock.calls.length + 1 }), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const { api, view } = mount(definition({ pages: [{ id: "p1" }], fields: [{ id: "a", key: "a", type: "short_text", label: "A", pageId: "p1" }] }));
    act(() => api.current!.dispatch(updateField("a", { label: "First" }, { keysLocked: true })));
    await wait(650);   // the first save is in flight
    expect(fetchMock).toHaveBeenCalledTimes(1);
    act(() => api.current!.dispatch(updateField("a", { label: "Second" }, { keysLocked: true })));
    view.unmount();    // an in-app link to another tab
    await act(async () => { finishFirst!(); });
    await wait(0);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const body = JSON.parse(String(fetchMock.mock.calls[1][1].body)) as { definition: FormDefinition; revision: number };
    expect(body.definition.fields[0].label).toBe("Second");
    expect(body.revision).toBe(2);
  });

  it("a refused save whose definition changed in flight sends the newer one, not its stale issues", async () => {
    const sent: FormDefinition[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as { definition: FormDefinition };
      sent.push(body.definition);
      await new Promise((resolve) => setTimeout(resolve, 100));
      return sent.length === 1
        ? new Response(JSON.stringify({ issues: [{ path: "fields.0.label", code: "x", message: "stale" }] }), { status: 422 })
        : new Response(JSON.stringify({ revision: 2 }), { status: 200 });
    }));
    const { api } = mount(definition({ pages: [{ id: "p1" }, { id: "p2" }], fields: [{ id: "a", key: "a", type: "yes_no", label: "A", pageId: "p1" }],
      logic: [{ id: "r", when: { all: [{ source: "field:a", operator: "is", value: true }] }, then: [{ action: "jump", pageId: "p2" }] }] }));
    act(() => api.current!.dispatch(updateField("a", { label: "First" }, { keysLocked: true })));
    await wait(650);   // the first save is in flight
    act(() => api.current!.dispatch(updateRule("r", { then: [{ action: "show", fieldId: "a" }] })));
    await wait(200);   // the refusal lands
    await wait(800);   // the newer definition's debounce runs out and its save lands
    expect(sent).toHaveLength(2);
    expect(sent[1].logic[0].then).toEqual([{ action: "show", fieldId: "a" }]);
    expect(api.current!.dirty).toBe(false);
    expect(Object.keys(api.current!.issuesByPath)).not.toContain("fields.0.label");
  });
});
