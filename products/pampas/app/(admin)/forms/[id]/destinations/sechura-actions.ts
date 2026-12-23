"use server";

import type { PampasBoard, PampasBoardField } from "@codefox/shared/contracts/pampas-sechura.ts";
import { requirePageUser } from "@/lib/auth/require-page-user";
import { sechuraBoard, sechuraBoards } from "@/lib/destinations/sechura";

// What the Sechura destination's dialog asks of Sechura, always as the signed-in person: the boards they may add
// records to, and one such board's fields. A board they cannot add to is never listed and never described.

export type SechuraBoardsAnswer = { state: "found"; boards: PampasBoard[] } | { state: "no_access" | "unreachable" | "off" };

export async function sechuraBoardsAction(): Promise<SechuraBoardsAnswer> {
  const user = await requirePageUser();
  if (user.kind !== "person") return { state: "no_access" };
  return (await sechuraBoards(user.email)) ?? { state: "off" };
}

export type SechuraBoardAnswer =
  | { state: "found"; name: string; fields: PampasBoardField[]; blocked: string[] }
  | { state: "no_access" | "gone" | "unreachable" | "off" };

export async function sechuraBoardAction(boardId: string): Promise<SechuraBoardAnswer> {
  const user = await requirePageUser();
  if (user.kind !== "person" || typeof boardId !== "string" || !/^[A-Za-z0-9_.:-]{1,120}$/.test(boardId)) return { state: "gone" };
  const answer = await sechuraBoard(user.email, boardId);
  if (!answer) return { state: "off" };
  return answer.state === "found" ? { state: "found", name: answer.board.name, fields: answer.fields, blocked: answer.blocked } : answer;
}
