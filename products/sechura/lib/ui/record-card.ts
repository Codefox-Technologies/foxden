import type { Actor } from "@/lib/access/actor";
import { readPreferences } from "@/lib/core/preferences/store";
import { prefKey } from "@/lib/core/preferences/keys";
import { mayShareWithClient, visibleDefs } from "@/lib/access/decision";
import { clientAccountKeys, mayListClientAccounts } from "@/lib/clients/accounts";
import { clientSees } from "@/lib/core/approvals/portal-gate";
import { capabilitiesOf } from "@/lib/access/capabilities";
import { grantOn, loadAccessScope } from "@/lib/access/boards";
import { loadTypeDefs } from "@/lib/core/defs";
import { isDomainError } from "@/lib/core/errors";
import { getRecord, type LinkRef, type RecordView } from "@/lib/core/records/read";
import type { BoardRow, ObjectTypeDef, RecordRow } from "@/lib/core/types";
import { one, type Tx } from "@/lib/db/tx";
import { sql } from "drizzle-orm";
import { redactLayout, type CardLayout } from "@/lib/core/card/layout";
import { inPlaceAuthority } from "./configure";
import { peopleDirectory, teamDirectory, type Person, type TeamRef } from "./directory";
import { aiValueDetails, type AiValueDetails } from "@/lib/ai/columns/read";

/**
 * Read through `getRecord`: a record the actor can't read is `not_found` (never `forbidden`), and linked
 * records and sub-records they can't read are simply absent.
 */
export interface RecordCardData {
  record: RecordRow;
  board: BoardRow;
  defs: ObjectTypeDef;
  links: RecordView["links"];
  children: LinkRef[];
  parent: LinkRef | null;
  people: Person[];
  teams: TeamRef[];
  canEdit: boolean;
  /** Even when the record is archived. */
  canArchive: boolean;
  /**
   * Whether the portal would let the client open it once it isn't hidden, and whether this person decides
   * that. Null when there is none, or for a reader who may not list client accounts.
   */
  client: { name: string; open: boolean; may: boolean } | null;
  /** Their type allows this one as a parent, and it isn't too deep. */
  subBoards: Array<{ key: string; name: string; typeName: string }>;
  /** Only for the values the reader may see. */
  ai?: AiValueDetails[];
  /** Without the fields a rule hides from the reader; null, the default card. */
  layout?: CardLayout | null;
  /**
   * `instant`: applies at once rather than going for approval. Only labels the card: the change-set path
   * decides.
   */
  customise?: { instant: boolean } | null;
  /** Absent: never set. */
  folds?: string[];
}

/** Must match lib/core/records/commands.ts MAX_DEPTH. */
const MAX_DEPTH = 3;

export async function loadRecordCard(tx: Tx, actor: Actor, recordId: string): Promise<RecordCardData> {
  const scope = await loadAccessScope(tx, actor);
  const view = await getRecord(tx, actor, recordId, scope);
  const defs = await loadTypeDefs(tx, view.record.objectTypeId);
  let parent: LinkRef | null = null;
  if (view.record.parentId) {
    try {
      const p = await getRecord(tx, actor, view.record.parentId, scope);
      parent = { id: p.record.id, displayId: p.record.displayId, title: p.record.title };
    } catch (e) {
      if (!isDomainError(e) || e.code !== "not_found") throw e; // An unreadable parent is simply not shown
    }
  }
  const preset = grantOn(scope, view.board.id).preset;
  const shown = visibleDefs(scope, defs);
  const stored = (await one<{ card: CardLayout | null }>(tx, sql`SELECT card FROM board WHERE id = ${view.board.id}`))?.card ?? null;
  const { clientAccountId, clientHidden } = view.record;
  const client = clientAccountId && (view.board.clientAccountId || clientHidden) && mayListClientAccounts(actor) ? {
    name: (await clientAccountKeys(tx, [clientAccountId])).get(clientAccountId)!.name,
    open: await clientSees(tx, defs, { ...view.record, clientHidden: false }),
    may: mayShareWithClient(scope, view.board.id) && !view.record.archivedAt,
  } : null;
  const canCustomise = actor.channel === "ui" && actor.principal.kind === "member" && capabilitiesOf(actor).has("config.propose");
  const subBoards: RecordCardData["subBoards"] = [];
  if (view.record.depth < MAX_DEPTH && !view.record.archivedAt) {
    const typeCache = new Map<string, ObjectTypeDef>();
    for (const b of scope.boards.values()) {
      const p = scope.grants.get(b.id)?.preset;
      if (b.archivedAt || (p !== "edit_all" && p !== "edit_content")) continue;
      const t = typeCache.get(b.objectTypeId) ?? await loadTypeDefs(tx, b.objectTypeId);
      typeCache.set(b.objectTypeId, t);
      if (t.allowedParentTypeIds.includes(defs.id)) subBoards.push({ key: b.key, name: b.name, typeName: t.name });
    }
    // Its own board first: the one a new sub-item goes to unless another is picked.
    subBoards.sort((a, b) => Number(b.key === view.board.key) - Number(a.key === view.board.key) || a.name.localeCompare(b.name, "en-GB"));
  }
  return {
    record: view.record, board: view.board, defs: shown, links: view.links, children: view.children, parent,
    people: await peopleDirectory(tx, actor), teams: await teamDirectory(tx, actor),
    canEdit: preset !== null && preset !== "view_comment" && !view.record.archivedAt,
    // A role bundle may withhold it.
    canArchive: preset !== null && preset !== "view_comment" && capabilitiesOf(actor).has("records.archive"),
    client, subBoards,
    ai: defs.fields.some((f) => f.type === "ai" && !f.archivedAt) ? await aiValueDetails(tx, actor, recordId) : [],
    layout: redactLayout(stored, new Set(shown.fields.map((f) => f.key))),
    customise: canCustomise ? { instant: (await inPlaceAuthority(tx, actor, view.board)).board } : null,
    folds: (await readPreferences(tx, actor, [prefKey("card_folds", view.board.key)]))[prefKey("card_folds", view.board.key)] as string[] | undefined,
  };
}
