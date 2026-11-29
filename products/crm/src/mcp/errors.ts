import { ZodError } from "zod/v3";
import { BoardError } from "@/modules/boards/service";
import { CalendarError } from "@/modules/calendar/service";
import { CsvImportError } from "@/modules/capture/csv";
import { CompanyError } from "@/modules/companies/service";
import { SiteError } from "@/modules/companies/sites";
import { DuplicateContactError } from "@/modules/contacts/dedup";
import { ContactError } from "@/modules/contacts/service";
import { CustomFieldError } from "@/modules/custom-fields/values";
import { DashboardError } from "@/modules/dashboards/errors";
import { RequiredFieldsError } from "@/modules/data-model/required";
import { DealContactError } from "@/modules/deals/contacts";
import { DealError } from "@/modules/deals/service";
import { SlackError } from "@/modules/integrations/slack/client";
import { LeadError } from "@/modules/leads/service";
import { MeetingError } from "@/modules/meetings/service";
import { MilestoneError } from "@/modules/milestones/service";
import { OutboundAgentsError } from "@/modules/outbound-agents/service";
import { PartnerExistsError } from "@/modules/partners/service";
import { StageError } from "@/modules/pipelines/service";
import { ProductError } from "@/modules/products/service";
import { QuoteError } from "@/modules/proposals/quotes";
import { RecordError } from "@/modules/client-record/errors";
import { ReportError } from "@/modules/reporting/errors";
import { SavedViewError } from "@/modules/saved-views/service";
import { FavouriteError } from "@/modules/favourites/service";
import { SettingsError } from "@/modules/settings/registry";
import { TargetError } from "@/modules/targets/service";
import { TestRecordError } from "@/modules/test-records/service";
import { TotalsError } from "@/modules/totals/service";

/**
 * Which thrown errors a model may read, and in what words.
 *
 * The tool wrapper scrubs every thrown error down to "Tool x failed." because a
 * driver error carries SQL, bound parameters and hostnames. That was right for
 * those and wrong for the refusals the services write for a person — "Cape Town
 * is already a site on this company." scrubbed to "Tool create_site failed."
 * leaves an agent nothing to do but retry the same call. So this is an
 * ALLOW-list of classes, never a deny-list of shapes: an error nobody named here
 * stays scrubbed, and a new domain class is opted in by adding it below.
 */

/**
 * A refusal written in the MCP layer or its bindings for the caller to read —
 * a date that does not parse, a note with no subject, a pipeline that does not
 * exist. Thrown instead of a bare `Error` so it reaches the model verbatim.
 */
export class ToolInputError extends Error {}

/** Domain classes whose messages are sentences for a person (see each `throw`). */
const PUBLIC_ERROR_CLASSES: ReadonlyArray<abstract new (...args: never[]) => Error> = [
  ToolInputError,
  BoardError,
  CalendarError,
  TotalsError,
  CompanyError,
  ContactError,
  CsvImportError,
  CustomFieldError,
  DashboardError,
  DealContactError,
  DealError,
  FavouriteError,
  LeadError,
  MeetingError,
  MilestoneError,
  OutboundAgentsError,
  ProductError,
  QuoteError,
  RecordError,
  ReportError,
  RequiredFieldsError,
  SavedViewError,
  SettingsError,
  SiteError,
  SlackError,
  StageError,
  TargetError,
  TestRecordError,
];

/** How many zod issues to name before saying "and N more". */
const MAX_ISSUES = 5;

/** `field.path: message; …` — what a schema refused, never the raw issue JSON. */
function summariseZod(err: ZodError): string {
  const issues = err.issues.slice(0, MAX_ISSUES).map((i) => {
    const path = i.path.join(".");
    return path ? `${path}: ${i.message}` : i.message;
  });
  const more = err.issues.length - MAX_ISSUES;
  return `Invalid input: ${issues.join("; ")}${more > 0 ? `; and ${more} more` : ""}.`;
}

/**
 * The text a model should read for `err` thrown by `tool`, or undefined when
 * the error is not on the allow-list (the caller then scrubs it). `allowDuplicate`
 * says whether the tool takes that override, so the duplicate answer only
 * offers a way forward the tool actually has.
 */
export function publicErrorText(
  tool: string,
  err: unknown,
  opts: { allowDuplicate: boolean },
): string | undefined {
  if (err instanceof DuplicateContactError) {
    // A result rather than a sentence: the existing id is what the caller needs.
    return JSON.stringify({
      error: "duplicate_contact",
      existingContactId: err.match.contactId,
      existingName: err.match.name,
      matchedOn: err.match.reason,
      next: opts.allowDuplicate
        ? `This person is already in the CRM: use ${err.match.contactId} (get_contact), or call ${tool} again with allowDuplicate: true if they are genuinely a different person.`
        : `This person is already in the CRM: use ${err.match.contactId} (get_contact).`,
    });
  }
  if (err instanceof PartnerExistsError) {
    return JSON.stringify({
      error: "partner_exists",
      existingPartnerId: err.existingPartnerId,
      next: `This contact already has a Partner record: use ${err.existingPartnerId} (get_partner, update_partner).`,
    });
  }
  if (err instanceof ZodError) return summariseZod(err);
  if (PUBLIC_ERROR_CLASSES.some((cls) => err instanceof cls)) {
    const message = (err as Error).message.trim();
    return message ? `${tool} refused: ${message}` : undefined;
  }
  return undefined;
}
