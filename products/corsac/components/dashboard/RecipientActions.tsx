"use client";

import { resendInviteAction } from "@/app/(dashboard)/documents/actions";
import { copyText } from "@/packages/brand/react/copy";
import { RowActions } from "@/packages/brand/react/RowActions";

/**
 * A pending signer's ⋯: copy their signing link, or re-send their invite.
 * Each entry is offered only where the page decided it applies.
 */
export default function RecipientActions({
  docId,
  recipientId,
  name,
  signingPath,
  canResend,
}: {
  docId: string;
  recipientId: string;
  name: string;
  /** The signing page (`signingHref`, base path included) while the signer can still act on it. */
  signingPath: string | null;
  canResend: boolean;
}) {
  return (
    <RowActions
      label={`Actions for ${name}`}
      actions={[
        {
          label: "Copy signing link",
          hidden: !signingPath,
          run: async () =>
            (await copyText(`${window.location.origin}${signingPath ?? ""}`))
              ? undefined
              : { error: "Your browser did not allow the copy." },
          done: "Signing link copied",
        },
        {
          label: "Resend invite",
          hidden: !canResend,
          run: () => resendInviteAction(docId, recipientId),
          done: `Invite sent to ${name} again`,
        },
      ]}
    />
  );
}
