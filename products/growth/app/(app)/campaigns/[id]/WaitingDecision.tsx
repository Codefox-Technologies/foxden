"use client";

import { useEffect, useState } from "react";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { Segmented } from "@/packages/brand/react/Filter";
import { DateTimeField } from "@/packages/brand/react/DateField";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { Alert } from "@/packages/brand/react/Notice";
import { ReleaseCard } from "@/components/review/ReleaseCard";
import { HEAD } from "@/lib/brand/head";
import { CAMPAIGN_LIMITS } from "@/lib/campaigns/words";
import { RELEASE_SAYS } from "@/lib/outward/release-words";
import { wallIn } from "@/lib/time/wall";

type Run = (prev: ActionState, form: FormData) => Promise<ActionState>;

/** Release is bound to what the page drew. Release and Send back are a person's acts: no tool does either. */
export function WaitingDecision({
  askedBy,
  askedAt,
  askedFor,
  note,
  summary,
  blocked,
  manage,
  release,
  sendBack,
}: {
  askedBy: string | null;
  askedAt: string | null;
  askedFor: string | null;
  note: string | null;
  summary: string;
  blocked: string | null;
  manage: boolean;
  release: Run;
  sendBack: Run;
}) {
  const [when, setWhen] = useState<"asked" | "now" | "later">("asked");
  const [zone, setZone] = useState<string | null>(null);
  const [wall, setWall] = useState("");
  const [min, setMin] = useState("");
  useEffect(() => {
    setZone(Intl.DateTimeFormat().resolvedOptions().timeZone);
    setWall(wallIn(60));
    setMin(wallIn(5));
  }, []);
  const instant = wall ? new Date(wall) : null;
  const at = instant && !Number.isNaN(instant.getTime()) ? instant.toISOString() : "";
  const goesNow = when === "now" || (when === "asked" && !askedFor);

  return (
    <ReleaseCard
      asks={askedFor ? <>send it <LocalTime at={askedFor} format="datetime" /></> : "send it now"}
      by={{ name: askedBy }}
      at={askedAt}
      note={note}
      release={
        manage
          ? {
              says: RELEASE_SAYS.campaign(summary, !goesNow),
              blocked: blocked ?? (when === "later" && !at ? "Choose the day and the time it goes." : null),
              release: { shape: "form", act: release, fields: { when, at: when === "later" ? at : "" } },
              sendBack: { shape: "form", act: sendBack, fields: {} },
              reasonMax: CAMPAIGN_LIMITS.reason,
              stays: "Nothing is sent: it is a draft again.",
            }
          : null
      }
      waitingFor={`${summary} A person who can manage ${HEAD.place} releases it. Nothing goes before then.`}
    >
      {blocked && !manage ? <Alert tone="danger" title="It cannot go as it is">{blocked}</Alert> : null}
      <p className="growth-muted">Any change to it sends it back to draft.</p>
      {manage ? (
        <>
            <div className="growth-release-when">
              <span aria-hidden="true">When it goes</span>
              <Segmented
                label="When it goes"
                value={when}
                onValueChange={(v) => setWhen(v === "later" ? "later" : v === "now" ? "now" : "asked")}
                options={[
                  { value: "asked", label: askedFor ? "As asked" : "As asked: now" },
                  ...(askedFor ? [{ value: "now", label: "Now" }] : []),
                  { value: "later", label: "Another time" },
                ]}
              />
            </div>
            {when === "later" ? (
              <div className="growth-stack-tight">
                <DateTimeField label="Day it goes" timeLabel="Time" value={wall} min={min || undefined} onValueChange={setWall} timeZone={zone ?? undefined} />
                {zone ? <p className="growth-muted">Your clock: {zone}.</p> : null}
              </div>
            ) : null}
        </>
      ) : null}
    </ReleaseCard>
  );
}
