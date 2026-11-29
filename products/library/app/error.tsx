"use client";

import { EmptyState } from "@/packages/brand/react/feedback";

/**
 * The floor under every screen outside the signed-in shell (sign-in, set a password, first setup, a room's pages)
 * that throws while it draws: the suite's one card, saying what happened and offering to try again, in place of Next's
 * bare error page. The signed-in screens have their own, inside the rail (app/(app)/error.tsx).
 */
export default function RouteError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <main className="fx-screen" role="alert">
      <section className="fx-card fx-screen-card">
        <EmptyState
          bare
          moment="error"
          headingLevel={1}
          title="This page could not be drawn"
          hint={
            <>
              Try again in a moment. If it keeps happening, tell whoever runs this library
              {error.digest ? <>, quoting reference <code>{error.digest}</code></> : null}.
            </>
          }
          action={
            <button type="button" className="fx-btn fx-btn-primary" onClick={reset}>
              Try again
            </button>
          }
        />
      </section>
    </main>
  );
}
