"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { answerOf } from "@/components/shell/answers";
import { Button, buttonClass } from "@/packages/brand/react/controls";
import { Textarea } from "@/packages/brand/react/inputs";
import { Picker } from "@/packages/brand/react/Picker";
import { toast } from "@/packages/brand/react/Toaster";
import { addInboxNoteAction, setMentionMoodAction } from "@/app/(app)/inbox/actions";
import type { Mood } from "@/lib/db/schema/listening";
import { INBOX_COPY, MOOD_WORDS, MOODS, NOTE_MAX } from "@/lib/listening/inbox-words";

/** A person's mood replaces the AI's. */
export function MoodChange({ id, mood }: { id: string; mood: Mood | null }) {
  const router = useRouter();
  return (
    <Picker
      aria-label="Change the mood"
      value={mood ?? ""}
      placeholder={INBOX_COPY.changeMood}
      // Drawn inside the picker's own bare trigger: a button in a button would not be allowed.
      trigger={<span className={buttonClass({ variant: "ghost", size: "sm" })}>{INBOX_COPY.changeMood}</span>}
      options={MOODS.map((m) => ({ value: m, label: MOOD_WORDS[m] }))}
      onValueChange={async (next) => {
        if (!next) return;
        const done = await answerOf(setMentionMoodAction(id, next));
        toast(done.error ?? done.notice ?? INBOX_COPY.moodSaved, { tone: done.error ? "danger" : "success" });
        if (!done.error) router.refresh();
      }}
    />
  );
}

/** For the team, never sent. */
export function NoteForm({ id }: { id: string }) {
  const router = useRouter();
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="growth-inbox-note"
      onSubmit={async (event) => {
        event.preventDefault();
        if (!body.trim() || busy) return;
        setBusy(true);
        const done = await answerOf(addInboxNoteAction(id, body));
        setBusy(false);
        toast(done.error ?? done.notice ?? INBOX_COPY.noteSaved, { tone: done.error ? "danger" : "success" });
        if (!done.error) {
          setBody("");
          router.refresh();
        }
      }}
    >
      <Textarea aria-label={INBOX_COPY.noteLabel} rows={2} autoGrow maxRows={6} maxLength={NOTE_MAX} value={body} onValueChange={setBody} placeholder={INBOX_COPY.notePlaceholder} />
      <Button type="submit" size="sm" variant="secondary" loading={busy} disabled={!body.trim()}>
        Add note
      </Button>
    </form>
  );
}
