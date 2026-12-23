"use client";

/**
 * The root layout itself failed, so none of its styles or fonts are there: every rule is inline. It names no
 * product, since a customer may be the one reading it.
 */
export default function GlobalError({ error }: { error: Error & { digest?: string } }) {
  return (
    <html lang="en-GB">
      <body style={{ margin: 0, minHeight: "100dvh", display: "grid", placeItems: "center", padding: "40px 24px", background: "Canvas", color: "CanvasText", fontFamily: "system-ui, sans-serif", lineHeight: 1.5 }}>
        <title>This page could not start</title>
        <main style={{ maxWidth: "46ch", textAlign: "center" }}>
          <h1>This page could not start</h1>
          <p>What was saved is kept, and reloading is safe. Try again in a moment.</p>
          <button type="button" onClick={() => window.location.reload()} style={{ font: "inherit", padding: "8px 16px", cursor: "pointer" }}>
            Reload
          </button>
          {error.digest ? <p>Reference: {error.digest}</p> : null}
        </main>
      </body>
    </html>
  );
}
