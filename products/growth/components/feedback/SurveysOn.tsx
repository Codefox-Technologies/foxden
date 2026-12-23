"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { answerOf } from "@/components/shell/answers";
import { Button } from "@/packages/brand/react/controls";
import { SectionHead } from "@/packages/brand/react/Frame";
import { List, ListItem } from "@/packages/brand/react/List";
import { toast, toastError } from "@/packages/brand/react/Toaster";

/** No new survey is made here: a form in Pampas asks questions. */
export function SurveysOn({ items, line, turnOff }: { items: Array<{ id: string; name: string; sub?: string }>; line: string; turnOff: (id: string) => Promise<ActionState> }) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  if (items.length === 0) return null;
  return (
    <section className="growth-stack" aria-labelledby="growth-surveys-on">
      <SectionHead id="growth-surveys-on" title="Surveys still asking" aside={line} />
      <List label="Surveys still asking">
        {items.map((s) => (
          <ListItem
            key={s.id}
            title={s.name}
            sub={s.sub}
            wrap
            trail={
              <Button
                size="sm"
                loading={busy === s.id}
                onClick={async () => {
                  setBusy(s.id);
                  const done = await answerOf(turnOff(s.id));
                  setBusy(null);
                  if (done?.error) toastError("Not turned off", done.error);
                  else {
                    toast(done?.notice ?? "Turned off.", { tone: "success" });
                    router.refresh();
                  }
                }}
              >
                Turn it off
              </Button>
            }
          />
        ))}
      </List>
    </section>
  );
}
