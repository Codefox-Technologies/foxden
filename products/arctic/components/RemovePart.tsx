"use client";

import { useEffect, useState } from "react";
import { Eraser, Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { toastError } from "@brand/react/Toaster";

/**
 * Two clicks, not a dialog: the first arms it, and it disarms itself after a few seconds. Removal is for
 * everyone and cannot be undone, and the title says so.
 */
export function RemovePart({
  onRemove,
  label,
  revealClass,
}: {
  onRemove: () => Promise<void>;
  label: string;
  /** The `group-hover/<name>:opacity-100` utility that reveals it. */
  revealClass: string;
}) {
  const [armed, setArmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!armed) return;
    const t = setTimeout(() => setArmed(false), 4000);
    return () => clearTimeout(t);
  }, [armed]);

  const click = async () => {
    if (busy) return;
    if (!armed) {
      setError(null);
      setArmed(true);
      return;
    }
    setBusy(true);
    try {
      await onRemove();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't remove it");
      toastError("Couldn't remove it", e);
    } finally {
      setBusy(false);
      setArmed(false);
    }
  };

  return (
    <button
      type="button"
      onClick={click}
      aria-label={armed ? `Confirm: remove ${label} for everyone` : `Remove ${label} (beta)`}
      title={error ?? "Remove for everyone. Can't be undone. (Beta)"}
      className={cn(
        "inline-flex shrink-0 items-center gap-1 rounded px-0.5 text-xs transition-opacity focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring",
        armed || error ? "opacity-100 text-danger" : cn("opacity-0 text-muted-foreground hover:text-danger", revealClass),
      )}
    >
      {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <Eraser className="h-3 w-3" />}
      {armed && !busy && <span>Remove?</span>}
    </button>
  );
}
