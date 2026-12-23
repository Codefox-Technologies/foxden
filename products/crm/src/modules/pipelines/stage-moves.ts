/**
 * Import-free: the browser asks its questions from this and the services record the answers from it, so
 * the two cannot disagree about what is a skip, a close or a move back. A lead's stages read "back" off
 * `LEAD_WORKING_STAGES` instead.
 */

export interface StagePlace {
  id: string;
  position: number;
  isWon: boolean;
  isLost: boolean;
}

/**
 * Its position, with won and lost after every open stage, so leaving won or lost for any open stage is a
 * move back.
 */
export function dealStageRank(stage: Pick<StagePlace, "position" | "isWon" | "isLost">): number {
  return stage.isWon || stage.isLost ? Number.POSITIVE_INFINITY : stage.position;
}

/**
 * `back`: to an earlier open stage, or out of won or lost ("Was the earlier move a mistake?"). `sure`:
 * into won or lost, or forward past at least one open stage, naming the stages it skips. null: one stage
 * on, or a move the state machine refuses anyway. A screen step only: the services take whatever they are
 * sent.
 */
export function dealMoveQuestion<S extends StagePlace>(
  stages: readonly S[],
  from: S,
  to: S,
): { ask: "back" } | { ask: "sure"; skipped: S[] } | null {
  const fromRank = dealStageRank(from);
  const toRank = dealStageRank(to);
  if (toRank < fromRank) return { ask: "back" };
  if (toRank === fromRank) return null;
  if (to.isWon || to.isLost) return { ask: "sure", skipped: [] };
  const skipped = stages.filter((s) => dealStageRank(s) > fromRank && dealStageRank(s) < toRank);
  return skipped.length > 0 ? { ask: "sure", skipped } : null;
}

interface RecordedMove {
  /** The audit row's id: what a move back names in `undoes`. */
  id: string;
  from: string | null;
  to: string | null;
  /**
   * A move back's answer to "Was the earlier move a mistake?": true for Yes; false, null or missing for No
   * or nobody answered. A forward move has none.
   */
  mistake?: boolean | null;
}

/** A move back that did not say "it was a mistake" stands by every move before it. */
const standsBy = (move: RecordedMove, rank: (stage: string) => number) =>
  rank(move.to ?? "") < rank(move.from ?? "") && move.mistake !== true;

/**
 * The latest forward move into each stage beyond `target`, back to where the record last stood at or
 * before it, or to a move back that stood by what came before (answered No, or nobody answered), so a
 * later Yes cannot take those back. A move back answered Yes is passed over: what it undid is voided
 * already. `history` is newest first. `rank` orders the stages; one it does not know ranks -1 and ends the
 * walk. A deal adds its opening as the oldest entry (`from` null).
 */
export function undoneMoves(
  history: readonly RecordedMove[],
  rank: (stage: string) => number,
  target: string,
): string[] {
  const floor = rank(target);
  const entered = new Set<string>();
  const undone: string[] = [];
  for (const move of history) {
    if (move.to === null || rank(move.to) <= floor || standsBy(move, rank)) break;
    if (rank(move.to) > rank(move.from ?? "") && !entered.has(move.to)) {
      entered.add(move.to);
      undone.push(move.id);
    }
  }
  return undone;
}

/**
 * Every move back since the record last stood at or before `target` that landed above it, up to and
 * including the first one that stood by what came before it. A move back can prove the stage it lands on,
 * so a further "it was a mistake" must take that proof back too, even when the move back was answered No.
 * Every one, not only the latest into each stage: a later one found the earlier one's row still counting
 * and proved nothing itself.
 */
export function undoneMovesBack(
  history: readonly RecordedMove[],
  rank: (stage: string) => number,
  target: string,
): string[] {
  const floor = rank(target);
  const back: string[] = [];
  for (const move of history) {
    if (move.to === null || rank(move.to) <= floor) break;
    if (rank(move.to) < rank(move.from ?? "")) back.push(move.id);
    if (standsBy(move, rank)) break;
  }
  return back;
}
