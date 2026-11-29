"use client";

import type { CollaborationFrom, ReviewAsks } from "@/lib/db/schema";
import type { SpaceCollaboration } from "@/lib/spaces/collaboration";
import { ChooseForm } from "@/components/settings/ChooseForm";
import { Select } from "@/packages/brand/react/controls";
import { SettingsRow } from "@/packages/brand/react/Frame";
import { setCollaborationAction } from "./collaboration-actions";
import { ASKS, FROM } from "./collaboration-words";

/**
 * A space's collaboration settings: who comments on its pages, who suggests changes to
 * its docs, and who is asked to review a suggestion. Its managers change them here, one row a question:
 * the answer is picked from a list and saved at once, and the line under the question says what the
 * answer saved now means. Everyone else reads them as one line each (`COLLABORATION_SAYS`,
 * ./collaboration-words.ts).
 */

// The choices in the words' order (lib/spaces/collaboration.ts holds the same lists, with the database, server side).
const FROM_CHOICES = Object.keys(FROM) as CollaborationFrom[];
const ASK_CHOICES = Object.keys(ASKS) as ReviewAsks[];

function Row<T extends string>({ id, name, label, hint, values, current, words }: { id: string; name: string; label: string; hint: string; values: readonly T[]; current: T; words: (v: T) => string }) {
  return (
    <li>
      <SettingsRow
        label={label}
        hint={hint}
        control={
          <Select id={id} name={name} defaultValue={current} search={false}>
            {values.map((v) => (
              <option key={v} value={v}>{words(v)}</option>
            ))}
          </Select>
        }
      />
    </li>
  );
}

export function CollaborationForm({ spaceId, settings }: { spaceId: string; settings: SpaceCollaboration }) {
  return (
    <ChooseForm action={setCollaborationAction} failed="Could not save who comments and suggests.">
      <input type="hidden" name="spaceId" value={spaceId} />
      <ul className="lib-switch-rows">
        <Row id="space-comments-from" name="commentsFrom" label="Who can comment" hint={FROM[settings.commentsFrom].comments} values={FROM_CHOICES} current={settings.commentsFrom} words={(v) => FROM[v].label} />
        <Row id="space-suggestions-from" name="suggestionsFrom" label="Who can suggest changes" hint={FROM[settings.suggestionsFrom].suggestions} values={FROM_CHOICES} current={settings.suggestionsFrom} words={(v) => FROM[v].label} />
        <Row id="space-review-asks" name="reviewAsks" label="Who reviews a suggestion" hint={`${ASKS[settings.reviewAsks].label}. ${ASKS[settings.reviewAsks].hint}`} values={ASK_CHOICES} current={settings.reviewAsks} words={(v) => ASKS[v].label} />
      </ul>
    </ChooseForm>
  );
}
