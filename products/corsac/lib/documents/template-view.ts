import { formatDate } from "@codefox/shared/format";
import { FIELD_TYPES, type FieldType } from "./field-types";
import { canOwnFields, isParticipantRole } from "./roles";

/** The page's client parts import this, so keep it free of server imports. */

interface TemplateRoleInput {
  id: string;
  name: string;
  roleName: string | null;
  role: string;
}

interface TemplateFieldInput {
  recipientId: string;
  type: string;
  required: boolean;
  readOnly: boolean;
}

export interface RoleSummary {
  id: string;
  /** The binding key a draft fills; the placeholder's name on an old row without one. */
  roleName: string;
  role: string;
  duty: string;
  fields: { type: FieldType; count: number }[];
  /** A signer with no field they must fill: the draft would be refused at send. */
  missingFields: boolean;
}

const VERB: Record<string, string> = { signer: "Signs", approver: "Approves", viewer: "Reviews" };

function ordinal(n: number): string {
  const tens = n % 100;
  const suffix = tens >= 11 && tens <= 13 ? "th" : ({ 1: "st", 2: "nd", 3: "rd" } as Record<number, string>)[n % 10] ?? "th";
  return `${n}${suffix}`;
}

/**
 * A place is the position among the participants, not the raw orderIndex, which need not start at 1 or be
 * contiguous.
 */
export function roleSummaries(
  roles: readonly TemplateRoleInput[],
  fields: readonly TemplateFieldInput[],
  ordering: string,
): RoleSummary[] {
  let place = 0;
  return roles.map((r) => {
    const counts = new Map<string, number>();
    let mustFill = false;
    for (const f of fields) {
      if (f.recipientId !== r.id) continue;
      counts.set(f.type, (counts.get(f.type) ?? 0) + 1);
      if (f.required && !f.readOnly) mustFill = true;
    }
    const participant = isParticipantRole(r.role);
    if (participant) place++;
    const verb = VERB[r.role];
    return {
      id: r.id,
      roleName: r.roleName ?? r.name,
      role: r.role,
      duty: !participant || !verb ? "Receives a copy" : ordering === "sequential" ? `${verb} ${ordinal(place)}` : verb,
      fields: FIELD_TYPES.filter((t) => counts.has(t)).map((type) => ({ type, count: counts.get(type)! })),
      missingFields: canOwnFields(r.role) && !mustFill,
    };
  });
}

export interface TemplateUsage {
  drawn: number;
  lastAt: Date | null;
  /** An agent never signs in, so each came through an integration's API key. */
  byAgent: number;
  byAgentLastAt: Date | null;
}

export interface InUseWords {
  deleting: string;
  /**
   * Null: Archive asks nothing. Only an integration is told about, because archiving does not take a template
   * out of an API key's reach.
   */
  archiving: string | null;
}

const day = (d: Date | null) => formatDate(d, { timeZone: "UTC" });
const documentsCount = (n: number) => `${n} ${n === 1 ? "document" : "documents"}`;

/** Null when nothing was drawn from it. */
export function inUseWords(usage: TemplateUsage | undefined): InUseWords | null {
  if (!usage || usage.drawn === 0) return null;
  if (usage.byAgent === 0) {
    const one = usage.drawn === 1;
    return {
      deleting: `${documentsCount(usage.drawn)} ${one ? "was" : "were"} drawn from it, the last on ${day(usage.lastAt)}. ${one ? "It is" : "They are"} not affected.`,
      archiving: null,
    };
  }
  const people = usage.drawn - usage.byAgent;
  const drew = `An integration drew ${documentsCount(usage.byAgent)} from it through an API key, the last on ${day(usage.byAgentLastAt)}${people ? `, and people drew ${people} more` : ""}.`;
  return {
    deleting: `${drew} That integration will fail until it is pointed at another template.`,
    archiving: `${drew} It can still draw from it while it is archived; deleting the template is what would stop it.`,
  };
}
