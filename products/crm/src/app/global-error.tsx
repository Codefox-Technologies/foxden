"use client";

import { useTheme } from "@brand/react/use-theme";
import { themeConfig } from "@/lib/theme";

/**
 * The last resort: a throw in the root layout itself, which no route-level
 * boundary can catch. It replaces the whole document, so it has to render its
 * own `<html>` and `<body>` and cannot use the app's fonts, providers or
 * translations — none of them are mounted at this point. Deliberately plain,
 * and styled inline for the same reason.
 *
 * Nor does the pre-paint theme script reach it, so the shared hook resolves
 * the stored choice itself: the class for the app CSS when that is still on
 * the page, `color-scheme` for the browser's own canvas, text and button
 * when it is not, and the hints a 60% mix of those two system colours,
 * which in the light scheme is the grey they always were.
 */
export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const { resolved: scheme } = useTheme(themeConfig);
  const hint = "color-mix(in srgb, CanvasText 60%, Canvas)";
  return (
    <html lang="en" className={scheme} style={{ colorScheme: scheme }}>
      <body style={{ fontFamily: "system-ui, sans-serif", margin: 0, padding: "4rem 1.5rem" }}>
        <main style={{ maxWidth: "28rem", margin: "0 auto" }}>
          <h1 style={{ fontSize: "1.5rem", fontWeight: 600, margin: 0, textWrap: "balance" }}>Fennec could not start</h1>
          <p style={{ marginTop: "0.5rem", color: hint, fontSize: "0.875rem" }}>
            Reload the page. If it keeps happening, send this reference to engineering.
          </p>
          {error.digest ? (
            <p style={{ marginTop: "0.75rem", fontFamily: "ui-monospace, monospace", fontSize: "0.75rem", color: hint }}>
              {error.digest}
            </p>
          ) : null}
          <button
            type="button"
            onClick={reset}
            style={{ marginTop: "1.5rem", padding: "0.5rem 1rem", fontSize: "0.875rem", cursor: "pointer" }}
          >
            Try again
          </button>
        </main>
      </body>
    </html>
  );
}
