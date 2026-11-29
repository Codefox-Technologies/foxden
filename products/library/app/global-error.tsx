"use client";

/**
 * The boundary of last resort: a throw in the root layout itself. Nothing the root layout brings can be relied on
 * here (not the brand stylesheets, not the fonts, not the fox), because the root layout is what failed, so every rule
 * is inline and the colours are the browser's own (Canvas and CanvasText), never a class or a shared component.
 */
export default function GlobalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <html lang="en">
      <body style={{ margin: 0, minHeight: "100dvh", display: "grid", placeItems: "center", padding: "40px 24px", background: "Canvas", color: "CanvasText", fontFamily: "ui-sans-serif, system-ui, sans-serif", lineHeight: 1.55 }}>
        <main style={{ maxWidth: "46ch", textAlign: "center" }}>
          <h1 style={{ margin: "0 0 12px" }}>Vulpes Library could not start</h1>
          <p style={{ margin: "0 0 20px" }}>
            Nothing you wrote is lost: pages are kept on the server. Reloading is safe. If this keeps happening, the library may be restarting or updating.
            {error.digest ? ` Reference ${error.digest}.` : ""}
          </p>
          <button type="button" onClick={reset} style={{ font: "inherit", padding: "8px 16px", cursor: "pointer" }}>
            Reload
          </button>
        </main>
      </body>
    </html>
  );
}
