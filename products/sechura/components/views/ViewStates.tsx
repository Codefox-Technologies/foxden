"use client";

import { Alert } from "@/packages/brand/react/Notice";
import { EmptyState } from "@/packages/brand/react/feedback";

export interface ViewFilter { nouns: string; clear: () => void }

/**
 * `what` narrows the words to what the view draws (" with a location"). `strip`: one line above a grid that
 * stays drawn.
 */
export function NoMatch({ filter, what = "", strip = false, bare = false }: { filter: ViewFilter; what?: string; strip?: boolean; bare?: boolean }) {
  const title = `No ${filter.nouns}${what} match`;
  const clear = <button type="button" className="fx-btn fx-btn-sm" onClick={filter.clear}>Clear search and filters</button>;
  if (strip) return <Alert className="sx-view-note" tone="info" size="sm" action={clear}>{title} the search and filter.</Alert>;
  return <EmptyState filtered bare={bare} title={title} hint="Nothing on this board matches the search and filter." action={clear} />;
}

export function LoadFailed({ children, onRetry }: { children: string; onRetry: () => void }) {
  return (
    <Alert tone="danger" size="sm" live="assertive" action={<button type="button" className="fx-btn fx-btn-sm" onClick={onRetry}>Try again</button>}>
      {children}
    </Alert>
  );
}
