"use client";
import Link from "next/link";
import { EmptyState } from "@/packages/brand/react/feedback";

/* The floor under a render that throws. Culpeo had none: an exception while
   drawing the inbox, knowledge, people or a settings screen escaped to Next's
   own error page, which carries no rail and no way back.

   This is not the same as a failed fetch. Those are handled where they happen,
   through `errorMessage` and the error branch of WorkspaceGate; a boundary
   cannot see them because they never throw during render. What reaches here is
   the other kind, and it wears WorkspaceGate's grammar on purpose so the two
   read as one product. */
export default function RouteError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <main className="loading-page">
      <EmptyState
        moment="error"
        title="This screen stopped working"
        action={
          <>
            <button className="fx-btn fx-btn-primary" onClick={reset} type="button">
              Try again
            </button>
            <Link className="fx-btn" href="/inbox">
              Back to the inbox
            </Link>
          </>
        }
      >
        <p>
          Nothing was lost. Conversations, drafts and knowledge live on the
          server, so reloading this screen is safe.
        </p>
        {error.digest && (
          <p className="muted">
            Quote reference {error.digest} if you report this.
          </p>
        )}
      </EmptyState>
    </main>
  );
}
