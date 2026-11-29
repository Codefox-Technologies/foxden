"use client";

import { useRef, useTransition } from "react";
import type { FollowupPoint } from "@/lib/db/schema";
import { Person } from "@/packages/brand/react/Avatar";
import { copyText } from "@/packages/brand/react/copy";
import { Select } from "@/packages/brand/react/controls";
import { Field } from "@/packages/brand/react/Form";
import { Textarea } from "@/packages/brand/react/inputs";
import { toast, toastError } from "@/packages/brand/react/toast-store";
import { discardFollowupAction, markFollowupSentAction, requestFollowupAction } from "@/app/(app)/rooms/[id]/followup-actions";
import { FollowupSources } from "./FollowupSources";
import styles from "./followup.module.css";

/**
 * A follow-up the brain drafted for a reader after their reading (B5): the text to change, where each point comes
 * from, and the person's own ways out. Vulpes never sends it: "Open in mail" starts a message in the person's own mail
 * app with the text as it stands, and "Mark sent" records that they sent it (marking the questions it answers).
 */
export function FollowupNote({ roomId, manage, subject, draft }: { roomId: string; manage: boolean; subject: string; draft: { id: string; text: string; points: FollowupPoint[]; to: { name: string; email: string }; why: string } }) {
  const [busy, start] = useTransition();
  const box = useRef<HTMLTextAreaElement>(null);
  const text = () => box.current?.value ?? draft.text;
  const say = (act: () => Promise<{ error?: string; notice?: string }>, failed: string, fallback: string) =>
    start(async () => {
      try {
        const done = await act();
        if (done.error) toastError(failed, new Error(done.error));
        else toast(done.notice ?? fallback, { tone: "success" });
      } catch (error) {
        toastError(failed, error);
      }
    });
  return (
    <li id={`fu-${draft.id}`} className={styles.drafted}>
      <Person name={draft.to.name} detail={`${draft.to.email} · ${draft.why}`} />
      <Field label={`Follow-up for ${draft.to.name}`} hint="Drafted by the brain from the room's items, as they were shown to them. Check every line and change what you like; it goes from your own mail.">
        <Textarea ref={box} rows={8} autoGrow maxRows={20} maxLength={4000} defaultValue={draft.text} readOnly={!manage} />
      </Field>
      <FollowupSources points={draft.points} />
      <div className="lib-row">
        <button
          type="button"
          className="fx-btn fx-btn-primary fx-btn-sm"
          disabled={busy}
          onClick={() => {
            window.location.href = `mailto:${encodeURIComponent(draft.to.email)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(text())}`;
          }}
        >
          Open in mail
        </button>
        <button type="button" className="fx-btn fx-btn-sm" disabled={busy} onClick={async () => ((await copyText(text())) ? toast("Copied.", { tone: "success" }) : toastError("Could not copy", new Error("Select the text and copy it.")))}>
          Copy
        </button>
        {manage && (
          <>
            <button type="button" className="fx-btn fx-btn-sm" disabled={busy} onClick={() => say(() => markFollowupSentAction(roomId, draft.id, text()), "It was not marked sent", "Marked sent.")}>
              Mark sent
            </button>
            <button type="button" className="fx-btn fx-btn-ghost fx-btn-sm" disabled={busy} onClick={() => say(() => discardFollowupAction(roomId, draft.id), "The draft was not discarded", "Draft discarded.")}>
              Discard
            </button>
          </>
        )}
      </div>
    </li>
  );
}

/** Asks the brain for a follow-up for one reader now (B5): anyone who sees the room may. */
export function FollowupAsk({ roomId, readers }: { roomId: string; readers: Array<{ id: string; name: string }> }) {
  const [busy, start] = useTransition();
  const pick = useRef<HTMLSelectElement>(null);
  if (!readers.length) return null;
  return (
    <div className="lib-row">
      <Field label="Draft a follow-up for">
        <Select ref={pick} defaultValue={readers[0]!.id}>
          {readers.map((r) => (
            <option key={r.id} value={r.id}>
              {r.name}
            </option>
          ))}
        </Select>
      </Field>
      <button
        type="button"
        className="fx-btn fx-btn-sm"
        disabled={busy}
        onClick={() =>
          start(async () => {
            try {
              const done = await requestFollowupAction(roomId, { inviteeId: pick.current?.value ?? readers[0]!.id });
              if (done.error) toastError("No draft was made", new Error(done.error));
              else toast(done.notice ?? "Drafted.", { tone: "success" });
            } catch (error) {
              toastError("No draft was made", error);
            }
          })
        }
      >
        Draft it
      </button>
    </div>
  );
}
