"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { acceptPageProposalAction, declinePageProposalAction } from "@/app/(app)/s/[slug]/proposed/actions";
import { useConfirm } from "@/packages/brand/react/Dialog";
import { toast, toastError } from "@/packages/brand/react/Toaster";
import styles from "./proposals.module.css";

/**
 * Accept or decline a proposed page (0060): the review's two actions, for a person who edits its space. Accepting opens
 * the page it made; declining makes nothing, after a confirm.
 */
export function ProposedPageActions({ slug, proposalId, title }: { slug: string; proposalId: string; title: string }) {
  const router = useRouter();
  const confirm = useConfirm();
  const [pending, start] = useTransition();
  return (
    <div className={styles.actions} role="group" aria-label="The suggested page">
      <button
        type="button"
        className="fx-btn fx-btn-primary"
        disabled={pending}
        onClick={() =>
          start(async () => {
            try {
              const r = await acceptPageProposalAction(slug, proposalId);
              if (r.error) throw new Error(r.error);
              toast(r.notice ?? "Accepted.", { tone: "success" });
              router.push(r.pageId ? `/p/${r.pageId}` : `/s/${slug}`);
            } catch (error) {
              toastError("The page was not accepted", error);
            }
          })
        }
      >
        Accept page
      </button>
      <button
        type="button"
        className="fx-btn"
        disabled={pending}
        onClick={async () => {
          const ok = await confirm({ title: `Decline "${title}"?`, message: "Nothing is added to the space, and the suggested text is dropped.", confirmLabel: "Decline", tone: "danger" });
          if (!ok) return;
          start(async () => {
            try {
              const r = await declinePageProposalAction(slug, proposalId);
              if (r.error) throw new Error(r.error);
              toast(r.notice ?? "Declined.", { tone: "success" });
              router.push(`/s/${slug}`);
            } catch (error) {
              toastError("The page was not declined", error);
            }
          });
        }}
      >
        Decline
      </button>
    </div>
  );
}
