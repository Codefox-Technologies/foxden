import { sql, type SQL } from "drizzle-orm";
import { LEGACY_DISCOVERY_KEY, STAGE_KEY, type LeadStageRole } from "./stage-roles";

/**
 * A role's stage key as an SQL literal. Inlined rather than bound: the key is a constant of the code,
 * never input.
 */
export const stageSql = (role: LeadStageRole): SQL => sql.raw(`'${STAGE_KEY[role]}'`);

/** As an SQL literal, for the history readers that still meet it. */
export const legacyDiscoverySql: SQL = sql.raw(`'${LEGACY_DISCOVERY_KEY}'`);
