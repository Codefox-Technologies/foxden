import { Bug, Flag, Handshake, Laptop, ListChecks, Map as MapIcon, MessageSquare, Share2, Store, Ticket, UserPlus } from "lucide-react";
import type { BoardColour, BoardIcon } from "@/lib/ui/board-look";
import type { TemplateIcon } from "@/lib/templates/look";
import { BoardTile } from "@/components/shell/BoardTile";

/** Kept out of BoardTile, which the rail draws on every page. */
const MORE: Partial<Record<TemplateIcon, typeof Bug>> = {
  handshake: Handshake, message: MessageSquare, map: MapIcon, bug: Bug, share: Share2, userplus: UserPlus, laptop: Laptop, ticket: Ticket, flag: Flag, list: ListChecks, store: Store,
};

export function TemplateTile({ colour, icon, size = "sm" }: { colour: BoardColour; icon: TemplateIcon; size?: "sm" | "md" | "lg" }) {
  const Icon = MORE[icon];
  if (!Icon) return <BoardTile colour={colour} icon={icon as BoardIcon} size={size} />;
  const px = size === "lg" ? 20 : size === "md" ? 16 : 14;
  return <span className="sx-tile" data-colour={colour} data-size={size} aria-hidden="true"><Icon size={px} strokeWidth={2} /></span>;
}
