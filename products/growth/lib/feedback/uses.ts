import { sql, type SQL } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import type { CampaignState } from "@/lib/db/schema";

/**
 * Nothing is stored about it: a campaign carries an ask when its email (as it went, once frozen, else as it stands)
 * has that block. Ask blocks sit at the top level only. Journeys' carriers are campaigns too and are counted on
 * purpose.
 */

export type AskRef = { survey: string } | { site: string } | { program: string };

function filterOf(ref: AskRef): { filter: string; id: string } {
  if ("survey" in ref) return { filter: '@.type == "survey" && @.surveyId == $id', id: ref.survey };
  if ("site" in ref) return { filter: '@.type == "review" && @.siteIds[*] == $id', id: ref.site };
  return { filter: '@.type == "referral" && @.programId == $id', id: ref.program };
}

function pathOf(ref: AskRef): { path: string; id: string } {
  const { filter, id } = filterOf(ref);
  return { path: `$.blocks[*] ? (${filter})`, id };
}

/** `frozen`: the email as it went. */
export function carries(ref: AskRef, opts: { frozen?: boolean; alias?: string } = {}): SQL {
  const { path, id } = pathOf(ref);
  const a = sql.raw(opts.alias ?? "cmp");
  const doc = opts.frozen ? sql`${a}.frozen -> 'document'` : sql`coalesce(${a}.frozen -> 'document', ${a}.document)`;
  return sql`jsonb_path_exists(${doc}, ${path}::jsonpath, jsonb_build_object('id', ${id}::text))`;
}

/** The most recently changed campaign in one of `states` that carries the ask, or null. */
export async function campaignAsking(dbx: DbOrTx, ref: AskRef, states: readonly CampaignState[]): Promise<{ id: string; name: string; state: CampaignState } | null> {
  if (states.length === 0) return null;
  const rows = (await dbx.execute(sql`
    SELECT cmp.id, cmp.name, cmp.state FROM campaigns cmp
    WHERE cmp.state IN ${[...states]} AND ${carries(ref)}
    ORDER BY cmp.updated_at DESC, cmp.id DESC LIMIT 1`)) as unknown as Array<{ id: string; name: string; state: CampaignState }>;
  return rows[0] ?? null;
}

/**
 * A journey's email is frozen only when its first person reaches it, so what a person released holds the ask as it
 * stands until then. A retired version people are still on counts too.
 */
export async function journeyAsking(dbx: DbOrTx, ref: AskRef): Promise<{ id: string; name: string } | null> {
  const { filter, id } = filterOf(ref);
  const path = `$.**.document.blocks[*] ? (${filter})`;
  const rows = (await dbx.execute(sql`
    SELECT j.id, j.name FROM journeys j
    WHERE j.state <> 'archived' AND EXISTS (
      SELECT 1 FROM journey_versions v WHERE v.journey_id = j.id
        AND (v.state IN ('live', 'waiting')
          OR (v.state = 'retired' AND EXISTS (SELECT 1 FROM journey_enrolments e WHERE e.version_id = v.id AND e.ended_at IS NULL)))
        AND jsonb_path_exists(v.definition, ${path}::jsonpath, jsonb_build_object('id', ${id}::text)))
    ORDER BY j.updated_at DESC, j.id DESC LIMIT 1`)) as unknown as Array<{ id: string; name: string }>;
  return rows[0] ?? null;
}
