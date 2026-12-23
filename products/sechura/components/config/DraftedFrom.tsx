import Link from "next/link";
import { Eye } from "lucide-react";
import { ICON_SM } from "@/components/ui/icons";
import type { ProposalView } from "@/lib/changesets/proposals";
import { sendDraftAction } from "@/app/(work)/settings/actions";
import { ServerForm } from "@/components/ui/ServerForm";
import { PendingButton } from "@/components/ui/PendingButton";

/**
 * Lists only the records THIS reviewer can open; the rest are counted, never their ids or titles. A draft is
 * held for the person it was drafted for: nobody else sees it, or anything the assistant put in it, until they
 * send it for review.
 */
export function DraftedFrom({ p }: { p: Pick<ProposalView, "id" | "proposer" | "recordsRead" | "held" | "youCan"> }) {
  // A held draft reaches only its proposer (canSee), on these app pages: the button is theirs.
  const { shown, hidden } = p.recordsRead;
  const total = shown.length + hidden;
  return (
    <div className="sx-drafted-from">
      <p className="sx-drafted-note">
        <Eye {...ICON_SM} aria-hidden />
        {total === 0
          ? <>The assistant drafted this for {p.proposer.name} without reading any records.</>
          : <>The assistant drafted this for {p.proposer.name} after reading {total} record{total === 1 ? "" : "s"}. Check it reads as they meant.</>}
      </p>
      {p.held && (
        <div className="sx-drafted-held">
          <p>Only you can see this draft. Check every change, then send it for review{p.youCan.approve ? " or approve it yourself" : ""}.</p>
          <ServerForm action={sendDraftAction}>
            <input type="hidden" name="id" value={p.id} />
            <PendingButton className="fx-btn fx-btn-sm">Send for review</PendingButton>
          </ServerForm>
        </div>
      )}
      {total > 0 && (
        <ul className="sx-drafted-reads" aria-label="Records it read">
          {shown.slice(0, 12).map((r) => (
            <li key={r.id}><Link href={`/records/${r.id}`}><span className="sx-drafted-id">{r.displayId}</span><span className="sx-drafted-title">{r.title}</span></Link></li>
          ))}
          {shown.length > 12 && <li className="sx-drafted-more">and {shown.length - 12} more</li>}
          {hidden > 0 && <li className="sx-drafted-more">{hidden} you can&apos;t open</li>}
        </ul>
      )}
    </div>
  );
}
