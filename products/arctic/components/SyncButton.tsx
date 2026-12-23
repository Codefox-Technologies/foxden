"use client";
import { useCallback, useEffect, useState } from "react";
import { RefreshCcw, AlertCircle } from "lucide-react";
import { IconButton } from "@brand/react/controls";
import { toast, toastError } from "@brand/react/Toaster";
import { api } from "@/lib/api";
import { formatRelativeTime } from "@codefox/shared/format";
import { cn } from "@/lib/utils";
import { withBasePath } from "@codefox/shared/http/base-path";

const LAST_SYNCED_KEY = "recall.sync.lastSyncedAt";

export interface SyncButtonProps {
  onSynced?: () => void;
}

type SyncResponse = Awaited<ReturnType<typeof api.syncNow>>;

const relTime = (at: string | Date) => formatRelativeTime(at, { style: "narrow", dateAfterDays: 7 });

function readLastSynced(): Date | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(LAST_SYNCED_KEY);
    if (!raw) return null;
    const d = new Date(raw);
    return Number.isNaN(d.getTime()) ? null : d;
  } catch {
    return null;
  }
}

function writeLastSynced(date: Date): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(LAST_SYNCED_KEY, date.toISOString());
  } catch {
    /* Private mode or quota: the tooltip just does not survive a refresh. */
  }
}

/** N counts created and updated rows, not only dispatched ones; the bot part appears only when a bot went out. */
function formatToast(res: SyncResponse): string {
  const synced = res.calendar.created + res.calendar.updated;
  const parts: string[] = [`Synced ${synced} ${synced === 1 ? "meeting" : "meetings"}`];
  if (res.calendar.dispatched > 0) parts.push(`bot sent to ${res.calendar.dispatched}`);
  return parts.join(" · ");
}

/**
 * A double click is harmless: the sync dedupes on `Meeting.calendarEventId`. A connection that needs consent
 * again leads to the provider's screen.
 */
export function SyncButton({ onSynced }: SyncButtonProps) {
  const [loading, setLoading] = useState(false);
  const [lastSynced, setLastSynced] = useState<Date | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => setLastSynced(readLastSynced()), []);

  const handleClick = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.syncNow();
      if (res.needsAuth) {
        window.location.href = withBasePath(res.connectUrl ?? "/api/calendar/connect");
        return;
      }
      const now = new Date();
      setLastSynced(now);
      writeLastSynced(now);
      toast(formatToast(res), { tone: "success" });
      onSynced?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Sync failed");
      toastError("Sync failed", err);
    } finally {
      setLoading(false);
    }
  }, [onSynced]);

  return (
    <IconButton
      onClick={handleClick}
      disabled={loading}
      title={loading ? "Syncing…" : (error ?? (lastSynced ? `Synced ${relTime(lastSynced)}` : "Sync now"))}
      aria-label={loading ? "Syncing the calendar" : "Sync the calendar now"}
    >
      {error ? (
        <AlertCircle className="h-4 w-4 text-warning" aria-hidden="true" />
      ) : (
        <RefreshCcw className={cn("h-4 w-4", loading && "animate-spin")} aria-hidden="true" />
      )}
    </IconButton>
  );
}
