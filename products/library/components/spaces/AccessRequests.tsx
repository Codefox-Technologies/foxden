"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { Person } from "@/packages/brand/react/Avatar";
import { Button } from "@/packages/brand/react/controls";
import { toast } from "@/packages/brand/react/toast-store";
import { answerAccessRequestAction } from "@/app/(app)/actions";
import { orToast } from "@/components/settings/saved";
import type { AccessRequestRow } from "@/lib/spaces/access-request";

/**
 * Requests to edit a space, each answered where it is listed: Give edit, or Turn down ("Ask to edit"
 * reached the managers and led to the People tab, where nothing showed it, and Waiting for you never listed it).
 * `showSpace` names the space on each row (Waiting for you); a space's own People tab leaves it out.
 */
export function AccessRequests({ requests, showSpace = false }: { requests: AccessRequestRow[]; showSpace?: boolean }) {
  return (
    <ul className="lib-people" aria-label="Asking to edit">
      {requests.map((r) => (
        <Request key={`${r.spaceId}:${r.userId}`} request={r} showSpace={showSpace} />
      ))}
    </ul>
  );
}

function Request({ request: r, showSpace }: { request: AccessRequestRow; showSpace: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const answer = (to: "give" | "decline") =>
    start(() =>
      orToast("Could not answer the request.", async () => {
        const done = await answerAccessRequestAction(r.spaceId, r.userId, to);
        if (done.error) throw new Error(done.error);
        toast(done.notice ?? "Done.", { tone: "success" });
        router.refresh();
      }),
    );
  return (
    <li className="lib-person-row">
      <span className="lib-person-who">
        <Person name={r.name} detail={showSpace ? `Asked to edit ${r.spaceName}, ${r.ago}` : `${r.email}, asked ${r.ago}`} />
      </span>
      <span className="lib-member-controls">
        <Button size="sm" variant="primary" disabled={pending} onClick={() => answer("give")} aria-label={`Give edit: ${r.name}, ${r.spaceName}`}>Give edit</Button>
        <Button size="sm" variant="ghost" disabled={pending} onClick={() => answer("decline")} aria-label={`Turn down: ${r.name}, ${r.spaceName}`}>Turn down</Button>
      </span>
    </li>
  );
}
