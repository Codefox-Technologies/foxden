import { ApiError } from "@/lib/api/errors";
import { moveRecordBoardOp, moveRecordStageOp, placeRecordOp } from "@/lib/api/operations";
import { route } from "@/lib/api/rest";

export const dynamic = "force-dynamic";

/**
 * {stage, status_field?} or {board}, or a place in its board's order: one of {before}, {after} (another record of the board) and {position: top
 * bottom}.
 */
export const POST = route(null, {
  body: true,
  input: ({ params, body }) => ({ ...body, record: params.id }),
  pick: (input) => {
    const place = input.before !== undefined || input.after !== undefined || input.position !== undefined;
    if ([input.stage !== undefined, input.board !== undefined, place].filter(Boolean).length !== 1)
      throw new ApiError(422, "validation", "Give either `stage`, `board`, or a place: one of `before`, `after` and `position`.");
    return input.stage !== undefined ? moveRecordStageOp : input.board !== undefined ? moveRecordBoardOp : placeRecordOp;
  },
});
