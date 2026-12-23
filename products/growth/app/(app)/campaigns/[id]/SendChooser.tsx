"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm, refused } from "@/components/shell/answers";
import { RadioCards } from "@/packages/brand/react/Choice";
import { Button } from "@/packages/brand/react/controls";
import { SectionHead } from "@/packages/brand/react/Frame";
import { DateTimeField } from "@/packages/brand/react/DateField";
import { useConfirm } from "@/packages/brand/react/Dialog";
import { ReadOnlyNote } from "@/packages/brand/react/Notice";
import { HEAD } from "@/lib/brand/head";
import { EditorFoot } from "@/components/shell/EditorChrome";
import { SuggestedTime, type SuggestionEvidence } from "@/components/campaigns/SuggestedTime";
import { wallIn } from "@/lib/time/wall";

type Release = (prev: ActionState, form: FormData) => Promise<ActionState>;

/**
 * The time is on the person's own clock (Growth keeps no company time zone): the browser turns it into the
 * instant it means. Asked first: mail that goes cannot be called back.
 */
export function SendChooser({
  top,
  name,
  summary,
  laterSummary,
  blocked,
  manage,
  release,
  evidence = null,
  main,
  side,
  footSummary,
}: {
  top?: ReactNode;
  name: string;
  summary: string;
  /** The same for a send at a later time, when who the frequency cap holds back is not known yet. */
  laterSummary: string;
  blocked: string | null;
  manage: boolean;
  release: Release;
  /** What a suggested time stands on (read only); none, no suggestion. */
  evidence?: SuggestionEvidence | null;
  main: ReactNode;
  side?: ReactNode;
  footSummary: ReactNode;
}) {
  const confirm = useConfirm();
  const [going, setGoing] = useState(false);
  const [when, setWhen] = useState<"now" | "later">("now");
  const [zone, setZone] = useState<string | null>(null);
  const [wall, setWall] = useState("");
  const [min, setMin] = useState("");
  const asked = useRef(false);

  useEffect(() => {
    setZone(Intl.DateTimeFormat().resolvedOptions().timeZone);
    setWall(wallIn(60));
    setMin(wallIn(5));
  }, []);

  const instant = wall ? new Date(wall) : null;
  const at = instant && !Number.isNaN(instant.getTime()) ? instant.toISOString() : "";
  const offset = instant ? -instant.getTimezoneOffset() : 0;
  const utc = `UTC${offset >= 0 ? "+" : "-"}${String(Math.floor(Math.abs(offset) / 60)).padStart(2, "0")}:${String(Math.abs(offset) % 60).padStart(2, "0")}`;

  return (
    <>
      <div className="growth-body">
        {top}
        <div className="growth-send">
          <div className="growth-send-main">{main}</div>
          <div className="growth-send-side growth-check-side">
          <section className="growth-send-it" aria-labelledby="growth-send-it">
            <SectionHead id="growth-send-it" title="Send it" />
            <ActionForm
              id="growth-send-form"
              action={release}
              done={when === "now" ? `${name} is on its way.` : `${name} is scheduled.`}
              onError={(state) => {
                refused(state);
                setGoing(false);
              }}
              onSubmit={(event) => {
                if (asked.current) return;
                event.preventDefault();
                const form = event.currentTarget;
                void confirm({
                  title: when === "now" ? `Send ${name} now?` : `Schedule ${name}?`,
                  message: when === "now" ? `${summary} Mail that goes cannot be called back.` : `${laterSummary} It is checked again at its time; until then you can take it back to draft or cancel it.`,
                  confirmLabel: when === "now" ? "Send now" : "Schedule it",
                  cancelLabel: "Not yet",
                  tone: "primary",
                }).then((ok) => {
                  if (!ok) return;
                  setGoing(true);
                  asked.current = true;
                  form.requestSubmit();
                  asked.current = false;
                });
              }}
            >
              <div className="growth-stack">
                <input type="hidden" name="when" value={when} />
                <input type="hidden" name="at" value={when === "later" ? at : ""} />
                {manage ? (
                  <RadioCards
                    legend="When"
                    value={when}
                    onValueChange={(v) => setWhen(v === "later" ? "later" : "now")}
                    options={[
                      { value: "now", label: "Now", description: "It starts going in a moment, at this server's pace." },
                      { value: "later", label: "At a time", description: "It goes at the day and time you choose." },
                    ]}
                  />
                ) : null}
                {manage && when === "later" ? (
                  <div className="growth-stack-tight">
                    <DateTimeField label="Day it goes" timeLabel="Time" value={wall} min={min || undefined} onValueChange={setWall} timeZone={zone ?? undefined} />
                    {zone ? <p className="growth-muted">On your own clock: {zone}, {utc}. It is checked again at that time.</p> : null}
                  </div>
                ) : null}
                {manage && evidence ? (
                  <SuggestedTime
                    evidence={evidence}
                    onUse={(time) => {
                      setWhen("later");
                      setWall(time);
                    }}
                  />
                ) : null}
                {!manage ? <ReadOnlyNote title={`Only a person who can manage ${HEAD.place} sends it`}>It is ready for them: they open this email and send it, or choose its time.</ReadOnlyNote> : null}
              </div>
            </ActionForm>
          </section>
          {side}
          </div>
        </div>
      </div>
      <EditorFoot summary={footSummary}>
        {manage ? (
          <Button type="submit" form="growth-send-form" variant="primary" loading={going} disabled={Boolean(blocked) || (when === "later" && !at)}>
            {when === "now" ? "Send now" : "Schedule it"}
          </Button>
        ) : null}
      </EditorFoot>
    </>
  );
}
