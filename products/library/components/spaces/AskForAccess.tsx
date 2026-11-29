"use client";

import type { RefObject } from "react";
import { ActionForm } from "@/packages/brand/react/ActionForm";
import { toastRefusal } from "@/components/settings/saved";
import { toast } from "@/packages/brand/react/Toaster";
import { askForSpaceAccessAction } from "@/app/(app)/actions";

/**
 * For a space the person can read but not edit: asks the people managing it for the edit right
 * (lib/spaces/access-request.ts). The answer is a toast; a refusal stays beside the button.
 */
export function AskForAccess({ spaceId }: { spaceId: string }) {
  return (
    <ActionForm
      action={askForSpaceAccessAction} onError={toastRefusal("Could not ask for the edit right.")}
      className="lib-ask-access"
      onSuccess={(state) => state.notice && toast(state.notice, { tone: "success" })}
      renderMessage={(m) =>
        m.tone === "error" ? (
          <p ref={m.ref as RefObject<HTMLParagraphElement | null>} tabIndex={-1} role="alert" className="fx-hint">
            {m.text}
          </p>
        ) : null
      }
    >
      <input type="hidden" name="spaceId" value={spaceId} />
      <button type="submit" className="fx-btn">Ask to edit</button>
    </ActionForm>
  );
}
