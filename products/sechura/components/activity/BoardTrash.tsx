"use client";

import { Loading, SkeletonText } from "@/packages/brand/react/Skeleton";
import { Alert } from "@/packages/brand/react/Notice";
import { EmptyState } from "@/packages/brand/react/feedback";
import { LoadFailed } from "@/components/views/ViewStates";
import { attempt } from "@/lib/ui/attempt";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { ArchiveRestore, Trash2 } from "lucide-react";
import { formatDateTime } from "@codefox/shared/format/index.ts";
import { boardTrashAction, purgeArchivedAction } from "@/app/(work)/activity-actions";
import { setArchivedAction } from "@/app/(work)/actions";
import { NESTED } from "@/components/record/nested";
import type { TrashPage } from "@/lib/core/activity/trash";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle, DrawerHeader } from "@/packages/brand/react/Dialog";
import { toast } from "@/packages/brand/react/Toaster";
import "./activity.css";

type Item = TrashPage["items"][number];

export function BoardTrash({ board, onClose, onOpen }: { board: string; onClose: () => void; onOpen: (id: string) => void }) {
  const router = useRouter();
  const [page, setPage] = useState<TrashPage>();
  const [cursor, setCursor] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [deleting, setDeleting] = useState<Item>();
  const [confirmTitle, setConfirmTitle] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [reading, setReading] = useState(true);
  const [unread, setUnread] = useState("");
  const [tries, setTries] = useState(0);
  useEffect(() => {
    let active = true;
    setReading(true);
    setUnread("");
    const timer = setTimeout(() => {
      void attempt(boardTrashAction({ board, search, cursor })).then(({ data, error }) => {
        if (!active) return;
        if (data) setPage((p) => p && cursor ? { ...data, items: [...p.items, ...data.items] } : data);
        else setUnread(error || "Couldn't load the trash.");
        setReading(false);
      });
    }, search && !cursor ? 200 : 0);
    return () => { active = false; clearTimeout(timer); };
  }, [board, search, cursor, tries]);

  async function change(row: Item, purge: boolean) {
    setBusy(true);
    setError("");
    try {
      const result = purge ? await attempt(purgeArchivedAction({ recordId: row.id, confirmTitle }))
        : await attempt(setArchivedAction({ recordId: row.id, archived: false }));
      if (!result.ok || !result.data) return setError(result.error || "Couldn't update the trash.");
      const gone = new Set("deleted" in result.data ? result.data.deleted.map((r) => r.id) : [row.id]);
      setDeleting(undefined);
      setPage((p) => p && { ...p, items: p.items.filter((r) => !gone.has(r.id)) });
      toast(`${row.displayId} ${purge ? "permanently deleted" : "restored"}.`, { tone: "success", description: "bookingClash" in result.data ? result.data.bookingClash : undefined });
      router.refresh();
    } catch { setError("Couldn't update the trash."); }
    finally { setBusy(false); }
  }
  const cancel = () => { if (!busy) { setDeleting(undefined); setError(""); } };
  return (
    <Dialog open onClose={onClose}>
      <DialogContent variant="drawer" side="right" size="lg" aria-label="Trash">
        <DrawerHeader title="Trash" subtitle="Archived records on this board" />
        <div className="sx-board-history">
          <input type="search" className="fx-input" aria-label="Search trash" placeholder="Search archived records" maxLength={200} disabled={busy}
            value={search} onChange={(e) => { setSearch(e.target.value); setCursor(null); setPage(undefined); }} />
          <div aria-busy={reading}>
            {page?.items.map((r) => <article key={r.id} className="sx-trash-row">
              <div className="sx-trash-record">
                <button type="button" className="fx-btn fx-btn-ghost fx-btn-sm sx-history-link" onClick={() => { onClose(); onOpen(r.id); }}>
                  {r.displayId} · {r.title}
                </button>
                {r.archivedAt && <div className="wl-muted">Archived {formatDateTime(r.archivedAt)}</div>}
              </div>
              {page.canRestore && <button type="button" className="fx-btn fx-btn-sm" disabled={busy || reading} onClick={() => void change(r, false)}>
                <ArchiveRestore size={16} aria-hidden />Restore
              </button>}
              {page.canPurge && <button type="button" className="fx-btn fx-btn-sm fx-btn-ghost fx-btn-danger" disabled={busy || reading}
                onClick={() => { setError(""); setConfirmTitle(""); setDeleting(r); }}>
                <Trash2 size={16} aria-hidden />Delete permanently
              </button>}
            </article>)}
          </div>
          {!deleting && error && <Alert tone="danger" size="sm" live="assertive">{error}</Alert>}
          {unread ? <LoadFailed onRetry={() => setTries((n) => n + 1)}>{unread}</LoadFailed>
            : reading ? <Loading label="Loading trash"><SkeletonText lines={3} /></Loading>
            : !page?.items.length && <EmptyState bare headingLevel={3} filtered={!!search} title={search ? "No archived records match" : "Trash is empty"}
                hint={search ? undefined : "A record archived on this board waits here until someone restores it."}
                action={search ? <button type="button" className="fx-btn fx-btn-sm" onClick={() => { setSearch(""); setCursor(null); setPage(undefined); }}>Clear search</button> : undefined} />}
          {page?.next && <button type="button" className="fx-btn" disabled={busy || reading} onClick={() => setCursor(page.next)}>Show more</button>}
        </div>
        {deleting && <Dialog open onClose={cancel}>
          <DialogContent {...NESTED} size="sm">
            <DialogTitle>Delete {deleting.displayId} permanently?</DialogTitle>
            <DialogDescription>All archived sub-items, files and history go with it. This cannot be undone. Live sub-items must be archived first.</DialogDescription>
            <label className="wl-form-q">Type “{deleting.title}” to confirm
              <input className="fx-input" value={confirmTitle} disabled={busy} autoComplete="off" onChange={(e) => setConfirmTitle(e.target.value)} />
            </label>
            {error && <Alert tone="danger" size="sm" live="assertive">{error}</Alert>}
            <DialogFooter>
              <button type="button" className="fx-btn fx-btn-ghost" onClick={cancel} disabled={busy}>Cancel</button>
              <button type="button" className="fx-btn fx-btn-danger" onClick={() => void change(deleting, true)} disabled={busy || confirmTitle !== deleting.title}>
                Delete permanently
              </button>
            </DialogFooter>
          </DialogContent>
        </Dialog>}
      </DialogContent>
    </Dialog>
  );
}
