"use client";

/*
 * A throw in the root layout itself, so nothing it imports can be relied on: every rule below is inline, with
 * no `fx-` class and no shared component.
 */
export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <html lang="en">
      <body
        style={{
          margin: 0,
          minHeight: "100dvh",
          display: "grid",
          placeItems: "center",
          padding: "40px 24px",
          background: "#fbfaf7",
          color: "#1c1a17",
          font: '400 16px/1.55 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif',
        }}
      >
        <main style={{ maxWidth: "46ch", textAlign: "center" }}>
          <h1 style={{ font: "600 24px/1.3 inherit", margin: "0 0 12px" }}>
            Culpeo could not start
          </h1>
          <p style={{ margin: "0 0 20px", color: "#5b554c" }}>
            Nothing was lost. Conversations, drafts and knowledge live on the
            server, so reloading is safe. If this keeps happening, the instance
            may be mid-restart or mid-deploy.
          </p>
          <button
            type="button"
            onClick={reset}
            style={{
              font: "600 15px/1 inherit",
              padding: "12px 20px",
              minHeight: 44,
              borderRadius: 10,
              border: "1px solid #1c1a17",
              background: "#1c1a17",
              color: "#fbfaf7",
              cursor: "pointer",
            }}
          >
            Try again
          </button>
          {error.digest && (
            <p style={{ margin: "20px 0 0", fontSize: 14, color: "#5b554c" }}>
              Quote reference {error.digest} if you report this.
            </p>
          )}
        </main>
      </body>
    </html>
  );
}
