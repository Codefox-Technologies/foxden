import { formatDate } from "@codefox/shared/format";
import { FIELD_TYPES, type FieldType } from "./field-types";
import { canOwnFields, isParticipantRole } from "./roles";

/**
 * What a template's page says about its roles, derived once from its
 * placeholder rows and its fields, and what deleting or archiving it says
 * about its use. Dependency-free (the page's client parts import it): only the
 * role and field-type vocabularies and the shared date format.
 */

export interface TemplateRoleInput {
  id: string;
  name: string;
  roleName: string | null;
  role: string;
}

export interface TemplateFieldInput {
  recipientId: string;
  type: string;
  required: boolean;
  readOnly: boolean;
}

export interface RoleSummary {
  id: string;
  /** The binding key a draft fills ("Client"); the placeholder's name on a legacy row without one. */
  roleName: string;
  role: string;
  /** "Signs 1st", "Approves", "Receives a copy": what this role does, and when. */
  duty: string;
  /** This role's fields, one entry per type in the palette's order, counted. */
  fields: { type: FieldType; count: number }[];
  /** A signer with no field they must fill: the draft would be refused at send. */
  missingFields: boolean;
}

const VERB: Record<string, string> = { signer: "Signs", approver: "Approves", viewer: "Reviews" };

/** 1st, 2nd, 3rd, 4th … 11th, 12th, 13th, 21st. */
export function ordinal(n: number): string {
  const tens = n % 100;
  const suffix = tens >= 11 && tens <= 13 ? "th" : ({ 1: "st", 2: "nd", 3: "rd" } as Record<number, string>)[n % 10] ?? "th";
  return `${n}${suffix}`;
}

/**
 * The roles in the template's order (rows arrive ordered by orderIndex), each
 * with its duty and its fields counted by type. In sequential signing a
 * participant's place is its position among the participants, not its raw
 * orderIndex, which need not start at 1 or be contiguous.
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

/** Documents drawn from a template and not deleted (`templateUsage`, in ./templates). */
export interface TemplateUsage {
  drawn: number;
  lastAt: Date | null;
  /** Those an agent owns. An agent never signs in (0033), so each came through an integration's API key. */
  byAgent: number;
  byAgentLastAt: Date | null;
}

/** What deleting or archiving a template says first about its use. */
export interface InUseWords {
  /** Added to Delete's confirm. */
  deleting: string;
  /**
   * Archive's confirm, or null for Archive to ask nothing as before. Only an
   * integration is told about: archiving takes a template out of the lists but
   * not out of an API key's reach, and a person can restore it.
   */
  archiving: string | null;
}

const day = (d: Date | null) => formatDate(d, { timeZone: "UTC" });
const documentsCount = (n: number) => `${n} ${n === 1 ? "document" : "documents"}`;

/** Null when nothing was drawn from it: its Delete and Archive say what they always said. */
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
