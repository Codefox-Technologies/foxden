"use client";

import { useState } from "react";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { answerOf } from "@/components/shell/answers";
import { RowActions } from "@/packages/brand/react/RowActions";
import { toast } from "@/packages/brand/react/Toaster";
import { ShareDialog, type ShareDefaults } from "./ShareDialog";

/**
 * Copy link reads the address again, for a person only. Revoke is never held, asks first and works at
 * once.
 */
export function ShareRowActions({
  name,
  live,
  copy,
  change,
  revoke,
  defaults,
  hasPassword,
  sites,
  revenue,
  reports,
}: {
  name: string;
  /** Neither ended nor revoked: only these change or revoke. */
  live: boolean;
  copy: () => Promise<ActionState & { link?: string }>;
  change: (prev: ActionState, form: FormData) => Promise<ActionState>;
  revoke: () => Promise<ActionState>;
  defaults: ShareDefaults;
  hasPassword: boolean;
  sites: ReadonlyArray<{ value: string; label: string }>;
  revenue: boolean;
  reports?: ReadonlyArray<{ value: string; label: string }>;
}) {
  const [changing, setChanging] = useState(false);
  return (
    <>
      <RowActions
        label={`Actions for ${name}`}
        actions={[
          {
            label: "Copy link",
            run: async () => {
              const done = await answerOf(copy());
              if (done.error || !done.link) return done;
              await navigator.clipboard.writeText(done.link);
              toast("Link copied", { tone: "success" });
              return {};
            },
            hidden: !live,
          },
          { label: "Change", run: () => setChanging(true), hidden: !live },
          {
            label: "Revoke",
            tone: "danger",
            run: revoke,
            confirm: { title: `Revoke ${name}?`, message: "It stops opening at once, for everyone who has it. A new link is a new address.", confirmLabel: "Revoke" },
            done: "Revoked",
            hidden: !live,
          },
        ]}
      />
      {live ? <ShareDialog make={change} defaults={defaults} sites={sites} revenue={revenue} reports={reports} editing={{ hasPassword }} open={changing} onOpenChange={setChanging} /> : null}
    </>
  );
}
