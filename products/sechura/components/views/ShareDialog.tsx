"use client";

import { Loading, Skeleton } from "@/packages/brand/react/Skeleton";
import { attempt } from "@/lib/ui/attempt";
import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { ShareLink, ShareState } from "@/lib/public/links";
import { CopyField } from "@/packages/brand/react/copy";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/packages/brand/react/Dialog";
import { toast } from "@/packages/brand/react/Toaster";
import { createPublicLinkAction, revokePublicLinkAction, shareStateAction, updatePublicLinkAction } from "@/app/(work)/public-link-actions";
import "@/app/sechura-public.css";

/**
 * A link the view has changed under is paused; saving here confirms the view as this dialog loaded it, and is
 * refused if it has changed again since.
 */
const STATE_TEXT: Record<ShareLink["state"], string> = {
  live: "Live", paused: "Paused: the view changed since it was shared. Check it, then resume it.",
  expired: "Expired", revoked: "Revoked", disabled: "Public links are turned off for this workspace.",
  view_gone: "This view or board is gone.", no_authority: "Whoever last confirmed it can no longer share this board. Save to confirm it as you.",
  unshowable: "This view can't be shown publicly any more. Change the view first.",
};

const inDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

export function ShareDialog({ boardKey, viewKey, viewName, open, onOpenChange }: {
  boardKey: string; viewKey: string; viewName: string; open: boolean; onOpenChange: (o: boolean) => void;
}) {
  const router = useRouter();
  const [state, setState] = useState<ShareState | null>(null);
  const [busy, setBusy] = useState(false);
  const [expiresOn, setExpiresOn] = useState("");
  const [never, setNever] = useState(false);
  const [password, setPassword] = useState("");
  const [usePassword, setUsePassword] = useState(false);
  const [allowSearch, setAllowSearch] = useState(false);
  const [allowCsv, setAllowCsv] = useState(false);
  const [embedAny, setEmbedAny] = useState(false);
  const [embed, setEmbed] = useState("");

  useEffect(() => {
    if (!open) return;
    setState(null);
    void attempt(shareStateAction({ board: boardKey, view: viewKey })).then((r) => {
      if (!r.ok || !r.data) { toast(r.error ?? "Couldn't load the link.", { tone: "danger" }); onOpenChange(false); return; }
      const l = r.data.link;
      setState(r.data);
      setExpiresOn(l?.expiresAt ? l.expiresAt.slice(0, 10) : inDays(r.data.defaultExpiryDays));
      setNever(!!l && !l.expiresAt);
      setUsePassword(!!l?.hasPassword);
      setPassword("");
      setAllowSearch(l?.allowSearch ?? false);
      setAllowCsv(l?.allowCsv ?? false);
      setEmbedAny(l?.embedAny ?? false);
      setEmbed(l?.embedOrigins.join("\n") ?? "");
    });
  }, [open, boardKey, viewKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const link = state?.link ?? null;
  const url = link && typeof window !== "undefined" ? `${window.location.origin}${link.path}` : "";
  const origins = embed.split(/[\s,]+/).filter(Boolean);

  async function save() {
    setBusy(true);
    const input = {
      board: boardKey, view: viewKey, definitionHash: state!.definitionHash, expiresOn: never ? null : !link && expiresOn === inDays(state!.defaultExpiryDays) ? undefined : expiresOn, allowSearch, allowCsv, embedAny: !usePassword && embedAny, embedOrigins: usePassword || embedAny ? [] : origins,
      // Unchanged unless typed: an existing password stays; turning it off removes it.
      ...(usePassword ? (password ? { password } : link?.hasPassword ? {} : { password: "" }) : { password: null }),
      // The link as this dialog loaded it; a save after someone else changed or replaced it is refused.
      ...(link ? { linkId: link.id, linkVersion: link.version } : {}),
    };
    const res = link ? await attempt(updatePublicLinkAction(input)) : await attempt(createPublicLinkAction(input));
    setBusy(false);
    if (!res.ok || !res.data) return void toast(res.code === "reauth_required" ? "Confirm it's you first (Settings → sign in again), then save." : res.error ?? "The link wasn't saved.", { tone: "danger" });
    setState((s) => (s ? { ...s, link: res.data! } : s));
    setPassword("");
    toast(!link ? "Public link created." : link.state === "paused" ? "The public link works again." : "Link updated.", { tone: "success" });
    router.refresh(); // the board says whether its link is on
  }

  async function revoke() {
    if (!link) return;
    setBusy(true);
    const res = await attempt(revokePublicLinkAction({ linkId: link.id }));
    setBusy(false);
    if (!res.ok) return void toast(res.error ?? "The link wasn't revoked.", { tone: "danger" });
    setState((s) => (s ? { ...s, link: null } : s));
    setExpiresOn(inDays(state!.defaultExpiryDays));
    setNever(false);
    setUsePassword(false);
    setPassword("");
    toast("Link revoked. It stops working at once.", { tone: "success" });
    router.refresh();
  }

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!busy) onOpenChange(o); }}>
      <DialogContent size="md" closeLabel="Close" dismissible={!busy}>
        <DialogTitle>Share “{viewName}” publicly</DialogTitle>
        <DialogDescription>
          Anyone with the link sees this view read-only: its rows and visible columns, never comments, files, history, people&apos;s emails or links to other boards.
        </DialogDescription>
        {!state ? <Loading label="Loading the link"><Skeleton height={36} /><Skeleton width="60%" height={14} /></Loading> : !state.enabled ? (
          <p className="sx-share-warn">Public links are turned off for this workspace.{state.isAdmin ? <> Turn them on in <Link href="/settings/sharing">Settings, Sharing</Link>.</> : " Ask a manager to turn them on."}</p>
        ) : !state.canShare ? (
          <p className="sx-share-warn">Only this board&apos;s owner{state.isAdmin ? "" : " or a manager"} can share its views publicly.</p>
        ) : state.problem ? (
          <p className="sx-share-warn">{state.problem}</p>
        ) : (
          <form className="sx-share" onSubmit={(e) => { e.preventDefault(); void save(); }}>
            {state.disclosures.length > 0 && (
              <ul className="sx-share-notes" aria-label="What this link also reveals">
                {state.disclosures.map((d) => <li key={d}>{d}</li>)}
              </ul>
            )}
            {link && (
              <>
                <div className="sx-share-row"><CopyField value={url} label="Public link" action="Copy link" /></div>
                <p className="sx-share-state" role="status">
                  {STATE_TEXT[link.state]} · Made by {link.createdBy} · {link.lastAccessAt ? `opened ${link.accesses} time${link.accesses === 1 ? "" : "s"} in the last 90 days` : "not opened in the last 90 days"}
                </p>
                {(link.embedAny || link.embedOrigins.length > 0) && (
                  <label className="wl-form-q">Embed snippet
                    <textarea className="fx-input" readOnly value={`<iframe src="${url}/embed" width="100%" height="600" style="border:0" referrerpolicy="no-referrer"></iframe>`} onFocus={(e) => e.currentTarget.select()} />
                  </label>
                )}
              </>
            )}
            <fieldset>
              <label className="wl-form-q">Expires
                <input className="fx-input" type="date" value={expiresOn} min={inDays(1)} disabled={never} onChange={(e) => setExpiresOn(e.target.value)} />
              </label>
              {state.isAdmin && <label className="wl-row"><input type="checkbox" checked={never} onChange={(e) => setNever(e.target.checked)} /> Never expires (managers only)</label>}
              <label className="wl-row"><input type="checkbox" checked={usePassword} onChange={(e) => setUsePassword(e.target.checked)} /> Ask for a password</label>
              {usePassword && (
                <label className="wl-form-q">{link?.hasPassword ? "New password (blank keeps the current one)" : "Password (8 characters or more)"}
                  <input className="fx-input" type="password" autoComplete="new-password" value={password} minLength={link?.hasPassword ? undefined : 8} maxLength={200} onChange={(e) => setPassword(e.target.value)} />
                </label>
              )}
              <label className="wl-row"><input type="checkbox" checked={allowSearch} onChange={(e) => setAllowSearch(e.target.checked)} /> Let visitors search this view</label>
              <label className="wl-row"><input type="checkbox" checked={allowCsv} onChange={(e) => setAllowCsv(e.target.checked)} /> Allow CSV download of this view</label>
              {!usePassword && <label className="wl-row"><input type="checkbox" checked={embedAny} onChange={(e) => setEmbedAny(e.target.checked)} /> Allow any site to embed this view</label>}
              {!usePassword && !embedAny && (
                <label className="wl-form-q">Sites allowed to embed it (one per line, like https://intranet.example.com; blank: none)
                  <textarea className="fx-input" value={embed} onChange={(e) => setEmbed(e.target.value)} />
                </label>
              )}
            </fieldset>
            <DialogFooter>
              {link && <button type="button" className="fx-btn fx-btn-ghost fx-btn-danger" disabled={busy} onClick={() => void revoke()}>Revoke link</button>}
              <span className="wl-spacer" />
              <button type="submit" className="fx-btn fx-btn-primary" disabled={busy}>{busy ? "Saving…" : link ? link.state === "paused" ? "Resume link" : "Save" : "Create public link"}</button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
