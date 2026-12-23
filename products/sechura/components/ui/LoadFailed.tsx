import { useEffect, type ReactNode } from "react";
import { catchError } from "next/error";
import { Alert } from "@/packages/brand/react/Notice";
import { reloadForStaleBuild } from "@/packages/brand/react/toast-store";

/** Says that the read failed, so it never looks like "nothing here". */
export function LoadFailed({ what, why, onRetry }: { what: string; why?: string | null; onRetry: () => void }) {
  return (
    <Alert tone="danger" size="sm" title={`${what} didn't load`} action={<button type="button" className="fx-btn fx-btn-sm" onClick={onRetry}>Try again</button>}>
      {why}
    </Alert>
  );
}

/**
 * Only the part that broke says so; the rest of the page, and what was being typed in it, stays. `draw` is for
 * a part whose place needs its own shape.
 */
export const PartBoundary = catchError(function PartBoundary({ what, onRetry, draw }: { what: string; onRetry?: () => void; draw?: (retry: () => void) => ReactNode }, { error, reset }) {
  useEffect(() => { reloadForStaleBuild(error); }, [error]);
  const retry = () => { onRetry?.(); reset(); };
  return draw ? draw(retry) : <LoadFailed what={what} why="Something went wrong on our side." onRetry={retry} />;
});
