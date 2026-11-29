import type { ReactNode } from "react";
import Link from "next/link";
import { EmptyState } from "@/packages/brand/react/feedback";

/**
 * The three states every Cape screen draws the same way (the fourth, loading, is the brand's Skeleton shaped like the
 * content). Each is the brand's EmptyState, so the fox means what it means across the suite (fox-moments.ts):
 * - nothing here yet, or a filter that matched nothing → `EmptyState` itself (`filtered` for the second, `bare`
 *   inside a card);
 * - a read that failed → `LoadFailed`: what went wrong, and Try again. It is an alert, so a screen reader hears it;
 * - an address that names nothing (a removed call, list or campaign) → `NotFoundState`, with the way back.
 */
export { EmptyState };

export function LoadFailed({ title = "This didn’t load", message, onRetry, bare = false }: {
  title?: string; message?: ReactNode; onRetry?: () => void; bare?: boolean;
}) {
  return <div role="alert"><EmptyState moment="error" bare={bare} title={title} hint={message}
    action={onRetry && <button type="button" className="fx-btn" onClick={onRetry}>Try again</button>} /></div>;
}

export function NotFoundState({ title, message, back }: { title: string; message?: ReactNode; back: { href: string; label: string } }) {
  return <EmptyState moment="notFound" title={title} hint={message}
    action={<Link className="fx-btn fx-btn-primary" href={back.href}>{back.label}</Link>} />;
}
