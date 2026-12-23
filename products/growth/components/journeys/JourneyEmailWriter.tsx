"use client";

import { useRef, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { answerOf } from "@/components/shell/answers";
import { Button } from "@/packages/brand/react/controls";
import { Icon } from "@/packages/brand/react/icons";
import { EmailEditor, type EmailEditorProps } from "@/components/email-editor/EmailEditor";
import type { SaveState } from "@/app/(app)/journeys/actions";
import type { EmailDocument } from "@/lib/design/document";
import "./journeys.css";

/**
 * Each save carries the draft's revision as it stands after the last one, so a change made elsewhere
 * meanwhile refuses with its sentence and the work stays on screen.
 */
export function JourneyEmailWriter({
  id,
  stepId,
  place,
  revision,
  saveEmail,
  note = null,
  aside = null,
  ...props
}: Omit<EmailEditorProps, "chrome" | "save"> & {
  id: string;
  stepId: string;
  /** "2 of 3": its place among the journey's emails (the trail names the email). */
  place: string;
  note?: string | null;
  aside?: ReactNode;
  revision: number;
  saveEmail: (id: string, stepId: string, input: { revision: number; document: EmailDocument; name?: string; subject?: string; studioDraftId?: string }) => Promise<SaveState>;
}) {
  const router = useRouter();
  const at = useRef(revision);
  const save = async (input: { document: EmailDocument; name?: string; subject?: string; studioDraftId?: string }): Promise<ActionState> => {
    const done = await answerOf(saveEmail(id, stepId, { ...input, revision: at.current }));
    if (done.revision !== undefined) at.current = done.revision;
    return done;
  };
  return (
    <EmailEditor
      {...props}
      save={save}
      chrome={({ dirty, save: saveNow }) => ({
        figures: (
          <span>
            {place}
            {note ? `, ${note.charAt(0).toLowerCase()}${note.slice(1)}` : null}
          </span>
        ),
        saveLeads: true,
        notice:
          aside ?? undefined,
        actions: (
          <Button
            size="sm"
            variant="ghost"
            // A phone's head has the back arrow to the path already.
            className="growth-jn-email-back"
            leading={<Icon name="arrow-left" />}
            onClick={async () => {
              if (dirty && !(await saveNow())) return;
              router.push(`/journeys/${id}/edit`);
            }}
          >
            {dirty ? "Save and go back to the journey" : "Back to the journey"}
          </Button>
        ),
      })}
    />
  );
}
