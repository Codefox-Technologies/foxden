/**
 * What a room linked to a Fennec deal keeps of it (0027's `fennec_rooms`): the
 * deal's title and its page in Fennec, its company, and the company's brand kit, read when the room is
 * made from the deal and again when its owner asks on the Look tab. The room's page and its look read this
 * copy, so neither waits on Fennec. A brand kit's logo is kept only when its bytes are the image Fennec
 * says they are (a PNG, JPEG or WebP, by their own bytes, within `LIBRARY_BRAND_LOGO_KB`, matching its
 * SHA-256); otherwise the colour alone is worn.
 */
import { and, eq } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { fennecRooms, type LogoType } from "@/lib/db/schema";
import { readLogo } from "@/lib/render/brand";
import type { RoomRow } from "@/lib/rooms/rooms";
import { LOOKUP_WORDS, readBrandKit, readDeal, type LookupOptions } from "./lookup";

export type RoomDealRow = typeof fennecRooms.$inferSelect;

/** The room's deal as Library last read it, or null. */
export async function roomDeal(db: DbOrTx, room: Pick<RoomRow, "id" | "organisationId">): Promise<RoomDealRow | null> {
  const [row] = await db.select().from(fennecRooms).where(and(eq(fennecRooms.organisationId, room.organisationId), eq(fennecRooms.roomId, room.id)));
  return row ?? null;
}

export async function logoOf(logo: { contentType: string; base64: string; sha256: string } | null): Promise<{ logo: Buffer; logoType: LogoType; logoSha256: string } | null> {
  if (!logo) return null;
  const bytes = Buffer.from(logo.base64, "base64");
  const read = await readLogo(bytes);
  return read.ok && read.sha256 === logo.sha256 ? { logo: bytes, logoType: read.type, logoSha256: read.sha256 } : null;
}

/** Reads the room's deal and its company's brand kit from Fennec into the room's copy. Answers what it could not read. */
export async function readRoomDeal(db: DbOrTx, room: Pick<RoomRow, "id" | "organisationId" | "fennecDealId">, opts: LookupOptions = {}): Promise<{ ok: true; row: RoomDealRow } | { ok: false; message: string }> {
  if (!room.fennecDealId) return { ok: false, message: "This room is not linked to a Fennec deal." };
  const deal = await readDeal(room.organisationId, room.fennecDealId, opts);
  if (!deal.ok) return { ok: false, message: LOOKUP_WORDS[deal.why] };
  if (!deal.answer.found) return { ok: false, message: "Fennec has no such deal any more." };
  const d = deal.answer.deal;
  let look: { accent: string | null; logo: Buffer | null; logoType: LogoType | null; logoSha256: string | null } = { accent: null, logo: null, logoType: null, logoSha256: null };
  if (d.company) {
    const kit = await readBrandKit(room.organisationId, d.company.id, opts);
    if (kit.ok && kit.answer.found) look = { accent: kit.answer.accent, ...((await logoOf(kit.answer.logo)) ?? { logo: null, logoType: null, logoSha256: null }) };
  }
  const values = {
    organisationId: room.organisationId,
    roomId: room.id,
    dealId: d.id,
    dealTitle: d.title,
    dealUrl: d.url,
    companyId: d.company?.id ?? null,
    companyName: d.company?.name ?? null,
    ...look,
    readAt: new Date(),
  };
  const [row] = await db.insert(fennecRooms).values(values).onConflictDoUpdate({ target: [fennecRooms.organisationId, fennecRooms.roomId], set: values }).returning();
  return { ok: true, row: row! };
}
