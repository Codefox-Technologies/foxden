"use client";
import Link from "next/link";
import { EmptyState } from "./components/States";

/** The floor under a screen that throws while it draws. A failed read is not this — each screen shows those itself
 *  (LoadFailed); what reaches here would otherwise be Next's bare error page, with no rail and no way back. A live
 *  call is not touched: the console's phone lives in the shell, above this boundary. */
export default function RouteError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <main className="fx-page cape-page" role="alert">
    <EmptyState moment="error" title="This screen stopped working"
      action={<><button type="button" className="fx-btn fx-btn-primary" onClick={reset}>Try again</button><Link className="fx-btn" href="/console">Back to the console</Link></>}>
      <p>Nothing was lost: calls, recordings and settings live on the server, so trying again is safe.</p>
      {error.digest && <p>Quote reference {error.digest} if you report this.</p>}
    </EmptyState>
  </main>;
}
