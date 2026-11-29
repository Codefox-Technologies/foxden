"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@brand/react/controls";
import { Icon } from "@brand/react/icons";

/** A same-page link can reuse cached data. Refresh explicitly reads the products. */
export function RefreshStatus({ compact = false }: { compact?: boolean }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  return <Button variant="secondary" size={compact ? "sm" : undefined} disabled={pending} aria-busy={pending} onClick={() => startTransition(() => router.refresh())}><Icon name="refresh" />{pending ? "Checking…" : "Check again"}</Button>;
}
