import type { FilingKind } from "@codefox/shared/contracts/library-filing.ts";
import { recordAdminEvent } from "@/lib/auth/agents";
import type { DbOrTx } from "@/lib/db/client";
import { getInstanceSettings, updateInstanceSettings } from "@/lib/settings";
import type { LibraryFilingFrom } from "./filing-from";
import type { LibraryRoomDelivery } from "./room-delivery";

/**
 * Run it in the caller's transaction, so the setting and its record land together. A repeat of the current
 * value records nothing.
 */
export async function setLibraryRoomDelivery(
  dbx: DbOrTx,
  actorUserId: string,
  delivery: LibraryRoomDelivery,
): Promise<{ delivery: LibraryRoomDelivery; previous: LibraryRoomDelivery }> {
  const previous = (await getInstanceSettings(dbx)).libraryRoomDelivery;
  if (previous === delivery) return { delivery, previous };
  await updateInstanceSettings(dbx, { libraryRoomDelivery: delivery });
  await recordAdminEvent(dbx, {
    actorUserId,
    action: "library_room_delivery.set",
    subjectId: "instance_settings",
    detail: { from: previous, to: delivery },
  });
  return { delivery, previous };
}

/**
 * In the caller's transaction, with its record. An empty list files nothing. A repeat records nothing, and a
 * caller that names no `from` leaves it as it is.
 */
export async function setLibraryFiling(
  dbx: DbOrTx,
  actorUserId: string,
  kinds: FilingKind<"corsac">[],
  from?: LibraryFilingFrom,
): Promise<{ kinds: FilingKind<"corsac">[]; previous: FilingKind<"corsac">[]; from: LibraryFilingFrom; previousFrom: LibraryFilingFrom }> {
  const held = await getInstanceSettings(dbx);
  const previous = held.libraryFiling;
  const previousFrom = held.libraryFilingFrom;
  const next = [...new Set(kinds)].sort();
  const nextFrom = from ?? previousFrom;
  if (previous.join() === next.join() && previousFrom === nextFrom) return { kinds: next, previous, from: nextFrom, previousFrom };
  await updateInstanceSettings(dbx, { libraryFiling: next, libraryFilingFrom: nextFrom });
  await recordAdminEvent(dbx, {
    actorUserId,
    action: "library_filing.set",
    subjectId: "instance_settings",
    detail: { from: previous, to: next, ...(previousFrom === nextFrom ? {} : { documentsFrom: previousFrom, documentsTo: nextFrom }) },
  });
  return { kinds: next, previous, from: nextFrom, previousFrom };
}
