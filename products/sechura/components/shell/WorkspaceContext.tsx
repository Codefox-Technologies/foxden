"use client";

import { createContext, useContext, useMemo, type ReactNode } from "react";
import { DEFAULT_CLOCK, type ClientClock } from "@/lib/core/workspace/clock";
import { faceOf, type BoardColour, type BoardIcon } from "@/lib/ui/board-look";
import { WeekStartProvider } from "@/components/ui/WeekStart";
import { BoardTile } from "./BoardTile";
import type { Folder } from "@/lib/core/workspace/folders";
import type { AiTier } from "@/lib/ai/contract";

/** Outside the shell (a test, a public page) the defaults answer: Monday weeks and derived faces. */
type AiAvailability = Record<"column" | "step", Record<AiTier, string | null>>;
interface Ctx { clock: ClientClock; faces: ReadonlyMap<string, { colour: BoardColour; icon: BoardIcon }>; folders: readonly Folder[]; ai?: AiAvailability; peopleInAdmin?: boolean }
const WorkspaceCtx = createContext<Ctx>({ clock: DEFAULT_CLOCK, faces: new Map(), folders: [] });

export function WorkspaceProvider({ clock, boards, folders = [], ai, peopleInAdmin, children }: {
  ai?: AiAvailability;
  /** Foxden Admin says who may use this workspace. */
  peopleInAdmin?: boolean;
  clock: ClientClock; boards: ReadonlyArray<{ id: string; colour: BoardColour; icon: BoardIcon }>; folders?: readonly Folder[]; children: ReactNode;
}) {
  const value = useMemo(() => ({ clock, folders, ai, peopleInAdmin, faces: new Map(boards.map((b) => [b.id, { colour: b.colour, icon: b.icon }])) }), [clock, boards, folders, ai, peopleInAdmin]);
  return <WorkspaceCtx.Provider value={value}><WeekStartProvider value={clock.weekStart}>{children}</WeekStartProvider></WorkspaceCtx.Provider>;
}

export const useClock = (): ClientClock => useContext(WorkspaceCtx).clock;
export const useAiAvailability = () => useContext(WorkspaceCtx).ai;
export const usePeopleInAdmin = () => !!useContext(WorkspaceCtx).peopleInAdmin;
export const useFolders = (): readonly Folder[] => useContext(WorkspaceCtx).folders.filter((f) => !f.archived);

export function useBoardFace(board: { id: string; name: string }, typeName?: string | null) {
  const faces = useContext(WorkspaceCtx).faces;
  return faces.get(board.id) ?? faceOf(board, typeName);
}

export function BoardFace({ id, name, typeName, size }: { id: string; name: string; typeName?: string | null; size?: "sm" | "md" | "lg" }) {
  const face = useBoardFace({ id, name }, typeName);
  return <BoardTile colour={face.colour} icon={face.icon} size={size} />;
}
