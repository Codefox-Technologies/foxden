import Link from "next/link";
import { EmptyState } from "@/packages/brand/react/feedback";
import { FoxRun } from "@/packages/brand/react/FoxRun";

export const metadata = { title: "Not found" };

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
