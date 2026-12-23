import { createQueryEngine } from "@codefox/shared/query/engine.ts";
import { businessTimeZone } from "@/config/env";
import { weekStartDay } from "@/common/week-start";
import { queriesDb } from "@/db/client";
import { RECORD_TYPES, type QueryCaller } from "./record-types";

export const recordQueries = createQueryEngine<QueryCaller>({
  types: RECORD_TYPES,
  clock: (caller) => ({ zone: businessTimeZone(), weekStart: weekStartDay(), now: new Date(), me: caller.userId }),
  execute: async (statement) => (await queriesDb().execute(statement)) as unknown as Array<Record<string, unknown>>,
});
