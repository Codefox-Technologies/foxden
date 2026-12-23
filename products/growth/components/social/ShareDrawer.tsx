"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { answerOf, useHeld } from "@/components/shell/answers";
import { CopyField } from "@/packages/brand/react/copy";
import { Button, Chip } from "@/packages/brand/react/controls";
import { Drawer, DrawerHeader } from "@/packages/brand/react/Dialog";
import { Icon } from "@/packages/brand/react/icons";
import { Textarea } from "@/packages/brand/react/inputs";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { Alert } from "@/packages/brand/react/Notice";
import { Segmented } from "@/packages/brand/react/Filter";
import { toast } from "@/packages/brand/react/Toaster";
import { SHARE_DAYS, SHARE_DEFAULT_DAYS } from "@/lib/social/share-words";

export interface ShareLinkItem {
  id: string;
  state: "waiting" | "on" | "ended" | "off";
  days: number;
  endsAt: string | null;
  createdAt: string;
  madeBy: string;
  byAgent: boolean;
  note: string;
  reason: string | null;
  changed: boolean;
}

type Answer = { error?: string; notice?: string; url?: string };
export interface ShareActions {
  create: (postId: string, input: { days: number; seen: string }) => Promise<Answer>;
  release: (linkId: string, input: { seen: string }) => Promise<Answer>;
  refresh: (linkId: string, input: { seen: string }) => Promise<Answer>;
  revoke: (linkId: string, input: { reason?: string }) => Promise<Answer>;
}

const STATE = { waiting: { label: "Waiting", tone: "warning" }, on: { label: "On", tone: "success" }, ended: { label: "Ended", tone: "neutral" }, off: { label: "Off", tone: "neutral" } } as const;

/** An address is shown once, when it is made or released: only its print is kept. */
export function ShareDrawer({ postId, postName, seen, links, mayShare, actions }: { postId: string; postName: string; /** The print of the post this page drew: a release is bound to it. */ seen: string; links: ShareLinkItem[]; mayShare: boolean; actions: ShareActions }) {
  const [open, setOpen] = useState(false);
  const [days, setDays] = useState<string>(String(SHARE_DEFAULT_DAYS));
  const [made, setMade] = useState<string | null>(null);
  const [turnDown, setTurnDown] = useState<{ id: string; reason: string } | null>(null);
  const [pending, start] = useTransition();
  const held = useHeld(pending);
  const router = useRouter();

  // A link to the post's `#share` (the bell, "Waiting for you") opens the drawer, also from the post itself.
  useEffect(() => {
    const named = () => {
      if (window.location.hash === "#share") setOpen(true);
    };
    named();
    window.addEventListener("hashchange", named);
    return () => window.removeEventListener("hashchange", named);
  }, []);
  const run = (task: () => Promise<Answer>) =>
    start(async () => {
      const done = await answerOf(task());
      if (done.error) toast(done.error, { tone: "danger" });
      else {
        if (done.url) setMade(done.url);
        else if (done.notice) toast(done.notice, { tone: "success" });
        setTurnDown(null);
        router.refresh();
      }
    });

  return (
    <>
      <Button variant="ghost" onClick={() => setOpen(true)} aria-label="Share outside">
        <Icon name="share-2" /> <span className="growth-cmp-foot-label">Share</span>
      </Button>
      <Drawer open={open} onClose={() => { setOpen(false); setMade(null); }} size="sm">
        <DrawerHeader title={`Share "${postName}" outside`} />
        <div className="growth-notes">
          <div className="growth-stack">
            <p className="growth-muted">Anyone with the link sees what each network gets and the planned time, and can comment. They cannot change or release anything, and they never see your notes.</p>
            {made ? (
              <Alert tone="success" title="Copy this address now">
                <CopyField value={made} label="The link" />
                <span className="growth-muted">It is shown only once.</span>
              </Alert>
            ) : null}
            {mayShare ? (
              <div className="growth-stack-tight">
                <Segmented label="Works for" value={days} onValueChange={setDays} options={SHARE_DAYS.map((d) => ({ value: String(d), label: `${d} days` }))} />
                <span className="growth-actions">
                  <Button variant="primary" {...held("make", () => run(() => actions.create(postId, { days: Number(days), seen })))}>
                    Make a link
                  </Button>
                </span>
              </div>
            ) : null}
            <ul className="growth-post-targets" aria-label="Links for this post">
              {links.map((l) => (
                <li key={l.id} className="growth-post-target">
                  <span className="growth-stack-tight">
                    <span>
                      {l.byAgent ? "Asked by an assistant" : `Made by ${l.madeBy}`}, <LocalTime at={l.createdAt} format="date" />
                    </span>
                    <span className="growth-muted">
                      {l.state === "waiting" ? `Waits for a person. It will work for ${l.days} days.` : l.state === "off" ? (l.reason ? `Turned down: ${l.reason}` : "Turned off.") : l.endsAt ? <>{l.state === "on" ? "Ends " : "Ended "}<LocalTime at={l.endsAt} format="datetime" /></> : null}
                    </span>
                    {l.note ? <span>{l.note}</span> : null}
                    {l.changed ? <span>The post changed since. They still see the earlier version.</span> : null}
                    {turnDown?.id === l.id ? (
                      <span className="growth-stack-tight">
                        <Textarea aria-label="Why it is turned down" placeholder="Why" value={turnDown.reason} onValueChange={(reason) => setTurnDown({ id: l.id, reason })} rows={2} maxLength={500} />
                        <span className="growth-actions">
                          <Button size="sm" onClick={() => setTurnDown(null)}>Cancel</Button>
                          <Button size="sm" variant="danger" {...held(`down ${l.id}`, () => run(() => actions.revoke(l.id, { reason: turnDown.reason })))} disabled={pending || !turnDown.reason.trim()}>Turn down</Button>
                        </span>
                      </span>
                    ) : null}
                    <span className="growth-actions">
                      {l.state === "waiting" && mayShare ? (
                        <>
                          <Button size="sm" variant="primary" {...held(`public ${l.id}`, () => run(() => actions.release(l.id, { seen })))}>Make it public</Button>
                          <Button size="sm" variant="secondary" onClick={() => setTurnDown({ id: l.id, reason: "" })}>Turn down</Button>
                        </>
                      ) : null}
                      {l.changed && mayShare ? (
                        <Button size="sm" variant="secondary" {...held(`newest ${l.id}`, () => run(() => actions.refresh(l.id, { seen })))}>Show the newest version</Button>
                      ) : null}
                      {l.state === "on" ? (
                        <Button size="sm" variant="secondary" {...held(`off ${l.id}`, () => run(() => actions.revoke(l.id, {})))}>Turn off</Button>
                      ) : null}
                    </span>
                  </span>
                  <Chip size="sm" tone={STATE[l.state].tone}>{STATE[l.state].label}</Chip>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </Drawer>
    </>
  );
}
