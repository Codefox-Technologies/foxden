import type { ReactNode } from "react";
import Link from "next/link";
import { EmptyState } from "@/packages/brand/react/feedback";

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
