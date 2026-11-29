"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import { RefreshCcw, AlertCircle } from "lucide-react";
import { Button, IconButton } from "@brand/react/controls";
import { toast, toastError } from "@brand/react/Toaster";
import { api } from "@/lib/api";
import { formatRelativeTime } from "@codefox/shared/format";
import { cn } from "@/lib/utils";
import { withBasePath } from "@codefox/shared/http/base-path";

const LAST_SYNCED_KEY = "recall.sync.lastSyncedAt";

export interface SyncButtonProps {
  /**
   * `icon` renders a compact ghost RefreshCcw button (24×24) — fits the
   * Sidebar header row. `labeled` renders a full secondary button with the
   * "Last synced" subtext underneath — fits the Settings Calendar card.
   */
  variant?: "icon" | "labeled";
  /**
   * Optional callback fired after a successful sync so the parent can
   * refresh its meetings list / calendar events. The button itself does not
   * know how to reload upstream state — it delegates.
   */
  onSynced?: () => void;
  /**
   * Server-side last-synced timestamp (e.g. from the calendar-events payload).
   * When provided (even as `null` = "never synced") it replaces the
   * localStorage fallback; a sync clicked in this session still wins while it
   * is fresher than the server value, so the subtext never regresses.
   */
  lastSyncedAt?: string | null;
  className?: string;
}

type SyncResponse = Awaited<ReturnType<typeof api.syncNow>>;

/** "just now" / "5m ago" / "2h ago" / "3d ago", then a short date past a week. */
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
    /* private-mode / quota — silent no-op, tooltip just won't survive refresh. */
  }
}

/**
 * Formats the post-sync toast: `"Synced N meetings · bot sent to M · P photos"`.
 * N counts what the sync actually touched (created + updated rows) — honest,
 * unlike the old dispatched-only count; the bot clause appears only when a bot
 * actually went out, and the photos clause only when the import ran. Kept as a
 * small pure function so the button body reads linearly.
 */
function formatToast(res: SyncResponse): string {
  const synced = res.calendar.created + res.calendar.updated;
  const parts: string[] = [`Synced ${synced} ${synced === 1 ? "meeting" : "meetings"}`];
  if (res.calendar.dispatched > 0) parts.push(`bot sent to ${res.calendar.dispatched}`);
  if (res.photos?.imported != null) parts.push(`${res.photos.imported} photos`);
  return parts.join(" · ");
}

/**
 * One-click surface for `POST /api/calendar/sync-now`. Two visual variants
 * share a single handler: `icon` for the Sidebar (compact 24×24 ghost), and
 * `labeled` for Settings and the calendar (a secondary button with its words;
 * when it last synced is its tooltip, as on the icon).
 *
 * The handler is idempotent — a double-click is harmless because the
 * underlying sync engine dedupes on `Meeting.calendarEventId`. `needsAuth`
 * responses navigate to the returned Google consent URL; other errors surface
 * inline as tooltip text and don't crash the button.
 */
export function SyncButton({
  variant = "icon",
  onSynced,
  lastSyncedAt,
  className,
}: SyncButtonProps) {
  const [loading, setLoading] = useState(false);
  const [lastSynced, setLastSynced] = useState<Date | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Server-fed callers (prop !== undefined) skip the localStorage seed — the
  // server value is authoritative across devices; localStorage remains the
  // fallback for callers that have no payload to read it from.
  useEffect(() => {
    if (lastSyncedAt !== undefined) return;
    setLastSynced(readLastSynced());
  }, [lastSyncedAt]);

  // Freshest-wins between the server timestamp and a sync clicked right here.
  const effectiveLastSynced = useMemo(() => {
    const fromProp =
      typeof lastSyncedAt === "string" ? new Date(lastSyncedAt) : null;
    const propDate =
      fromProp && !Number.isNaN(fromProp.getTime()) ? fromProp : null;
    if (propDate && lastSynced) return propDate > lastSynced ? propDate : lastSynced;
    return propDate ?? lastSynced;
  }, [lastSyncedAt, lastSynced]);

  const handleClick = useCallback(async () => {
    if (loading) return;
    setLoading(true);
    setError(null);
    try {
      const res = await api.syncNow();
      // Disconnected (or scope missing on a photo-explicit ask): the server
      // hands us the consent URL — bounce the browser there instead of
      // trying to render our own auth UX. The provider's screen is
      // authoritative, and the URL the server hands back already names which
      // provider this connection belongs to.
      if (res.needsAuth) {
        const url = res.connectUrl ?? "/api/calendar/connect";
        window.location.href = withBasePath(url);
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
  }, [loading, onSynced]);

  const tooltipText = loading
    ? "Syncing…"
    : error
      ? error
      : effectiveLastSynced
        ? // One phrasing for both variants: one fact, one voice.
          `Synced ${relTime(effectiveLastSynced)}`
        : "Sync now";

  const label = loading ? "Syncing…" : error ? "Retry sync" : "Sync now";

  if (variant === "icon") {
    return (
      <IconButton
        className={className}
        onClick={handleClick}
        disabled={loading}
        title={tooltipText}
        aria-label={loading ? "Syncing" : "Sync now"}
      >
        {error ? (
          <AlertCircle className="h-4 w-4 text-warning" aria-hidden="true" />
        ) : (
          <RefreshCcw
            className={cn("h-4 w-4", loading && "animate-spin")}
            aria-hidden="true"
          />
        )}
      </IconButton>
    );
  }

  // The freshness and any error ride in the tooltip, as the icon variant's do:
  // a line beneath the button pushed it off the row it sits in.
  return (
    <Button
      variant="secondary"
      size="sm"
      className={className}
      onClick={handleClick}
      disabled={loading}
      aria-label={label}
      title={tooltipText}
    >
      {error ? (
        <AlertCircle className="h-3.5 w-3.5 text-warning" aria-hidden="true" />
      ) : (
        <RefreshCcw
          className={cn("h-3.5 w-3.5", loading && "animate-spin")}
          aria-hidden="true"
        />
      )}
      <span>{label}</span>
    </Button>
  );
}
