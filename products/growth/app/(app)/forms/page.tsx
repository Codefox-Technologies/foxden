import type { Metadata } from "next";
import NextLink from "next/link";
import { textParam } from "@codefox/shared/list/params.ts";
import { Chip } from "@/packages/brand/react/controls";
import { FromApp } from "@/packages/brand/react/OtherApp";
import { Meter } from "@/packages/brand/react/Notice";
import { EmptyState } from "@/packages/brand/react/feedback";
import { Link } from "@/packages/brand/react/Link";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { SegmentedLinks } from "@/packages/brand/react/SegmentedLinks";
import { IdentCell, Table, TableEmpty, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";
import { Count, ToolbarBand } from "@/packages/brand/react/ToolbarBand";
import { NewFormButton } from "@/components/forms/NewFormButton";
import { PampasStandingAlert } from "@/components/forms/FormRecord";
import { notConnected } from "@/lib/forms/places";
import { count, figure } from "@/lib/audience/words";
import { requirePageUser } from "@/lib/auth/require";
import { confirmationCanGo } from "@/lib/forms/signup";
import { getDb } from "@/lib/db/client";
import { listForms } from "@/lib/forms/forms";
import { createFormAction } from "./actions";
import { createFormInPlanAction } from "@/app/(app)/plans/in-plan-actions";
import { connectPampasFormAction } from "./pampas-actions";
import { ConnectPampasForm } from "@/components/forms/ConnectPampasForm";
import { pampasLinked } from "@/lib/forms/pampas";
import { PageHead } from "@/components/shell/PageHead";
import { StateMark } from "@/components/moments/StateMark";
import { formStateMark } from "@/components/pages/states";
import { WaitingForYou } from "@/components/outward/WaitingForYou";
import { waitingLooks } from "@/lib/home/brief";
import { waitingForPeople } from "@/lib/outward/registry";
import "@/components/forms/forms.css";

export const metadata: Metadata = { title: "Forms" };
export const dynamic = "force-dynamic";


/**
 * Forms: the sign-ups a company puts on its website or shares as a link. Each row says how many signed up, how many of
 * them confirmed their address, the share that did, and when the last came in. New form makes one and opens it. A form
 * a tool asked to switch on waits at the top, as a page or a short link does on its list.
 */
export default async function FormsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requirePageUser();
  const query = await searchParams;
  const archived = textParam(query.show) === "archived";
  // Opened from a plan (`?plan=`): the form it makes is added to that plan.
  const plan = textParam(query.plan);
  const create = plan ? createFormInPlanAction.bind(null, plan) : createFormAction;
  const db = getDb();
  const [forms, waiting, mailReady] = await Promise.all([listForms(db, { archived }), waitingForPeople(db, user, "form"), confirmationCanGo(db)]);
  // Each row as Home draws it: the thing's picture, its words, its networks.
  const looks = await waitingLooks(db, waiting);
  // A Pampas form joins its responses to Growth's sign-ups (lib/forms/pampas.ts): offered only while Pampas is linked.
  // Pampas makes and shows every sign-up form: with none connected the page says there are none, and how to connect.
  const off = archived ? null : notConnected();
  const connect = pampasLinked() ? <ConnectPampasForm action={connectPampasFormAction} /> : null;
  // What the forms have brought in, said once in the head: the people who signed up, and how many proved their address.
  const totals = forms.reduce((t, f) => ({ signups: t.signups + f.stats.signups, confirmed: t.confirmed + f.stats.confirmed }), { signups: 0, confirmed: 0 });
  const sentence = archived
    ? "Forms you archived, kept with their sign-ups. Their pages say the sign-up has closed."
    : totals.signups
      ? `${count(forms.length, "form has", "forms have")} taken ${count(totals.signups, "sign-up", "sign-ups")}, ${figure(totals.confirmed)} of them confirmed by email.`
      : "Sign-ups for your newsletter and events, on your website or as a link.";
  const newForm = (
    <>
      {connect}
      {/* One primary action in the first screen: deciding a form that waits for this person leads. */}
      <NewFormButton action={create} openNow={Boolean(plan)} variant="primary" />
    </>
  );

  return (
    <>
      <PageHead
        title="Forms"
        description={sentence}
        // On an empty page the empty state offers New form: one primary action, not two.
        actions={forms.length === 0 && !archived ? undefined : newForm}
      />
      <div className="growth-body">
        {off ? <PampasStandingAlert standing={off} /> : null}
        <WaitingForYou items={waiting} looks={looks} />
        {forms.length === 0 && !archived ? (
          <EmptyState
            headingLevel={2}
            title="No forms yet"
            hint="Put a sign-up on your website or share its link."
            action={<NewFormButton action={create} openNow={Boolean(plan)} />}
          />
        ) : (
          <Table
            caption="Forms"
            stack="line" className="growth-lined"
            layout="fixed"
            toolbar={
              <ToolbarBand label="Which forms">
                <SegmentedLinks
                  label="Show"
                  className="growth-list-filter"
                  size="sm"
                  value={archived ? "archived" : "live"}
                  href={(v) => (v === "archived" ? "/forms?show=archived" : "/forms")}
                  options={[
                    { value: "live", label: "Taking sign-ups" },
                    { value: "archived", label: "Archived" },
                  ]}
                />
                {/* The head counts the forms once they have sign-ups; otherwise the count stands here. */}
                {archived || !totals.signups ? (
                  <>
                    <span className="fx-toolbar-grow" />
                    <Count>{count(forms.length, "form", "forms")}</Count>
                  </>
                ) : null}
              </ToolbarBand>
            }
          >
            <THead>
              <Tr>
                <Th>Form</Th>
                <Th width={110} align="end">
                  Sign-ups
                </Th>
                <Th width={170} align="end">
                  Confirmed
                </Th>
                <Th width={150} align="end">Last sign-up</Th>
              </Tr>
            </THead>
            <TBody>
              {forms.length === 0 ? (
                <TableEmpty columns={4} title="No archived forms" hint="Archived forms are kept here." />
              ) : (
                forms.map((f) => (
                  <Tr key={f.id} href={`/forms/${f.id}`}>
                    <Td>
                      <IdentCell
                        title={
                          <Link asChild>
                            <NextLink href={`/forms/${f.id}`}>{f.name}</NextLink>
                          </Link>
                        }
                        titleText={f.name}
                        sub={
                          <span className="growth-chips">
                            <span>{f.topicNames.join(", ")}</span>
                            {f.kind === "pampas" ? (
                              <FromApp app="pampas" />
                            ) : null}
                            {f.switchedOffAt ? <StateMark {...formStateMark(f, user.kind !== "agent")} /> : null}
                            {/* Every form confirms by email now, so only the trouble is said: no mail, no sign-ups. */}
                            {mailReady || archived ? null : (
                              <Chip size="sm" tone="warning">
                                Sign-ups closed. Check email and sender in Settings.
                              </Chip>
                            )}
                          </span>
                        }
                      />
                    </Td>
                    <Td label="Sign-ups" align="end" numeric>
                      {figure(f.stats.signups)}
                    </Td>
                    <Td label="Confirmed" align="end" numeric>
                      {/* The figure with its share of the sign-ups as a bar beside it; with no sign-up yet there is no share to draw. */}
                      <span className="growth-form-confirmed">
                        {f.stats.confirmedShare === null ? null : <Meter inline tone="accent" value={Math.round(f.stats.confirmedShare * 100)} label={`${Math.round(f.stats.confirmedShare * 100)}% of the sign-ups confirmed`} />}
                        <span>{figure(f.stats.confirmed)}</span>
                      </span>
                    </Td>
                    <Td label="Last sign-up" end align="end">{f.stats.lastSignupAt ? <LocalTime at={f.stats.lastSignupAt} format="relative" /> : <span className="growth-muted">None yet</span>}</Td>
                  </Tr>
                ))
              )}
            </TBody>
          </Table>
        )}
      </div>
    </>
  );
}
