/**
 * A room's look from the deal's company in Fennec (design §11.7: "from Fennec's brand kit when linked to
 * a deal"): the colour and logo of the company's brand kit, as Library last read it
 * from Fennec (`fennec_rooms`, lib/integrations/fennec/rooms.ts), so a view never waits on Fennec. A room
 * with no deal, or a kit with nothing in it, gives nothing, and the room wears Library's own look. A
 * person's choice outranks it: setting the look on the room by hand moves the room off this source.
 */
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
