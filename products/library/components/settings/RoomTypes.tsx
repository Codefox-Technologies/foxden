"use client";

import { useState } from "react";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm } from "@/packages/brand/react/ActionForm";
import { Switch } from "@/packages/brand/react/Choice";
import { Button, Chip } from "@/packages/brand/react/controls";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/packages/brand/react/Dialog";
import { Segmented } from "@/packages/brand/react/Filter";
import { Field } from "@/packages/brand/react/Form";
import { Icon } from "@/packages/brand/react/icons";
import { Input, NumberInput } from "@/packages/brand/react/inputs";
import { List, ListItem } from "@/packages/brand/react/List";
import { RowActions } from "@/packages/brand/react/RowActions";
import { ListBand } from "@/components/shell/ListBand";
import { deleteRoomTypeAction, saveRoomTypeAction, setRoomTypeOfferedAction, setUsualRoomTypeAction } from "@/app/(app)/settings/room-types/actions";
import { MAX_DAYS, NEW_ROOM_TYPE, roomTypeSays, type RoomTypeSettings, type RoomTypeView } from "@/lib/rooms/room-type-words";
import { toastNotice, toastRefusal } from "./saved";

const roomsWords = (n: number) => (n === 0 ? "No rooms yet" : n === 1 ? "1 room" : `${n.toLocaleString("en-GB")} rooms`);

/** The editor's subject: a type to change, or a new one of the company's own. */
type Editing = { type: RoomTypeView | null; turn: number };

/**
 * Settings, Room types: what a new room starts with, as a list a manager reads. Each type is one row that says what
 * it does in a sentence (`roomTypeSays`), with how many rooms were made as it; the one new rooms start from is
 * marked. A row opens its editor in a dialog (`RoomTypeEditor`), and New room type opens the same editor empty; its menu makes it the one new rooms start from,
 * hides it from New room, or deletes one of the company's own that no room uses. Hidden types sit in their own list
 * underneath, one press from being offered again.
 */
export function RoomTypes({ types }: { types: RoomTypeView[] }) {
  const [editing, setEditing] = useState<Editing | null>(null);
  const open = (type: RoomTypeView | null) => setEditing((was) => ({ type, turn: (was?.turn ?? 0) + 1 }));
  const offered = types.filter((t) => !t.hidden);
  const hidden = types.filter((t) => t.hidden);

  const row = (t: RoomTypeView) => (
    <ListItem
      key={t.kind}
      wrap
      title={t.name}
      onSelect={() => open(t)}
      lead={
        <span className="fx-layout-icon" aria-hidden>
          <Icon name={t.hidden ? "eye-off" : "briefcase"} size={18} />
        </span>
      }
      sub={
        <>
          <span>{roomTypeSays(t)}</span>
          {t.description ? <span>{t.description}</span> : null}
        </>
      }
      meta={
        <>
          {t.usual && <Chip tone="accent">New rooms start here</Chip>}
          <span>{roomsWords(t.rooms)}</span>
        </>
      }
      trail={
        <RowActions
          label={`Actions for ${t.name}`}
          actions={[
            { label: "Change", icon: <Icon name="pencil" />, run: () => open(t) },
            {
              label: "Start new rooms here",
              icon: <Icon name="star" />,
              hidden: t.usual,
              run: () => setUsualRoomTypeAction(t.kind),
              done: `New rooms now start as ${t.name}. Anyone making a room can still pick another type.`,
            },
            {
              label: "Hide from New room",
              icon: <Icon name="eye-off" />,
              hidden: t.hidden || t.usual,
              run: () => setRoomTypeOfferedAction(t.kind, false),
              done: `${t.name} is hidden. ${t.rooms ? "Rooms already made as it are not changed." : "Offer it again from the list underneath."}`,
            },
            {
              label: "Offer again",
              icon: <Icon name="eye" />,
              hidden: !t.hidden,
              run: () => setRoomTypeOfferedAction(t.kind, true),
              done: `${t.name} is offered in New room again.`,
            },
            {
              label: "Delete",
              icon: <Icon name="trash-2" />,
              tone: "danger",
              hidden: !t.own || t.usual || t.rooms > 0,
              confirm: { title: `Delete ${t.name}?`, message: "No room was made as it, so nothing else changes. This cannot be undone.", confirmLabel: "Delete" },
              run: () => deleteRoomTypeAction(t.kind),
              done: `${t.name} is deleted.`,
            },
          ]}
        />
      }
    />
  );

  return (
    <>
      <section className="lib-section" aria-label="Room types offered in New room">
        <div className="lib-card-list">
          <ListBand label="Room types offered in New room" count={offered.length} one="type offered in New room" many="types offered in New room">
            <Button variant="primary" size="sm" leading={<Icon name="plus" />} onClick={() => open(null)}>
              New room type
            </Button>
          </ListBand>
          <List label="Room types offered in New room" className="lib-room-types">{offered.map(row)}</List>
        </div>
        <p className="fx-hint">A room keeps its type. Its closing day and its other settings are the room&apos;s own to change afterwards, in its Settings.</p>
      </section>
      {hidden.length > 0 && (
        <section className="lib-section" aria-labelledby="room-types-hidden">
          <h2 id="room-types-hidden">Hidden</h2>
          <p className="lib-lede">Not offered in New room. Rooms already made as one of these are not changed.</p>
          <div className="lib-card-list">
            <List label="Hidden room types" className="lib-room-types">{hidden.map(row)}</List>
          </div>
        </section>
      )}
      <Dialog open={editing !== null} onOpenChange={(on) => !on && setEditing(null)}>
        <DialogContent closeLabel="Close">{editing && <RoomTypeEditor key={`${editing.type?.kind ?? "new"}:${editing.turn}`} type={editing.type} onDone={() => setEditing(null)} />}</DialogContent>
      </Dialog>
    </>
  );
}

