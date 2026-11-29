/**
 * Moments' own card on Settings, Brain (H11): the sentence on how events reach the brain, and each
 * moment's full words (what it does, who reads it, what it waits for, its last result), under the part's More. Each
 * moment's switch, state and last result in one line are the part's form's (BrainForms.tsx), from the same views.
 */
import { formatRelativeTime } from "@codefox/shared/format";
import { Facts } from "@/packages/brand/react/Frame";
import type { MomentView } from "@/lib/brain/moments/status";
import type { CardParts } from "./types";

export function MomentsCard({ views }: { views: MomentView[] }): CardParts {
  return {
    details: (
      <>
        <p>
          Each moment hears one kind of event from another product of the suite, delivered by Foxden Admin. An event names records by their ids only: the brain reads the record again, with the
          rights Vulpes already has, before it acts, and files only where its agent may write.
        </p>
        <Facts
          items={views.map((m) => ({
            key: m.id,
            label: m.name,
            value: (
              <>
                <span>{m.what}</span> {m.reads && <span>{m.reads}</span>} <span>{m.waitingWords ?? (m.on ? "Listening." : "Off.")}</span>{" "}
                <span>{m.last ? `Last: ${m.last.words} ${formatRelativeTime(m.last.at, { dateAfterDays: 7 })}.` : "Nothing heard yet."}</span>
              </>
            ),
          }))}
        />
      </>
    ),
  };
}
