import type { Metadata } from "next";
import { ChordTextarea } from "@/components/ui/ChordTextarea";
import { headers } from "next/headers";
import { Fragment } from "react";
import { rateLimit } from "@codefox/shared/http/rate-limit.ts";
import { AuthScreen } from "@/components/brand/AuthScreen";
import { ScreenSubmit } from "@/packages/brand/react/ScreenField";
import { clientIp } from "@/lib/auth/cookies";
import { env } from "@/lib/config/env";
import { APPROVE_LINK_LIMITS, viewApprovalLink } from "@/lib/core/approvals/links";
import { isDomainError } from "@/lib/core/errors";
import { withCommandTx } from "@/lib/db/tx";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Approval", robots: { index: false, follow: false, nocache: true }, referrer: "no-referrer" };

/**
 * Opening this spends nothing, because link scanners GET it; the decision is the POST to /api/approve. No
 * sign-in: the link is the credential, for this one approval, generation, approver and action.
 */
export default async function ApproveLinkPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  if (!rateLimit("sechura.approve.view", clientIp(await headers()) ?? "unknown", APPROVE_LINK_LIMITS.perIp)) {
    return <AuthScreen title="Approval"><p role="alert" className="fx-screen-alert">Too many attempts from here. Try again in a minute.</p></AuthScreen>;
  }
  const view = await withCommandTx((tx) => viewApprovalLink(tx, token)).catch((e) => {
    if (isDomainError(e)) return null;
    throw e;
  });
  if (!view) {
    return (
      <AuthScreen title="Approval">
        <p role="alert" className="fx-screen-alert">This link has expired or has already been used.</p>
        <p className="fx-screen-body">If you still need to decide, ask whoever sent it for a new one.</p>
      </AuthScreen>
    );
  }
  const approve = view.action === "approve";
  return (
    <AuthScreen title={approve ? "Approve this request" : "Reject this request"}>
      <p className="fx-screen-body">{env().ORG_NAME} asks for your approval of <strong><span style={{ whiteSpace: "nowrap" }}>{view.displayId}</span> {view.title}</strong>.</p>
      {(view.fields.length > 0 || view.files.length > 0) && (
        <dl className="wl-approve-facts" aria-label="What you're approving">
          {view.fields.map((f) => (<Fragment key={f.key}><dt>{f.name}</dt><dd>{f.display}</dd></Fragment>))}
          {view.files.map((f, i) => (<Fragment key={`${f.sha256}-${i}`}><dt>File</dt><dd>{f.name}</dd></Fragment>))}
        </dl>
      )}
      <form method="post" action="/api/approve">
        <input type="hidden" name="token" value={token} />
        <label className="fx-screen-field">
          <span className="fx-label">Comment {approve ? "(optional)" : "(why, optional)"}</span>
          <ChordTextarea className="fx-input" name="comment" rows={3} maxLength={4000} />
        </label>
        <ScreenSubmit className={approve ? undefined : "fx-btn-danger"} pendingLabel="Sending…">{approve ? "Approve" : "Reject"}</ScreenSubmit>
      </form>
      <p className="fx-screen-foot">This link works once. If the request changes before you decide, nothing is recorded and you&rsquo;ll get a new email.</p>
    </AuthScreen>
  );
}
