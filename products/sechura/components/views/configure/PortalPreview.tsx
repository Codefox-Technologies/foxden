"use client";

import { Loading, SkeletonText } from "@/packages/brand/react/Skeleton";
import { LoadFailed } from "@/components/views/ViewStates";
import { attempt } from "@/lib/ui/attempt";
import { useEffect, useState, type CSSProperties } from "react";
import { Eye, Lock } from "lucide-react";
import { formatDate, formatDateTime } from "@codefox/shared/format/index.ts";
import type { PortalPreview as Preview } from "@/lib/ui/portal-settings";
import { isLinkType, shownValue, type PortalFieldMeta } from "@/lib/portal/format";
import { countOf, headingOf, resolveLayout } from "@/lib/portal/layout";
import { portalPreviewAction } from "@/app/(work)/configure-actions";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/packages/brand/react/Dialog";
import { EmptyState } from "@/packages/brand/react/feedback";
import { Person } from "@/packages/brand/react/Avatar";
import { Select } from "@/components/ui/Select";
import { ColourChip } from "@/components/fields/ColourDot";
import { ICON_SM } from "@/components/ui/icons";

/**
 * The server reads the portal's own copy for that account and keeps only what the viewer can see themselves
 * (lib/ui/portal-settings.ts previewPortal), so this draws nothing a client of that account wouldn't see and
 * nothing the viewer couldn't open on the board. Values go through the portal's own formatter
 * (lib/portal/format.ts), so the words match.
 */
const ACTION_WORDS: Record<string, string> = { comment: "comment", upload: "upload files", approve: "approve", request: "raise requests", follow: "follow records" };

export function Cell({ field, value }: { field: PortalFieldMeta; value: unknown }) {
  const s = shownValue(field, value);
  switch (s.kind) {
    case "empty": return <span className="fx-sr-only">Empty</span>;
    case "text": return <span className="sx-preview-text">{s.text.length > 80 ? `${s.text.slice(0, 80)}…` : s.text}</span>;
    case "url": return <span>{s.text}</span>;
    case "date": return <span>{s.withTime ? formatDateTime(s.iso) : formatDate(s.iso)}{s.end ? ` to ${formatDate(s.end)}` : ""}</span>;
    case "stage": return <ColourChip colour={s.colour} label={s.label} />;
    case "chips": return <span className="wl-chips">{s.chips.map((c, i) => <ColourChip key={i} colour={c.colour} label={c.label} />)}</span>;
    case "people": return <span className="wl-chips">{s.people.map((p, i) => <Person key={`${p.id}-${i}`} name={p.name} size="xs" />)}</span>;
    case "files": return <span>{s.files.length === 1 ? s.files[0]!.name : `${s.files.length} files`}</span>;
    case "bool": return <span>{s.value ? "Yes" : <span className="wl-muted">No</span>}</span>;
    case "rating": return <span aria-label={`${s.value} of ${s.max}`}>{"★".repeat(s.value)}<span className="wl-muted">{"★".repeat(Math.max(0, s.max - s.value))}</span></span>;
  }
}

