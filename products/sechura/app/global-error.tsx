"use client";

import { useEffect } from "react";
import { reloadForStaleBuild } from "@/packages/brand/react/toast-store";

/** The root layout is what failed, so nothing it brings (stylesheets, fonts) is there: every rule is inline. */
export default function GlobalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => { reloadForStaleBuild(error); }, [error]);
  return (
    <html lang="en-GB">
      <body style={{ margin: 0, minHeight: "100dvh", display: "grid", placeItems: "center", padding: "40px 24px", background: "Canvas", color: "CanvasText", fontFamily: "system-ui, sans-serif", lineHeight: 1.5 }}>
        <main style={{ maxWidth: "46ch", textAlign: "center" }}>
          <h1>This page could not start</h1>
          <p>What was saved is kept on the server, and reloading is safe. If this keeps happening, the app may be updating.{error.digest ? ` Reference ${error.digest}.` : ""}</p>
          <button type="button" onClick={reset} style={{ font: "inherit", padding: "8px 16px", cursor: "pointer" }}>Reload</button>
        </main>
      </body>
    </html>
  );
}
