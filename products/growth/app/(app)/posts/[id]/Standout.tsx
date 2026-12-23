import { Alert } from "@/packages/brand/react/Notice";
import { Link } from "@/packages/brand/react/Link";
import { NETWORKS } from "@/lib/social/networks";
import { standoutLine, type Standout } from "@/lib/social/standout";
import { draftFollowUpAction } from "./actions";
import { DraftFollowUp } from "./PostControls";

export function Standouts({ postId, standouts, followUp, mayDraft }: { postId: string; standouts: Standout[]; followUp: string | null; mayDraft: boolean }) {
  if (!standouts.length) return null;
  return (
    <Alert tone="success" title="Doing much better than usual">
      <div className="growth-stack-tight">
        {standouts.map((s) => (
          <p key={s.network}>
            {NETWORKS[s.network].label}: {standoutLine(s)} ({s.value.toLocaleString("en-GB")}, usually about {Math.round(s.usual).toLocaleString("en-GB")} over its last {s.earlier} posts).
          </p>
        ))}
        {followUp ? (
          <p>
            <Link href={`/posts/${followUp}`}>Open the follow-up</Link>
          </p>
        ) : mayDraft ? (
          <span>
            <DraftFollowUp postId={postId} draft={draftFollowUpAction} />
          </span>
        ) : null}
      </div>
    </Alert>
  );
}
