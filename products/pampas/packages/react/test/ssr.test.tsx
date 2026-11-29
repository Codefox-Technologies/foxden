// @vitest-environment node
// §6 SSR clause as a test: every field type × both layouts × the three modes renders via
// renderToString with no DOM and no fetch — effects don't run in SSR, so live mode (formKey
// + a baseUrl pointing nowhere) legitimately renders its loading shell, and a completed
// render proves nothing reads `window` or the network at render time.
import { describe, expect, it } from "vitest";
import { renderToString } from "react-dom/server";
import { Form } from "../src/index";
import { validateDefinition, FIELD_TYPES, type FormDefinition } from "@codefoxai/pampas-core";

const NOWHERE = "http://127.0.0.1:1"; // nothing listens here — only an effect could ever reach it

function allTypesDefinition(layout: "classic" | "focus"): FormDefinition {
  const fields = FIELD_TYPES.map((type, i) => ({
    id: `f${i}`, key: `k${i}`, type, label: type, pageId: "p1",
    options: ["select", "multi_select", "picture_choice", "ranking"].includes(type) ? [{ id: "a", label: "A" }] : undefined,
    rows: type === "matrix" ? [{ id: "r", label: "R" }] : undefined,
    columns: type === "matrix" ? [{ id: "c", label: "C" }] : undefined,
  }));
  const r = validateDefinition({ schemaVersion: 1, layout, pages: [{ id: "p1" }], fields, logic: [], variables: [], hiddenFields: [], screens: { thankYou: { message: "x" } } });
  if (!r.ok) throw new Error(JSON.stringify(r.issues));
  return r.definition;
}

const MATRIX = (["classic", "focus"] as const).flatMap((layout) =>
  (["preview", "live", "offline-first"] as const).map((mode) => ({ layout, mode })));

describe("SSR", () => {
  it.each(MATRIX)("keeps an every-field-type $layout definition window-safe on the server in $mode mode", ({ layout, mode }) => {
    const definition = allTypesDefinition(layout);
    const html = renderToString(
      mode === "preview" ? <Form definition={definition} mode="preview" />
      : mode === "offline-first" ? <Form definition={definition} formKey="ssr" baseUrl={NOWHERE} mode="offline-first" />
      : <Form formKey="ssr" baseUrl={NOWHERE} mode="live" />,
    );
    expect(html).toContain("pf-form");
    if (mode === "live") {
      // No definition prop in live mode and no effect ran to fetch one — the loading shell
      // is the correct server render.
      expect(html).toContain("pf-form--loading");
      return;
    }
    if (layout === "classic") {
      for (const type of FIELD_TYPES) expect(html).toContain(`pf-field--${type}`);
      // The six lazy widgets render their Suspense fallback under SSR — assert the
      // fallback class, never widget internals.
      expect(html).toContain("pf-field-loading");
    } else {
      expect(html).toContain("pf-form--focus");
      expect(html).toContain("pf-form--loading"); // FocusLayout is a lazy chunk — its fallback renders
    }
  });
});
