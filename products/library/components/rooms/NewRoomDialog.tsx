"use client";

import { useState } from "react";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm } from "@/packages/brand/react/ActionForm";
import { Select } from "@/packages/brand/react/controls";
import { Field } from "@/packages/brand/react/Form";
import { Input } from "@/packages/brand/react/inputs";
import { forWhomValue, parseForWhom, resolveFor, type ForWhomChoices } from "@/lib/rooms/for-whom-pick";
import { createRoomAction } from "@/app/(app)/rooms/actions";
import styles from "./editor/editor.module.css";

/**
 * Asks only for the name. The space and the type are already chosen, and named; everything else is decided
 * by `resolveFor`, again on the server. A room for a deal goes to its client's space; where it cannot, it
 * says why and asks for a space before anything is made.
 */
export function NewRoomForm({ data, fennecDeal, pageId, dealNote }: { data: ForWhomChoices; fennecDeal?: string | null; pageId?: string | null; dealNote?: string | null }) {
  const start = parseForWhom(data.start ?? "");
  const deal = start?.kind === "deal" ? start : null;
  const opened = start ? resolveFor(start, data.context) : null;
  // The space it was opened from; else the one the person was last in, or used most recently (`usualSpaceFor`); never just the first in the list.
  const [spaceId, setSpaceId] = useState(deal ? (opened?.spaceId ?? "") : data.context.fromSpaceId ?? data.usualSpaceId ?? data.spaces.find((s) => s.group !== "Personal")?.id ?? data.spaces[0]?.id ?? "");
  const spaceName = data.spaces.find((s) => s.id === spaceId)?.name ?? null;
  const pick = deal ?? ({ kind: "space", spaceId } as const);
  const [picked, setPicked] = useState<string | null>(null);
  const type = data.presets.find((p) => p.kind === (picked ?? resolveFor(pick, data.context)?.preset)) ?? data.presets[0];
  const groups = [...new Set(data.spaces.map((s) => s.group))];
  return (
    <ActionForm<ActionState> action={createRoomAction} className={styles.newRoom}>
      <input type="hidden" name="for" value={forWhomValue(pick)} />
      {fennecDeal && <input type="hidden" name="fennecDeal" value={fennecDeal} />}
      {pageId && <input type="hidden" name="pageId" value={pageId} />}
      <Field label="Name">
        <Input name="name" required maxLength={120} autoComplete="off" data-autofocus="" placeholder="Such as Welcome pack" defaultValue={deal && !data.dealUnread ? opened?.name : undefined} />
      </Field>
      {data.noPlace && (
        <p className="lib-banner" role="note">
          <span>
            {data.noPlace.says} {data.noPlace.ask ? "Or choose another space for the room." : "Choose where the room goes."}
          </span>
          {data.noPlace.ask ? <a href={data.noPlace.ask}>Open the space to ask</a> : null}
        </p>
      )}
      {data.noPlace || (data.spaces.length > 1 && !deal) ? (
        <Field label="Pages from" hint={spaceName ? `The room lives in ${spaceName}: it shows ${spaceName}'s pages, and a page made for the room is saved there. You can add pages from other spaces later.` : undefined}>
          <Select name="spaceId" value={spaceId} onChange={(event) => setSpaceId(event.currentTarget.value)} search={data.spaces.length > 8} required>
            {data.noPlace && <option value="">Choose a space</option>}
            {groups.map((g) => (
              <optgroup key={g} label={g}>
                {data.spaces
                  .filter((s) => s.group === g)
                  .map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
              </optgroup>
            ))}
          </Select>
        </Field>
      ) : (
        <>
          <input type="hidden" name="spaceId" value={spaceId} />
          {spaceName && deal && <p className="fx-hint">The room goes in {spaceName}, the client&apos;s space, and shows its pages.</p>}
          {spaceName && !deal && <p className="fx-hint">The room lives in {spaceName}, the one space you can make a room in.</p>}
        </>
      )}
      {data.presets.length > 1 && type && (
        <div className="lib-stack lib-tight">
          <Field label="Type">
            <Select name="preset" value={type.kind} onChange={(event) => setPicked(event.currentTarget.value)}>
              {data.presets.map((p) => (
                <option key={p.kind} value={p.kind}>
                  {p.name}
                </option>
              ))}
            </Select>
          </Field>
          <p className="fx-hint" aria-live="polite">
            {type.says}
          </p>
        </div>
      )}
      {deal && <p className="fx-hint">{dealNote ?? "Linked to the deal it was opened from."}</p>}
      <div>
        <button type="submit" className="fx-btn fx-btn-primary" disabled={!spaceId}>
          Create room
        </button>
      </div>
    </ActionForm>
  );
}
