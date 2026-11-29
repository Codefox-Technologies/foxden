/**
 * Which stage moves ask first, and which earlier moves a move back undoes.
 *
 * Pure and import-free, like `slug.ts`: the board and the opportunity page ask
 * their questions from it in the browser, and both services record the answers
 * from it, so a deal's screens and its service can never disagree about what
 * counts as a skip, a close or a move back. A lead's stage bar and its service
 * each read "back" off the working-stage order (`LEAD_WORKING_STAGES`) instead.
 */

/** What a move needs to know about a deal stage. */
export interface StagePlace {
  id: string;
  position: number;
  isWon: boolean;
  isLost: boolean;
}

/**
 * A deal stage's place in the order these checks read: its position, with won
 * and lost after every open stage. So leaving won or lost for any open stage is
 * a move back, whatever the positions say.
 */
export function dealStageRank(stage: Pick<StagePlace, "position" | "isWon" | "isLost">): number {
  return stage.isWon || stage.isLost ? Number.POSITIVE_INFINITY : stage.position;
}

/**
 * What a person is asked before a deal moves from `from` to `to`:
 *
 *  - `back`: to an earlier open stage, or out of won or lost: "Was the
 *    earlier move a mistake?";
 *  - `sure`: into won or lost, or forward past at least one open stage:
 *    "Are you sure?", naming the stages it skips (none for a close: losing a
 *    deal at Qualified skips nothing);
 *  - null: one stage on, which stays one click, or a move the state machine
 *    refuses anyway (won ↔ lost).
 *
 * A screen step only: the services take whatever they are sent.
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

/** One stage move as the audit trail keeps it. */
export interface RecordedMove {
  /** The audit row's id: what a move back names in `undoes`. */
  id: string;
  from: string | null;
  to: string | null;
  /**
   * A move back's answer to "Was the earlier move a mistake?", as its audit
   * row recorded it: true for Yes; false, null or missing for No or nobody
   * answered. A forward move has none.
   */
  mistake?: boolean | null;
}

/** A move back that did not say "it was a mistake" stood by every move before it. */
const standsBy = (move: RecordedMove, rank: (stage: string) => number) =>
  rank(move.to ?? "") < rank(move.from ?? "") && move.mistake !== true;

/**
 * The forward moves a move back to `target` undoes: the latest forward move
 * into each stage beyond `target`, since the record last stood at or before it
 * or a move back stood by what came before.
 *
 * The first stop keeps an earlier round trip out: of a deal that went into
 * Proposal and back twice, the second move back undoes only the second move in.
 * The second is rule 6's "No: they stay, because the step really happened": a
 * move back answered No (or that nobody answered) confirms every move before
 * it, so a later Yes cannot take them back. A move back answered Yes is passed
 * over, since what it undid is voided already; that is also why only the
 * latest move into each stage is named.
 *
 * `history` is newest first. `rank` orders the stages; a stage it does not
 * know ranks -1 and ends the walk, as a stage at the bottom would. A deal adds
 * its opening as the oldest entry (`from` null), so a stage it was opened in
 * can be taken back like one it was moved into.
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
 * The moves back a move back to `target` takes back in turn: every move back
 * since the record last stood at or before `target` that landed above it, up
 * to and including the first one that stood by what came before it.
 *
 * The milestone log has a move back prove the stage it lands on when nothing
 * there counts any more, so going back below that stage with "it was a
 * mistake" must take that proof back too, as `undoneMoves` does a forward
 * move's. That holds for a move back answered No as well: its own proof is
 * what the new Yes takes back, while the moves it stood by stay. Every one,
 * not the latest into each stage: a later move back into a stage found the
 * earlier one's row still counting and proved nothing itself.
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
