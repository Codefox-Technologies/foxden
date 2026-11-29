import { sql, type SQL } from "drizzle-orm";
import { LEGACY_DISCOVERY_KEY, STAGE_KEY, type LeadStageRole } from "./stage-roles";

/**
 * A role's stage key as an SQL literal, for the queries that read a lead's
 * status or the audit JSON's `status`. Inlined rather than bound: the
 * key is a constant of the code, never input, and the query text stays exactly
 * what it was, so its plan does too.
 */
export const stageSql = (role: LeadStageRole): SQL => sql.raw(`'${STAGE_KEY[role]}'`);

/** The legacy `discovery` key, as an SQL literal, for the history readers that still meet it. */
export const legacyDiscoverySql: SQL = sql.raw(`'${LEGACY_DISCOVERY_KEY}'`);
