import type { Metadata } from "next";
import NextLink from "next/link";
import { notFound, redirect } from "next/navigation";
import { and, asc, eq, ilike, inArray, isNull, or, sql } from "drizzle-orm";
import { ActionForm } from "@/components/shell/answers";
import { SubmitButton } from "@/packages/brand/react/ActionForm";
import { Avatar } from "@/packages/brand/react/Avatar";
import { Checkbox } from "@/packages/brand/react/Choice";
import { buttonClass } from "@/packages/brand/react/controls";
import { SectionHead } from "@/packages/brand/react/Frame";
import { Icon } from "@/packages/brand/react/icons";
import { SearchInput } from "@/packages/brand/react/inputs";
import { FormActions } from "@/packages/brand/react/FormLayout";
import { Link } from "@/packages/brand/react/Link";
import { Alert } from "@/packages/brand/react/Notice";
import { Steps } from "@/packages/brand/react/Navigation";
import { IdentCell, Table, TableEmpty, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";
import { Textarea } from "@/packages/brand/react/inputs";
import { SEQUENCE_LIMITS } from "@/lib/outbound/definition";
import { previewEnrolment } from "@/lib/outbound/enrol";
import { listProspects } from "@/lib/outbound/prospects";
import { BASIS_WORDS, regionName } from "@/lib/outbound/words";
import { sequenceWithVersions } from "@/lib/outbound/sequences";
import { requirePageUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { contacts } from "@/lib/db/schema";
import { PageHead } from "@/components/shell/PageHead";
import { PersonDrawer } from "../../PersonPanel";
import { DraftLinesButton } from "@/components/outbound/DraftLinesButton";
import { PickCheckButton } from "@/components/outbound/PickCheckButton";
import { aiNotReady } from "@/lib/ai/client";
import { underCap } from "@/lib/studio/caps";
import { addPeopleAction, draftLinesAction } from "../../actions";
import "@/components/outbound/outbound.css";

export const metadata: Metadata = { title: "Add people" };
export const dynamic = "force-dynamic";

/** Add enters them at once against the batch print the stages drew. */
export default async function AddPeoplePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requirePageUser();
  const { id } = await params;
  const query = await searchParams;
  const db = getDb();
  const s = await sequenceWithVersions(db, id);
  if (!s) notFound();
  if (!s.live) redirect(`/outreach/${id}`);
  // Adding on screen is a member's who can use Growth; a tool asks through add_to_sequence.
  const manage = user.kind !== "agent";
  const picked = (Array.isArray(query.contact_id) ? query.contact_id : query.contact_id ? [query.contact_id] : []).map(String).filter(Boolean);
  const asked = stageOf(query.stage);
  const stage = picked.length ? asked : "pick";
  const q = typeof query.q === "string" ? query.q.trim() : "";

  const carry = (to: "check" | "lines") => {
    const params2 = new URLSearchParams();
    params2.set("stage", to);
    for (const c of picked) params2.append("contact_id", c);
    return `/outreach/${id}/add?${params2.toString()}`;
  };

  const stages = (
    <nav aria-label="Add people">
      <Steps
        items={[
          { label: "Pick", status: stage === "pick" ? "current" : "done", href: `/outreach/${id}/add` },
          { label: "Check", status: stage === "check" ? "current" : stage === "lines" ? "done" : "upcoming", ...(picked.length && stage !== "check" ? { href: carry("check") } : {}) },
          { label: "Lines", status: stage === "lines" ? "current" : "upcoming" },
        ]}
      />
    </nav>
  );

  return (
    <>
      <PageHead composition="record" back={{ href: `/outreach/${id}`, label: s.sequence.name }} title="Add people" description="Pick people, see what the rule allows for each, then add them with a line of your own." />
      <div className="growth-body">
        <div className="growth-stack">
          {stages}
          {stage === "pick" ? <Pick q={q} id={id} picked={picked} nobody={asked !== "pick"} /> : null}
          {stage === "check" || stage === "lines" ? <CheckAndLines id={id} stage={stage} picked={picked} manage={manage} firstStepId={s.live.definition.steps.find((step) => step.kind === "email")?.id ?? ""} /> : null}
        </div>
      </div>
      {typeof query.person === "string" ? <PersonDrawer contactId={query.person} closeHref={carryHref(id, picked, stage)} /> : null}
    </>
  );
}

function stageOf(raw: string | string[] | undefined): "pick" | "check" | "lines" {
  return raw === "check" || raw === "lines" ? raw : "pick";
}

async function Pick({ q, id, picked, nobody }: { q: string; id: string; picked: string[]; nobody: boolean }) {
  const db = getDb();
  const cols = { id: contacts.id, email: contacts.email, firstName: contacts.firstName, lastName: contacts.lastName, company: contacts.company };
  const suggested = q
    ? []
    : (await listProspects(db, {}, { limit: 60 })).rows
        .filter((r) => r.state === "new" || r.state === "ready")
        .sort((a, b) => Number(b.reasons.length > 0) - Number(a.reasons.length > 0))
        .slice(0, 20);
  const found = q
    ? (
        await db
          .select(cols)
          .from(contacts)
          .where(and(isNull(contacts.archivedAt), or(ilike(contacts.email, `%${q}%`), ilike(contacts.firstName, `%${q}%`), ilike(contacts.lastName, `%${q}%`), ilike(contacts.company, `%${q}%`))))
          .orderBy(asc(contacts.email))
          .limit(50)
      ).map((c) => ({ id: c.id, name: `${c.firstName ?? ""} ${c.lastName ?? ""}`.trim() || c.email, email: c.email, company: c.company, why: null as string | null }))
    : suggested.map((r) => ({ id: r.contactId, name: r.name, email: r.email, company: r.company, why: r.reasons[0]?.words ?? null }));
  const shown = new Set(found.map((c) => c.id));
  const chosen = new Set(picked);
  // Picks from an earlier search, by name, so each can be seen and unticked here.
  const earlier = picked.filter((c) => !shown.has(c));
  const kept = earlier.length
    ? (await db.select(cols).from(contacts).where(inArray(contacts.id, earlier))).map((c) => ({ id: c.id, name: `${c.firstName ?? ""} ${c.lastName ?? ""}`.trim() || c.email, email: c.email }))
    : [];
  return (
    // One form, so a pick survives the next search: Search reads the field, Check takes every pick to the next
    // stage.
    <form method="get" className="growth-seq-col">
      <div role="search" className="growth-search-row">
        <SearchInput name="q" defaultValue={q} aria-label="Search your people" placeholder="A name, an address, a company" />
        <button type="submit" name="stage" value="pick" className={buttonClass({ variant: "secondary" })}>
          Search
        </button>
      </div>
      {nobody ? <Alert tone="info">Pick someone first: tick the box beside each person to check.</Alert> : null}
      {kept.length ? (
        <fieldset className="growth-add-kept">
          <legend>{kept.length === 1 ? "Picked in an earlier search" : `${kept.length} picked in earlier searches`}</legend>
          <ul>
            {kept.map((c) => (
              <li key={c.id}>
                <Checkbox name="contact_id" value={c.id} defaultChecked label={<span className="growth-add-kept-who"><Avatar name={c.name} size="xs" />{c.name === c.email ? c.name : `${c.name}, ${c.email}`}</span>} />
              </li>
            ))}
          </ul>
        </fieldset>
      ) : null}
      {found.length === 0 ? (
        <p className="growth-muted">{q ? "Nobody matches. Try another name, address or company." : "No prospects wait to be added. Search for anyone in your people."}</p>
      ) : (
        <Table caption={q ? "People who match" : "Your prospects"} captionVisible={!q} className="growth-add-pick" stack="line" layout="fixed" narrow>
          <THead>
            <Tr>
              <Th>Person</Th>
              <Th width={240}>Company</Th>
            </Tr>
          </THead>
          <TBody>
            {found.map((c) => (
              <Tr key={c.id} picked={chosen.has(c.id)}>
                <Td>
                  <IdentCell
                    pick={
                      <span className="growth-add-pick-lead">
                        <Checkbox name="contact_id" value={c.id} defaultChecked={chosen.has(c.id)} label={<span className="fx-sr-only">{`Pick ${c.name}`}</span>} />
                        <Avatar name={c.name} size="sm" />
                      </span>
                    }
                    title={c.name === c.email ? <Breakable address={c.email} /> : c.name}
                    titleText={c.name}
                    sub={
                      c.name === c.email && !c.why && !c.company ? undefined : (
                        <>
                          {c.name === c.email ? null : <span className="growth-add-address"><Breakable address={c.email} /></span>}
                          {c.company ? <span className="growth-add-company">{c.company}</span> : null}
                          {c.why ? <span className="growth-add-why">{`Why now: ${c.why}`}</span> : null}
                        </>
                      )
                    }
                  />
                </Td>
                <Td label="Company" className="growth-add-company-cell">{c.company}</Td>
              </Tr>
            ))}
          </TBody>
        </Table>
      )}
      <FormActions sticky className="growth-add-go">
        <PickCheckButton initial={picked.length} />
      </FormActions>
    </form>
  );
}

async function CheckAndLines({ id, stage, picked, manage, firstStepId }: { id: string; stage: "check" | "lines"; picked: string[]; manage: boolean; firstStepId: string }) {
  const db = getDb();
  const answer = await previewEnrolment(db, id, picked);
  if ("error" in answer) return <Alert tone="danger">{answer.error}</Alert>;
  const inn = answer.people.filter((p) => p.in);
  const out = answer.people.filter((p) => !p.in);
  // By full name and address, so two people of one first name can be told apart.
  const named = out.length ? await db.select({ id: contacts.id, email: contacts.email, firstName: contacts.firstName, lastName: contacts.lastName }).from(contacts).where(inArray(contacts.id, out.map((p) => p.contactId))) : [];
  const addresses = new Map(named.map((c) => [c.id, c.email]));
  const fullNames = new Map(named.flatMap((c) => { const n = `${c.firstName ?? ""} ${c.lastName ?? ""}`.trim(); return n ? [[c.id, n] as const] : []; }));
  // Drawn only while the studio would answer this person and they are under its daily cap.
  const viewer = await requirePageUser();
  const drafts = stage === "lines" && inn.length > 0 && (await underCap(db, viewer.id, "outreach_line")) && (await aiNotReady("best")) === null;
  return (
    <div className="growth-stack">
      {out.length ? (
        <section className="growth-seq-col" aria-label="Left out">
          <SectionHead
            title="Left out"
            count={out.length}
            aside={inn.length ? undefined : "Nobody you picked can be reached: each reason is below."}
            actions={
              inn.length ? undefined : (
                <NextLink className={buttonClass({ variant: "primary" })} href={carryHref(id, picked, "pick")}>
                  Back to Pick
                </NextLink>
              )
            }
          />
          <ul className="growth-add-out">
            {out.map((p) => {
              const address = addresses.get(p.contactId);
              const name = fullNames.get(p.contactId) ?? p.name;
              return (
                <li key={p.contactId}>
                  <Avatar name={name} size="sm" />
                  <span className="growth-add-out-words">
                    <span className="growth-add-out-who">
                      <b><NextLink href={`${carryHref(id, picked, stage)}&person=${p.contactId}`} scroll={false}>{name}</NextLink></b>
                      {address && address !== name ? `, ${address}` : null}
                    </span>
                    <span className="growth-muted">{p.words}</span>
                  </span>
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}
      {inn.length ? (
        stage === "check" ? (
          <form method="get" className="growth-stack">
            <input type="hidden" name="stage" value="lines" />
            {picked.map((c) => (
              <input key={c} type="hidden" name="contact_id" value={c} />
            ))}
            <SectionHead title="Can be reached" count={inn.length} />
            <Table caption="Who can be reached" stack="line" layout="fixed">
              <THead>
                <Tr>
                  <Th>Person</Th>
                  <Th width={160}>Written to as</Th>
                  <Th width={420}>Their first message</Th>
                </Tr>
              </THead>
              <TBody>
                {inn.map((p) => (
                  <Tr key={p.contactId}>
                    <Td>
                      <IdentCell lead={<Avatar name={p.name} size="sm" />} title={p.name} />
                    </Td>
                    <Td label="Written to as">{`${(p.basis && BASIS_WORDS[p.basis]) || p.basis}, ${p.region === "*" ? "everywhere" : p.region ? regionName(p.region) : "no region"}`}</Td>
                    <Td label="Their first message">
                      <span className="growth-outreach-small">{p.first ? `${p.first.subject ? `${p.first.subject}: ` : ""}${p.first.text.split("\n\n")[0]}` : "No email step"}</span>
                    </Td>
                  </Tr>
                ))}
              </TBody>
            </Table>
            <FormActions>
              <NextLink className={buttonClass({ variant: "ghost" })} href={carryHref(id, picked, "pick")}>
                Back to Pick
              </NextLink>
              <button type="submit" className={buttonClass({ variant: "primary" })}>
                Write lines
              </button>
            </FormActions>
          </form>
        ) : (
          <ActionForm action={addPeopleAction} messageAt="start" className="growth-stack">
            <input type="hidden" name="sequence_id" value={id} />
            <input type="hidden" name="batch_print" value={answer.batchPrint} />
            {picked.map((c) => (
              <input key={c} type="hidden" name="contact_id" value={c} />
            ))}
            {manage && drafts ? (
              <p className="growth-add-lines-draft">
                <DraftLinesButton contactIds={inn.map((p) => p.contactId)} draft={draftLinesAction.bind(null, id)} />
                <span className="growth-muted">The studio writes a first line for each person from their reason. Read each before you add them.</span>
              </p>
            ) : null}
            <ol className="growth-add-lines" aria-label="A first line for each person">
              {inn.map((p) => (
                <li key={p.contactId}>
                  <div className="growth-add-lines-who">
                    <Avatar name={p.name} size="sm" />
                    <span className="growth-add-out-words">
                      <b className="growth-add-lines-name">{p.name}</b>
                      {p.first?.subject ? <span className="growth-muted">{p.first.subject}</span> : null}
                    </span>
                  </div>
                  <div className="growth-add-lines-write">
                    <label className="growth-ins-label" htmlFor={`line-${p.contactId}`}>
                      Your first line for them (optional)
                    </label>
                    <Textarea id={`line-${p.contactId}`} name={`line[${p.contactId}][${firstStepId}]`} rows={2} maxLength={SEQUENCE_LIMITS.line} placeholder="A sentence of your own, in their first email." />
                    {drafts ? <p id={`line-why-${p.contactId}`} className="growth-muted" aria-live="polite" /> : null}
                    {p.first ? <pre className="growth-add-lines-email">{p.first.text}</pre> : null}
                    {p.then.length ? <p className="growth-muted">Then {p.then.join(", ").toLowerCase()}.</p> : null}
                  </div>
                </li>
              ))}
            </ol>
            {manage ? (
              <FormActions>
                <NextLink className={buttonClass({ variant: "ghost" })} href={carryHref(id, picked, "check")}>
                  Back to Check
                </NextLink>
                <SubmitButton className={buttonClass({ variant: "primary" })} pendingLabel="Adding">
                  Add {inn.length === 1 ? "1 person" : `${inn.length} people`}
                </SubmitButton>
              </FormActions>
            ) : (
              <p className="growth-muted">An assistant asks to add people through a tool; a person lets them in.</p>
            )}
          </ActionForm>
        )
      ) : null}
      {inn.length && stage === "lines" && !manage ? (
        <p>
          <Link asChild>
            <NextLink href={carryHref(id, picked, "check")}>Back to Check</NextLink>
          </Link>
        </p>
      ) : null}
    </div>
  );
}

function carryHref(id: string, picked: string[], to: "pick" | "check" | "lines"): string {
  const params = new URLSearchParams();
  params.set("stage", to);
  for (const c of picked) params.append("contact_id", c);
  return `/outreach/${id}/add?${params.toString()}`;
}

/** It may break only after its at sign and before its dots, never inside a word. */
function Breakable({ address }: { address: string }) {
  const parts = address.split(/(?<=@)|(?=\.)/);
  return (
    <>
      {parts.map((part, i) => (
        <span key={i}>
          {i ? <wbr /> : null}
          {part}
        </span>
      ))}
    </>
  );
}
