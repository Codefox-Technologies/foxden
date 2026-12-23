import { originFor } from "@codefox/shared/apps/registry.ts";
import { isRecordId, recordPath } from "@codefox/shared/contracts/suite-graph.ts";
import type { SuiteOrigin } from "@/lib/automations/contract";
import { SUITE_MOMENTS, type SuiteMoment } from "./moments";

/**
 * The suite graph's address on the app's origin as this server knows it. Null whenever either is unknown,
 * or the id is not that record's shape: a link is drawn only when it leads somewhere.
 */
type Env = Record<string, string | undefined>;

/** Undefined for a moment the graph has no page for. */
export function originOf(moment: SuiteMoment, id: string | undefined): SuiteOrigin | undefined {
  const r = moment.record;
  return r && id && isRecordId(r.app, r.type, id) ? { app: r.app, type: r.type, id } : undefined;
}

/** "a deal in Customers" and its address, or null. */
export function sourceLink(origin: SuiteOrigin, env: Env = process.env): { app: string; what: string; href: string } | null {
  const r = SUITE_MOMENTS.find((m) => m.record?.app === origin.app && m.record.type === origin.type)?.record;
  if (!r || !isRecordId(r.app, r.type, origin.id)) return null;
  const base = originFor(r.app, env);
  const path = recordPath({ app: r.app, type: r.type, id: origin.id });
  return base && path ? { app: r.app, what: r.what, href: `${base}${path}` } : null;
}
