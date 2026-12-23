/** Read from Library's copy (`fennec_rooms`), so a view never waits on Fennec. */
import { roomDeal } from "@/lib/integrations/fennec/rooms";
import type { LookSourceModule } from "../look";

export const fennecLook: LookSourceModule = {
  async read(db, room) {
    if (!room.fennecDealId) return null;
    const row = await roomDeal(db, room);
    if (!row || (!row.accent && !row.logoType)) return null;
    return { accent: row.accent, logo: row.logoType && row.logoSha256 ? { type: row.logoType, sha256: row.logoSha256 } : null, name: row.companyName };
  },
  async logo(db, room) {
    if (!room.fennecDealId) return null;
    const row = await roomDeal(db, room);
    return row?.logo && row.logoType && row.logoSha256 ? { bytes: Buffer.from(row.logo), type: row.logoType, sha256: row.logoSha256 } : null;
  },
};
