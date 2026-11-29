"use client";

import Link from "next/link";
import { EmptyState } from "@/packages/brand/react/feedback";

/**
 * The floor under a signed-in screen that throws while it draws (a read that failed, a bug). Without it a person got
 * Next's bare error page, with no rail and no way back; with it the rail, the palette and the bell stay (the (app)
 * layout is above this boundary) and the screen says what happened and what to do: try again, which draws the screen
 * afresh, or go home. Nothing a person wrote is lost by it: pages save as they are typed.
 */
export default function ScreenError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <div className="lib-page lib-not-found" role="alert">
      <EmptyState
        bare
        moment="error"
        headingLevel={1}
        title="This screen could not be drawn"
        hint={
          <>
            Nothing you wrote is lost: pages save as you type. Try again, and if it keeps happening tell whoever runs your library
            {error.digest ? <>, quoting reference <code>{error.digest}</code></> : null}.
          </>
        }
        action={
          <div className="lib-not-found-ways">
            <button type="button" className="fx-btn fx-btn-primary" onClick={reset}>
              Try again
            </button>
            <Link className="fx-btn" href="/">
              Go home
            </Link>
          </div>
        }
      />
    </div>
  );
}
