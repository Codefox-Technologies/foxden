import Link from "next/link";
import { EmptyState } from "@/packages/brand/react/feedback";
import { FoxRun } from "@/packages/brand/react/FoxRun";

export const metadata = { title: "Not found" };

/* A mistyped address, or a conversation or inbox that has since been removed.

   The fox comes from the moment, not from a gesture we liked: `notFound` is
   the suite's word for "there is nothing at this address" (fox-moments.ts),
   and its gesture is `hide`. This page used to ask for `search` on the
   reasoning that nothing is broken here — true, but `search` is the grammar's
   `noMatches`, the fox for a filter that matched nothing, so a 404 wore the
   fox of an empty search result.

   A hiding fox is also the one that pays: it ducks behind its edge as the
   pointer comes near, and catching it anyway is the "Found you" trick
   (fox-game.ts). That is the whole Easter egg here — the brand package's
   game, reached by asking for the right moment.

   `FoxRun` is mounted for the same reason it is mounted in the staff shell
   (SuiteKeys): typing "fox" opens the hidden run. This page is the one screen
   outside `AppShell`, so without it the only place a person idles long enough
   to try was the one place that could not hear them. Nothing points at it. */
export default function NotFound() {
  return (
    <main className="loading-page">
      <EmptyState
        moment="notFound"
        title="That page is not here"
        action={
          <Link className="fx-btn fx-btn-primary" href="/inbox">
            Back to the inbox
          </Link>
        }
      >
        <p>
          The address may be mistyped, or the conversation or inbox it pointed
          at may have been removed.
        </p>
      </EmptyState>
      <FoxRun />
    </main>
  );
}
