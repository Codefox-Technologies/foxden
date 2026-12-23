import { Box, CalendarDays, ClipboardList, FileText, FolderKanban, House, Layers, LayoutGrid, Megaphone, Package, Receipt, Target, TriangleAlert, Truck, Users, Wrench } from "lucide-react";
import type { BoardColour, BoardIcon } from "@/lib/ui/board-look";

const ICONS: Record<BoardIcon, typeof Box> = {
  wrench: Wrench, package: Package, box: Box, folder: FolderKanban, truck: Truck, users: Users, receipt: Receipt, file: FileText,
  clipboard: ClipboardList, alert: TriangleAlert, calendar: CalendarDays, target: Target, layers: Layers, home: House, megaphone: Megaphone, grid: LayoutGrid,
};

/** Decorative: the name always sits beside it. */
export function BoardTile({ colour, icon, size = "sm" }: { colour: BoardColour; icon: BoardIcon; size?: "sm" | "md" | "lg" }) {
  const Icon = ICONS[icon] ?? LayoutGrid;
  const px = size === "lg" ? 20 : size === "md" ? 16 : 14;
  return (
    <span className="sx-tile" data-colour={colour} data-size={size} aria-hidden="true">
      <Icon size={px} strokeWidth={2} />
    </span>
  );
}