/**
 * One type's editor, in its dialog: its name and what it is for, what people may do with its pages, how they get in,
 * and when a room made as it closes. The line under its name is the type in a sentence, rewritten as each control is
 * changed, so a manager reads what they are about to save. One Save; a refusal stays with what was typed.
 */
function RoomTypeEditor({ type, onDone }: { type: RoomTypeView | null; onDone: () => void }) {
  const start: RoomTypeSettings = type ?? NEW_ROOM_TYPE;
  const [now, setNow] = useState<RoomTypeSettings>(start);
  const [closeDays, setCloseDays] = useState(String(start.expiryDays ?? 30));
  const [keepDays, setKeepDays] = useState(String(start.retentionDays ?? 365));
  const [closes, setCloses] = useState(start.expiryDays ? "after" : "never");
  const [keeps, setKeeps] = useState(start.retentionDays ? "days" : "life");
  const set = (change: Partial<RoomTypeSettings>) => setNow((was) => ({ ...was, ...change }));
  const whole = (raw: string) => {
    const n = Number(raw);
    return Number.isInteger(n) && n >= 1 && n <= MAX_DAYS ? n : null;
  };
  // What Save would write, for the sentence: a choice that needs days and has none yet reads as not set.
  const shown: RoomTypeSettings = { ...now, expiryDays: closes === "after" ? whole(closeDays) : null, retentionDays: keeps === "days" ? whole(keepDays) : null };
  return (
    <>
      <DialogTitle>{type ? type.name : "New room type"}</DialogTitle>
      <DialogDescription aria-live="polite">{roomTypeSays(shown)}</DialogDescription>
      <ActionForm<ActionState>
        action={saveRoomTypeAction.bind(null, type?.kind ?? null)}
        className="lib-stack lib-room-type-form"
        onError={toastRefusal(type ? `${type.name} was not saved` : "The room type was not added")}
        onSuccess={(state) => {
          toastNotice(state);
          onDone();
        }}
      >
        <Field label="Name" hint="What people pick in New room.">
          <Input name="name" required maxLength={80} defaultValue={type?.name ?? ""} autoComplete="off" data-autofocus={type ? undefined : ""} placeholder={type ? undefined : "Such as Board papers"} />
        </Field>
        <Field label="What it is for" optional>
          <Input name="description" maxLength={300} defaultValue={type?.description ?? ""} autoComplete="off" placeholder={type ? undefined : "Such as papers for each board meeting"} />
        </Field>
        <fieldset className="lib-stack lib-room-type-part">
          <legend className="lib-group-label">Its pages</legend>
          <p className="fx-hint">Each page added to the room starts this way. Any page can be changed in its room.</p>
          <Switch name="downloads" checked={now.downloads} onCheckedChange={(downloads) => set({ downloads })} label="People can download" labelPosition="left" />
          <Switch name="print" checked={now.print} onCheckedChange={(print) => set({ print })} label="People can print" labelPosition="left" />
          <Switch
            name="watermark"
            checked={now.watermark}
            onCheckedChange={(watermark) => set({ watermark })}
            label="Stamp PDFs with the reader's address"
            description="On every page of a PDF they view or download, so a copy passed on names who it came from."
            labelPosition="left"
          />
        </fieldset>
        <fieldset className="lib-stack lib-room-type-part">
          <legend className="lib-group-label">The room</legend>
          <Switch
            name="verifyEveryVisit"
            checked={now.verifyEveryVisit}
            onCheckedChange={(verifyEveryVisit) => set({ verifyEveryVisit })}
            label="Check their address on every visit"
            description="A code goes to their own address each time, so a forwarded link does not open. Needs email to be set up."
            labelPosition="left"
          />
          <Field label="It closes">
            <Segmented label="It closes" name="closes" value={closes} onValueChange={setCloses} options={[{ value: "never", label: "When you close it" }, { value: "after", label: "After a number of days" }]} />
          </Field>
          {closes === "after" && (
            <Field label="Days until it closes" hint="Counted from the day the room is made. After that every link says it has closed.">
              <NumberInput name="expiryDays" min={1} max={MAX_DAYS} value={closeDays} onValueChange={setCloseDays} unit="days" required />
            </Field>
          )}
          <Field label="Visit records are kept">
            <Segmented label="Visit records are kept" name="keeps" value={keeps} onValueChange={setKeeps} options={[{ value: "life", label: "As long as the room" }, { value: "days", label: "For a number of days" }]} />
          </Field>
          {keeps === "days" && (
            <Field label="Days a visit record is kept" hint="Who opened what, and for how long. Older records are deleted.">
              <NumberInput name="retentionDays" min={1} max={MAX_DAYS} value={keepDays} onValueChange={setKeepDays} unit="days" required />
            </Field>
          )}
        </fieldset>
        <DialogFooter>
          <Button type="button" onClick={onDone}>
            Cancel
          </Button>
          <Button variant="primary" type="submit">
            {type ? "Save" : "Add room type"}
          </Button>
        </DialogFooter>
      </ActionForm>
    </>
  );
}
