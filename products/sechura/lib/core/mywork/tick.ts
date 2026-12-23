import { notFound } from "@/lib/core/errors";
import { moveRecordStage, type CommandContext } from "@/lib/core/records/commands";
import type { Id } from "@/lib/core/types";
import { myWorkItems } from "./my-work";

/**
 * Ticks off a record that names the actor: the status its deadline is tracked against moves to its first done stage,
 * through the command the status button uses, so the board's rules and automations apply. Answers the stage it left,
 * which taking the tick back returns it to; null when it was already so.
 */
export async function tickMine(ctx: CommandContext, input: { recordId: Id; done: boolean; back?: string }): Promise<string | null> {
  const [item] = (await myWorkItems(ctx.tx, ctx.actor, { includeDone: true, only: input.recordId })).items;
  if (!item?.tick) throw notFound();
  if (item.done === input.done) return null;
  // The stage it had is known only to whoever ticked it off.
  const to = input.done ? item.tick.to : input.back;
  if (!to) throw notFound();
  await moveRecordStage(ctx, { recordId: input.recordId, statusField: item.tick.field, stage: to });
  return item.tick.at;
}
