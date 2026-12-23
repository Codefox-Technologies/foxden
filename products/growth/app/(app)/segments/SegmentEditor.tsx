import { Alert, ReadOnlyNote } from "@/packages/brand/react/Notice";
import { PageHead } from "@/components/shell/PageHead";
import { filterFromParams, paramsOfFilter } from "@/lib/audience/contacts";
import { rulesFromFilter } from "@/lib/audience/rules/from-filter";
import { EMPTY_RULES, fieldCatalogue } from "@/lib/audience/rules/tree";
import { KIND_WORDS } from "@/lib/audience/rules/words";
import { builderChoices, rulesKeptFor, type getSegment } from "@/lib/audience/segments";
import type { User } from "@/lib/auth/session";
import { fennecPeer } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { mayReadRevenue } from "@/lib/revenue/revenue";
import { scoringChoices } from "@/lib/scoring/lists";
import { createSegmentAction, previewSegmentAction, previewSegmentEditAction, updateSegmentAction } from "./actions";
import { SegmentBuilder } from "./SegmentBuilder";

async function choicesFor(user: User) {
  const db = getDb();
  const [choices, scoring, deals] = await Promise.all([builderChoices(db, user), scoringChoices(db), mayReadRevenue(db, user)]);
  return { ...choices, scoring, fields: fieldCatalogue({ fennec: fennecPeer() !== null, deals }) };
}

/** The Contacts list's filters as rules hold exactly the contacts the list showed. */
export async function NewSegment({ user, query }: { user: User; query: Record<string, string | string[] | undefined> }) {
  const { filter } = filterFromParams(query);
  const fromList = Object.values(paramsOfFilter(filter, "newest")).some(Boolean);
  const converted = fromList ? rulesFromFilter(filter) : { rules: EMPTY_RULES };
  const back = fromList ? { href: "/contacts", label: "Contacts" } : { href: "/segments", label: "Segments" };
  return (
    <>
      <PageHead composition="record" back={back} title="New segment" />
      <div className="growth-body">
        {"error" in converted ? (
          <Alert tone="warning" title="The list's filters could not be kept">
            {converted.error}
          </Alert>
        ) : null}
        <SegmentBuilder
          {...(await choicesFor(user))}
          initial={{ name: "", description: "", rules: "error" in converted ? EMPTY_RULES : converted.rules }}
          save={createSegmentAction}
          preview={previewSegmentAction}
          cancelHref={back.href}
          saveLabel="Save the segment"
          note={fromList && !("error" in converted) ? "From the Contacts list's filters: the same contacts the list showed. Change anything before you save." : undefined}
        />
      </div>
    </>
  );
}

export async function EditSegment({ user, segment }: { user: User; segment: NonNullable<Awaited<ReturnType<typeof getSegment>>> }) {
  const frozen = segment.kind === "frozen";
  const href = `/segments/${segment.id}`;
  // Rules holding a condition on Fennec's deals stay exactly as they were for a person who may not see revenue.
  const [choices, kept] = await Promise.all([choicesFor(user), rulesKeptFor(getDb(), { kind: segment.kind, rules: segment.rules }, user)]);
  return (
    <>
      <PageHead composition="record" back={{ href, label: segment.name }} title={`Edit ${segment.name}`} description={segment.sentence} />
      <div className="growth-body">
        {frozen ? <ReadOnlyNote title="Its contacts are fixed">{`${KIND_WORDS.frozen.sentence} Only its name and description change here.`}</ReadOnlyNote> : null}
        <SegmentBuilder
          {...choices}
          initial={{ name: segment.name, description: segment.description ?? "", rules: segment.rules ?? EMPTY_RULES }}
          rulesLocked={frozen}
          rulesKept={kept}
          save={updateSegmentAction.bind(null, segment.id)}
          preview={previewSegmentEditAction.bind(null, segment.id)}
          cancelHref={href}
          saveLabel="Save changes"
        />
      </div>
    </>
  );
}
