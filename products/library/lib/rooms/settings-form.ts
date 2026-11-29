/**
 * What a room's settings form changed (components/rooms/RoomSettingsForm.tsx). The form posts each field beside
 * what it showed when it was drawn (`was_<field>`), and only a field whose value differs from that is a change: a
 * form left open while someone else blocked a domain, switched the address check or unpublished the room sends none
 * of that back, so saving it cannot undo what happened since (the rooms security review, finding 6).
 * `updateRoomSettings` (./rooms.ts) writes only what it is sent. A form with no record of what it showed is taken as
 * changing every field it posts.
 */
import type { RoomSettingsInput } from "./rooms";

/** The text fields the form posts; the address check is its one switch. */
export const SETTINGS_TEXT_FIELDS = ["preparedFor", "contactEmail", "expiresOn", "allowedDomains", "blockedDomains", "retentionDays"] as const;

// Line ends are sent as the browser pleases, so both sides are read the same way before they are compared.
const same = (v: string) => v.replace(/\r\n?/g, "\n").trim();
const text = (form: FormData, name: string) => String(form.get(name) ?? "");

export function changedSettings(form: FormData): Partial<RoomSettingsInput> {
  const changed = (name: string, now: string) => form.get(`was_${name}`) === null || same(text(form, `was_${name}`)) !== same(now);
  const patch: Partial<RoomSettingsInput> = {};
  for (const f of SETTINGS_TEXT_FIELDS) if (form.get(f) !== null && changed(f, text(form, f))) patch[f] = text(form, f);
  const verify = form.get("verifyEveryVisit") === "on";
  if (changed("verifyEveryVisit", verify ? "on" : "")) patch.verifyEveryVisit = verify;
  return patch;
}
