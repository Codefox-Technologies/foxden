"use client";

import { Button } from "@/packages/brand/react/controls";
import { readerStyle } from "@/lib/campaigns/reader-look";

/**
 * It names nobody: a customer may be reading it, and the company's name is one of the things that could not be
 * read.
 */
export default function PublicError({ error, retry }: { error: Error & { digest?: string }; retry: () => void }) {
  return (
    <main className="growth-signup growth-reader-page" style={readerStyle(null)}>
      <title>This page could not load</title>
      <section className="growth-signup-card" role="alert">
        <div className="growth-signup-done">
          <h1 className="growth-signup-title">This page could not load</h1>
          <p className="growth-signup-intro">Something went wrong on our side. Try again in a moment.</p>
        </div>
        <Button type="button" variant="primary" onClick={retry}>
          Try again
        </Button>
        {error.digest ? <p className="growth-signup-foot">Reference: {error.digest}</p> : null}
      </section>
    </main>
  );
}
