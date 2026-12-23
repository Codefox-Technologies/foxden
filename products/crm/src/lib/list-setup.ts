import { cookies } from "next/headers";
import { enumParam, textParam } from "@codefox/shared/list/params.ts";
import type { DbOrTx } from "@/db/client";
import { boardFields, boardSetup } from "@/modules/boards/service";
import { BOARD_TOTAL_PARAM } from "@/modules/boards/card-fields";
import { CALENDAR_PARAMS } from "@/modules/calendar/days";
import { CALENDAR_CAP, calendarSetup } from "@/modules/calendar/service";
import { columnsCookie } from "@/modules/settings/column-choice";
import type { ListName } from "@/modules/settings/columns";
import { savedColumnChoice } from "@/modules/settings/list-columns";
import { boardTotalsSetup, columnTotals } from "@/modules/totals/service";
import { CALC_PARAM, parseCalcParam } from "@/modules/totals/calc";

type SearchParams = Record<string, string | string[] | undefined>;

export const RECORD_VIEWS = ["table", "cards", "board", "calendar"] as const;

type Board = Awaited<ReturnType<typeof boardSetup>>;
type Calendar = Awaited<ReturnType<typeof calendarSetup>>;

/** With the board or calendar it needs already set up. */
export async function listView<V extends string = (typeof RECORD_VIEWS)[number]>(
  db: DbOrTx,
  list: "leads" | "contacts" | "companies",
  params: SearchParams,
  views: readonly V[] = RECORD_VIEWS as unknown as readonly V[],
) {
  const view = enumParam(params.view, views, "table" as V);
  const board: Board | null = view === "board" ? await boardSetup(db, list, textParam(params.group), textParam(params.cards)) : null;
  const calendar: Calendar | null = view === "calendar" ? await calendarSetup(db, list, params) : null;
  return { view, board, calendar };
}

export function listWindow(
  scope: { board: Board | null; calendar: Calendar | null },
  page: number,
  pageSize: number,
) {
  return scope.board
    ? { group: { key: scope.board.key, cap: scope.board.cap }, limit: 5000 }
    : scope.calendar
      ? { within: scope.calendar.within, limit: CALENDAR_CAP }
      : { limit: pageSize, offset: (page - 1) * pageSize };
}

export function listGroupFields(db: DbOrTx, list: "leads" | "contacts" | "companies", board: Board | null) {
  return board ? board.fields : boardFields(db, list);
}

/** Their own columns, else the cookie older builds kept them in. */
export function columnChoice(db: DbOrTx, userId: string, list: ListName) {
  return savedColumnChoice(db, userId, list).then(async (own) => own ?? (await cookies()).get(columnsCookie(list))?.value);
}

type ListTotals = Parameters<typeof boardTotalsSetup>[1];

export function tableTotals(db: DbOrTx, input: ListTotals, params: SearchParams, wanted: boolean) {
  return wanted ? columnTotals(db, input, parseCalcParam(params[CALC_PARAM])) : [];
}

export function boardTotal(
  db: DbOrTx,
  input: ListTotals,
  board: Board | null,
  params: SearchParams,
  columns: readonly { key: string; label: string }[],
) {
  return board
    ? boardTotalsSetup(db, input, board.key, textParam(params[BOARD_TOTAL_PARAM]), (key) => columns.find((c) => c.key === key)?.label ?? key)
    : undefined;
}

export function viewParams(view: string, params: SearchParams, calendar: Calendar | null) {
  return {
    view: view !== "table" && view,
    group: view === "board" && textParam(params.group),
    ...(calendar ? Object.fromEntries(CALENDAR_PARAMS.map((k) => [k, textParam(params[k])])) : {}),
  };
}
