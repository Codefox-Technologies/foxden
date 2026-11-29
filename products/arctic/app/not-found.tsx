import type { Metadata } from "next";
import Link from "next/link";
import { buttonClass } from "@brand/react/controls";
import { EmptyState } from "@brand/react/feedback";

export const metadata: Metadata = { title: "Not found" };

/**
 * Any address that names no Arctic page: a mistyped or cut-off link, or an old
 * bookmark. Wears the same paper, type and fox as the rest of the app, and
 * leads back to the Schedule.
 */
export default function NotFound() {
  return (
    <main className="mx-auto flex min-h-dvh max-w-xl items-center justify-center px-4">
      <EmptyState
        moment="notFound"
        headingLevel={2}
        title="Nothing is at this address"
        hint="The link may be mistyped or cut short, or the page was moved."
        action={
          <Link href="/" className={buttonClass({ size: "sm" })}>
            Back to the Schedule
          </Link>
        }
      />
    </main>
  );
}
