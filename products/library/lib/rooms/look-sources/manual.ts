import { and, eq } from "drizzle-orm";
import { rooms } from "@/lib/db/schema";
import type { LookSourceModule } from "../look";

export const manualLook: LookSourceModule = {
  async read(db, room) {
    const [row] = await db.select({ accent: rooms.accent, logoType: rooms.logoType, logoSha256: rooms.logoSha256 }).from(rooms).where(and(eq(rooms.id, room.id), eq(rooms.organisationId, room.organisationId)));
    if (!row || (!row.accent && !row.logoType)) return null;
    return { accent: row.accent, logo: row.logoType && row.logoSha256 ? { type: row.logoType, sha256: row.logoSha256 } : null, name: null };
  },
  async logo(db, room) {
    const [row] = await db.select({ logo: rooms.logo, type: rooms.logoType, sha256: rooms.logoSha256 }).from(rooms).where(and(eq(rooms.id, room.id), eq(rooms.organisationId, room.organisationId)));
    return row?.logo && row.type && row.sha256 ? { bytes: Buffer.from(row.logo), type: row.type, sha256: row.sha256 } : null;
  },
};
