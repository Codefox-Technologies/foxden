"use client";

import { attempt } from "@/lib/ui/attempt";
import { LoadFailed } from "@/components/ui/LoadFailed";
import { useCallback, useEffect, useState } from "react";
import { Bell, BellRing } from "lucide-react";
import type { Id } from "@/lib/core/types";
import type { CardExtras } from "@/lib/ui/card-extras";
import type { RecordCardData } from "@/lib/ui/record-card";
import { loadCardExtrasAction, setFollowingAction } from "@/app/(work)/actions";
import type { UpdateView } from "@/lib/core/card/updates";
import { Updates } from "./Updates";
import { toast } from "@/packages/brand/react/Toaster";
import { AvatarStack } from "@/packages/brand/react/Avatar";
import { Tooltip } from "@/packages/brand/react/Popover";
import { Skeleton, SkeletonText } from "@/packages/brand/react/Skeleton";
import type { RecordCardSlots } from "./RecordCard";
import { TimeSection, timeFieldsOf } from "./TimeSection";
import { DocumentsSection } from "./DocumentsSection";
import { PagesSection } from "./PagesSection";
import { SignaturesSection } from "./SignaturesSection";
import { SlaSection } from "./SlaSection";
import { HeldEmails } from "./HeldEmails";
import { Activity } from "./Activity";
import { Files } from "./Files";
import { ApprovalBanner } from "./ApprovalBanner";

/**
 * Activity, updates, files and followers load in one server action after the card is up, and reload after
 * every write.
 */
export function useCardSlots(data: RecordCardData): { slots: RecordCardSlots; refresh: () => void } {
  const recordId = data.record.id;
  const [extras, setExtras] = useState<CardExtras | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const refresh = useCallback(() => setTick((t) => t + 1), []);
  useEffect(() => {
    let live = true;
    // What is on screen is read, so the bell lets go of it; in a hidden tab that waits until the person comes back.
    const looking = document.visibilityState === "visible";
    if (!looking) document.addEventListener("visibilitychange", refresh, { once: true });
    void attempt(loadCardExtrasAction(recordId, looking)).then((res) => {
      if (!live) return;
      if (res.ok && res.data) { setExtras(res.data); setError(null); } else setError(res.error ?? "Couldn't load this.");
    });
    return () => { live = false; document.removeEventListener("visibilitychange", refresh); };
  }, [recordId, tick, refresh]);

  const names = new Map<Id, string>(data.people.map((p) => [p.id, p.name]));
  const agents = new Set<Id>(data.people.filter((p) => p.kind === "agent").map((p) => p.id));
  const loading = (what: string) => error ? <LoadFailed what={`${what[0]!.toUpperCase()}${what.slice(1)}`} why={error} onRetry={refresh} /> : <div role="status" aria-label={`Loading ${what}`}><SkeletonText lines={3} /></div>;
  const archived = !!data.record.archivedAt;

  return {
    refresh,
    slots: {
      activity: extras ? <Activity entries={extras.activity.entries} decisions={extras.decisions} nextBefore={extras.activity.nextBefore} data={data} updates={updateIndex(extras)} /> : loading("activity"),
      // The updates load in the composer's shape, so the box doesn't jump in under the reader.
      comments: extras ? <Updates recordId={recordId} me={extras.me} data={extras.updates} names={names} agents={agents} archived={archived} onChanged={refresh} />
        : error ? loading("updates") : <div role="status" aria-label="Loading updates" className="sx-updates-skel">{!archived && <Skeleton height={90} className="sx-skel-composer" />}<SkeletonText lines={3} /></div>,
      files: extras ? <Files recordId={recordId} files={extras.files} archived={archived} onAttached={refresh} fields={data.defs.fields} canEdit={data.canEdit} /> : loading("files"),
      time: timeFieldsOf(data).length ? <TimeSection data={data} reread={tick} /> : undefined,
      sla: <SlaSection recordId={recordId} tick={tick} />,
      documents: <DocumentsSection recordId={recordId} archived={archived} />,
      // Draws nothing where there is no Library.
      pages: <PagesSection recordId={recordId} />,
      // Draws nothing where Corsac is not linked.
      signatures: <SignaturesSection recordId={recordId} archived={archived} />,
      // Draws nothing when there are none.
      heldEmails: <HeldEmails recordId={recordId} reread={tick} />,
      approvals: <ApprovalBanner recordId={recordId} tick={tick} onDecided={refresh} />,
      followers: extras ? <Followers recordId={recordId} followers={extras.followers} following={extras.following} archived={archived} onChange={refresh} /> : null,
      counts: extras ? { updates: extras.updates.updates.length, files: extras.files.length } : undefined,
    },
  };
}

function updateIndex(extras: CardExtras): Map<Id, UpdateView> {
  const out = new Map<Id, UpdateView>();
  for (const u of extras.updates.updates) { out.set(u.id, u); for (const r of u.replies) out.set(r.id, r); }
  return out;
}

function Followers({ recordId, followers, following, archived, onChange }: {
  recordId: Id; followers: CardExtras["followers"]; following: boolean; archived: boolean; onChange: () => void;
}) {
  const [busy, setBusy] = useState(false);
  async function toggle() {
    setBusy(true);
    const res = await attempt(setFollowingAction({ recordId, follow: !following }));
    setBusy(false);
    if (!res.ok) return void toast(res.error ?? "That didn't work.", { tone: "danger" });
    toast(following ? "You'll no longer hear about this." : "You'll hear about every update on this.", { tone: "success" });
    onChange();
  }
  const names = followers.map((f) => f.name).join(", ");
  return (
    <div className="sx-follow">
      {followers.length > 0 && (
        <Tooltip content={`Following: ${names}`}>
          <span className="sx-follow-faces" role="img" aria-label={`Followers: ${names}`} tabIndex={0}><AvatarStack people={followers} max={3} size="xs" /></span>
        </Tooltip>
      )}
      {(following || !archived) && (
        <button type="button" className="sx-follow-btn" disabled={busy} aria-pressed={following} onClick={() => void toggle()}
          title={following ? "Stop following" : "Follow to hear about every update"}>
          {following ? <BellRing size={14} strokeWidth={1.75} aria-hidden /> : <Bell size={14} strokeWidth={1.75} aria-hidden />}
          {following ? "Following" : "Follow"}
        </button>
      )}
    </div>
  );
}
