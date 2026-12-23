import type { ReactNode } from "react";

export function ErrorNotice({
  children,
  retryLabel,
  onRetry,
  after,
}: {
  children: ReactNode;
  /** Say what retrying does: "Reload source" beats "Try again" twice on a page. */
  retryLabel: string;
  onRetry: () => void;
  /** Anything that belongs under the button, e.g. a reconnect explanation. */
  after?: ReactNode;
}) {
  return (
    <div className="inline-error" role="alert">
      <p>{children}</p>
      <button className="fx-btn" type="button" onClick={onRetry}>
        {retryLabel}
      </button>
      {after}
    </div>
  );
}
