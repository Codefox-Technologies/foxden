/**
 * "Signed documents in Vulpes rooms go to" (migration 0034): who a Vulpes
 * Library room may show this organisation's signed documents to, once
 * Library's door is paired (LIBRARY_CORSAC_SECRET). An admin's choice, on
 * Settings or through the `set_library_room_delivery` MCP tool, recorded in
 * `admin_events` either way (`./setting.ts`).
 *
 * The default is the document's own recipients, so one client's signed NDA is
 * never shown in another client's room. Whatever it says, Corsac still decides
 * at every view (`./delivery.ts`), and a document that is not completed, or is
 * private, never goes to anyone.
 *
 * The words only, with no imports: the Settings form is a client component.
 */

export const LIBRARY_ROOM_DELIVERY = ["recipients", "any_verified", "never"] as const;
export type LibraryRoomDelivery = (typeof LIBRARY_ROOM_DELIVERY)[number];

export const LIBRARY_ROOM_DELIVERY_LABEL = "Signed documents in Vulpes rooms go to";

/** The words Settings shows for each choice, and the MCP tool's result repeats. */
export const LIBRARY_ROOM_DELIVERY_COPY: Record<LibraryRoomDelivery, { label: string; hint: string }> = {
  recipients: {
    label: "Its recipients",
    hint: "A room visitor whose address a code proved is one of the document's own recipients.",
  },
  any_verified: {
    label: "Any verified visitor",
    hint: "Any room visitor whose address a code proved, recipient or not.",
  },
  never: {
    label: "Never",
    hint: "No Vulpes room is shown a signed document from Corsac.",
  },
};

export function isLibraryRoomDelivery(value: unknown): value is LibraryRoomDelivery {
  return typeof value === "string" && (LIBRARY_ROOM_DELIVERY as readonly string[]).includes(value);
}
