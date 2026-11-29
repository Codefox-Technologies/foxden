"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { ActionForm } from "@/packages/brand/react/ActionForm";
import { buttonClass, Field, Input } from "@/packages/brand/react/controls";
import { toast, toastError } from "@/packages/brand/react/Toaster";
import { liveBriefingHref } from "@/lib/brain/brief/render";
import { briefMeAction, refreshOverviewAction, setBriefOptionsAction } from "./brief-actions";

/** A client space's "Brief me" (B4), its editors': the brain writes the space's briefing now, and the live briefing opens. */
export function BriefMeButton({ spaceId, slug }: { spaceId: string; slug: string }) {
  const [pending, start] = useTransition();
  const router = useRouter();
  return (
    <button
      type="button"
      className={buttonClass({ variant: "secondary" })}
      disabled={pending}
      aria-busy={pending}
      onClick={() =>
        start(async () => {
          try {
            const result = await briefMeAction(spaceId);
            if (result.error) throw new Error(result.error);
            if (result.notice) toast(result.notice);
            router.push(liveBriefingHref(slug));
            router.refresh();
          } catch (error) {
            toastError("No briefing was made", error);
          }
        })
      }
    >
      {pending ? "Briefing..." : "Brief me"}
    </button>
  );
}

/** An overview page's Refresh (H6), for its space's editors: queued, never waited on; the page updates when the run is done. */
export function OverviewRefreshButton({ spaceId }: { spaceId: string }) {
  const [pending, start] = useTransition();
  return (
    <button
      type="button"
      className={buttonClass({ variant: "secondary", size: "sm" })}
      disabled={pending}
      aria-busy={pending}
      onClick={() =>
        start(async () => {
          try {
            const result = await refreshOverviewAction(spaceId);
            if (result.error) throw new Error(result.error);
            if (result.notice) toast(result.notice);
          } catch (error) {
            toastError("The overview was not refreshed", error);
          }
        })
      }
    >
      {pending ? "Asking..." : "Refresh"}
    </button>
  );
}

/** The briefings' options on Settings, Brain: how long before a meeting, and the folder's title. */
export function BriefOptionsForm({ leadMinutes, folder, min, max, space }: { leadMinutes: number; folder: string; min: number; max: number; space: string }) {
  return (
    <ActionForm action={setBriefOptionsAction} className="lib-stack lib-settings-form" onError={(s) => toastError("The briefing options were not saved", new Error(s.error))}>
      <Field label="Minutes before a meeting" hint="When the briefing for a meeting Fennec knows of is made. A moved meeting is briefed again on the same page.">
        <Input type="number" name="leadMinutes" min={min} max={max} defaultValue={leadMinutes} />
      </Field>
      <Field label="Folder for briefings" hint={`Made in each ${space} the first time a briefing is written there. Renaming it there later is fine.`}>
        <Input name="folder" defaultValue={folder} maxLength={200} />
      </Field>
      <div>
        <button type="submit" className="fx-btn">Save</button>
      </div>
    </ActionForm>
  );
}
