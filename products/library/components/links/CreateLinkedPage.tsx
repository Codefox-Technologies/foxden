"use client";

import { useTransition } from "react";
import { isRedirect, toastError } from "@/packages/brand/react/toast-store";
import { createLinkedPageAction } from "@/app/(app)/actions";

/** One click from an unresolved link to the page it names (§7.3), made in the space the link names. */
export function CreateLinkedPage({ spaceId, title, spaceName }: { spaceId: string; title: string; spaceName?: string }) {
  const label = spaceName ? `Create in ${spaceName}` : "Write this page";
  const [pending, start] = useTransition();
  return (
    <button
      type="button"
      className="fx-btn fx-btn-sm"
      disabled={pending}
      aria-label={`${label}: ${title}`}
      onClick={() =>
        start(async () => {
          try {
            const result = await createLinkedPageAction(spaceId, title);
            if (result?.error) toastError("The page was not created", new Error(result.error));
          } catch (error) {
            // Made: the action's redirect to the new page is a navigation, not a failure.
            if (isRedirect(error)) throw error;
            toastError("The page was not created", error);
          }
        })
      }
    >
      {label}
    </button>
  );
}