export function PortalPreview({ board, accounts, onClose }: { board: string; accounts: Array<{ id: string; name: string }>; onClose: () => void }) {
  const [account, setAccount] = useState(accounts[0]?.id ?? "");
  const [data, setData] = useState<Preview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (!account) return;
    let live = true;
    setError(null);
    void attempt(portalPreviewAction({ board, account })).then((r) => {
      if (!live) return;
      if (!r.ok || !r.data) { setData(null); return setError(r.error ?? "The preview can't be read."); }
      setData(r.data);
    });
    return () => { live = false; };
  }, [board, account, tick]);
  // A board whose copy is being rebuilt shows "being updated" to clients; look again shortly.
  useEffect(() => {
    if (!data?.shown || !data.updating) return;
    const t = setTimeout(() => setTick((n) => n + 1), 2000);
    return () => clearTimeout(t);
  }, [data]);

  const layout = data?.shown ? resolveLayout(data.fields, data.board.layout) : null;
  const cols = layout?.list ?? [];
  const links = data?.shown ? data.fields.filter((f) => isLinkType(f.type)) : [];
  return (
    <Dialog open onClose={onClose}>
      <DialogContent size="xl" className="sx-preview-dialog" aria-label="Preview as a client">
        <div className="sx-preview-top">
          <div>
            <DialogTitle>Preview as a client</DialogTitle>
            <DialogDescription>What a contact at this account sees of the board in your client portal.</DialogDescription>
          </div>
          <div className="sx-preview-pick">
            <Select label="Client account" value={account} options={accounts.map((a) => ({ id: a.id, label: a.name }))} onChange={setAccount} />
          </div>
        </div>

        <div className="sx-preview-frame" aria-live="polite"
          style={data?.brand.accent ? { "--fx-accent": data.brand.accent.accent, "--fx-accent-fill": data.brand.accent.fill, "--fx-accent-ink": data.brand.accent.ink } as CSSProperties : undefined}>
          <div className="sx-preview-bar">
            {data?.brand.logoUrl
              // eslint-disable-next-line @next/next/no-img-element
              ? <img className="sx-preview-logo" src={data.brand.logoUrl} alt="" />
              : <span className="sx-preview-mark" aria-hidden>{(data?.firm ?? "").trim().charAt(0).toUpperCase() || "·"}</span>}
            <span className="sx-preview-firm"><b>{data?.firm || "Your firm"}</b><small>Client portal</small></span>
            <span className="wl-spacer" />
            <span className="sx-preview-who">{data?.account ?? ""}</span>
          </div>
          <div className="sx-preview-body">
            {error ? <LoadFailed onRetry={() => setTick((n) => n + 1)}>{error}</LoadFailed>
              : !data ? <Loading label="Loading the preview"><SkeletonText lines={5} /></Loading>
              : !data.shown ? (
                <EmptyState title={`${data.account} doesn't see this board`}
                  hint="Clients see a board once it holds records of theirs that the records rule lets through, or once it takes their requests." />
              ) : data.updating ? (
                <EmptyState moment="waiting" title="Being updated" hint="Clients see this for a moment after a change, while the portal catches up." />
              ) : (
                <>
                  <div className="sx-preview-head">
                    <h3 className="sx-preview-title">{data.board.name}</h3>
                    <p className="sx-panel-note">{data.count === 0 ? "Nothing shared yet." : `${countOf(data.count, layout!.words).replace(/^\d+/, (n) => `${n}${data.more ? "+" : ""}`)} shared with ${data.account}.`}</p>
                  </div>
                  {data.rows.length > 0 && (
                    <div className="sx-preview-table-wrap">
                      <table className="sx-preview-table">
                        <thead><tr><th scope="col">{headingOf(layout!.words.item)}</th>{cols.map((f) => <th key={f.id} scope="col">{f.name}</th>)}</tr></thead>
                        <tbody>
                          {data.rows.map((r) => (
                            <tr key={r.id}>
                              <td><span className="sx-preview-item"><b>{r.title}</b><span className="wl-cell-id">{r.displayId}</span></span></td>
                              {cols.map((f) => <td key={f.id}><Cell field={f} value={r.values[f.id]} /></td>)}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                  <dl className="sx-preview-facts">
                    <div><dt>They can</dt><dd>{data.board.actions.length ? data.board.actions.map((a) => ACTION_WORDS[a] ?? a).join(", ") : "only look"}</dd></div>
                    {links.length > 0 && <div><dt>On each record</dt><dd>{links.map((f) => f.name).join(", ")}</dd></div>}
                    {data.board.requestForm && <div><dt>Request form</dt><dd>{data.board.requestForm.heading || "Raise a request"}{data.board.requestForm.fields.length ? `: ${data.board.requestForm.fields.join(", ")}` : ""}</dd></div>}
                  </dl>
                </>
              )}
          </div>
        </div>
        <p className="sx-preview-note">
          {data && !data.portalOn ? <><Lock {...ICON_SM} aria-hidden />The portal is off for the workspace, so nobody sees this yet. </> : <Eye {...ICON_SM} aria-hidden />}
          Read from the portal itself, and showing only what you can see yourself.
        </p>
      </DialogContent>
    </Dialog>
  );
}
