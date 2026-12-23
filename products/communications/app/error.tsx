"use client";
import Link from "next/link";
import { EmptyState } from "@/packages/brand/react/feedback";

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
