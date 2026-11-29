"use client";

import Link from "next/link";
import { startTransition, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useActionState } from "@/components/toasts";
import { ArrowUpRight, Loader2, Search, UsersRound } from "lucide-react";
import { Avatar } from "@brand/react/Avatar";
import { EmptyState } from "@brand/react/feedback";
import { Badge, Button, Table, Td, Th, cx } from "@/components/ui";
import { CompanyMark } from "@/components/company-mark";
import {
  COMPANY_SIZE_BUCKETS,
  DEPARTMENTS,
  MAIN_INDUSTRIES,
  SENIORITY_LEVELS,
} from "@/modules/integrations/lusha/prospect-filters";
import { worthRevealing } from "@/modules/integrations/lusha/source";
import {
  importProspectsAction,
  type ProspectImportState,
  type ProspectSearchState,
  searchProspectsAction,
} from "./actions";

/**
 * Prospect from Lusha in the new design (FNC-246): who to find in one card,
 * the candidates in the card under it. The form posts exactly what it did:
 * the lists are checkboxes under the names the native multi-selects used
 * (read server-side with formData.getAll), so every filter, the search and the
 * import are unchanged.
 */

/** A list filter as chips: tick as many as you like, each posts its value under `name`. */
function ChipGroup({
  name,
  label,
  options,
}: {
  name: string;
  label: string;
  options: { value: string; label: string }[];
}) {
  return (
    <fieldset>
      <legend className="mb-1.5 text-xs font-medium text-muted-foreground">{label}</legend>
      <div className="flex flex-wrap gap-1.5">
        {options.map((o) => (
          <label
            key={o.value}
            className={cx(
              "cursor-pointer rounded-full border border-border px-2.5 py-1 text-xs fx-press hover:border-[var(--fx-accent)]",
              "has-[:checked]:border-[var(--fx-accent)] has-[:checked]:bg-[var(--fx-accent-soft)] has-[:checked]:font-medium has-[:checked]:text-[var(--fx-accent-ink)]",
              "has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-[var(--fx-accent)]",
            )}
          >
            <input type="checkbox" name={name} value={o.value} className="sr-only" />
            {o.label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** Data-availability for a candidate row (before any reveal). */
function DataFlags({ mobile, email, any }: { mobile?: boolean; email?: boolean; any?: boolean }) {
  if (mobile || email) {
    return (
      <span className="inline-flex gap-1">
        {mobile ? <Badge tone="good">mobile</Badge> : null}
        {email ? <Badge tone="good">email</Badge> : null}
      </span>
    );
  }
  return <span className="text-xs text-muted-foreground">{any ? "partial" : "none"}</span>;
}

/** A card's head: its name, and a line beside it. */
function Head({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 border-b border-border px-5 py-3.5">
      <h2 className="text-base font-semibold">{title}</h2>
      {children}
    </div>
  );
}

/**
 * What a prospect needs before it is ready to import (INT-09, `prospect_ready_when`):
 * the line says the rule, with an admin's pencil beside it.
 */
interface ReadyRule {
  readyWords: string;
  editReady?: ReactNode;
}

function ReadyLine({ readyWords, editReady }: ReadyRule) {
  return (
    <p className="flex flex-wrap items-center gap-x-1 text-xs text-muted-foreground">
      Ready to import with: <span className="font-medium text-foreground">{readyWords.toLowerCase()}</span>
      {editReady}
    </p>
  );
}

/**
 * The filters. Submitted in a transition rather than as the form's action, so
 * the filters stay on screen beside the candidates they found (React clears a
 * form whose action completes); the action and what it posts are the same.
 */
function ProspectFilters({
  search,
  searching,
  onSearch,
}: {
  search: ProspectSearchState;
  searching: boolean;
  onSearch: (formData: FormData) => void;
}) {
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const formData = new FormData(e.currentTarget);
    startTransition(() => onSearch(formData));
  };
  return (
    <section className="fx-card overflow-hidden" aria-label="Who to find">
      <Head title="Who to find" />
      <form onSubmit={submit}>
        <div className="space-y-5 p-5">
          <div className="grid gap-4 sm:grid-cols-2">
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-muted-foreground">Job titles</span>
              <input name="jobTitles" placeholder="CTO, VP Engineering" className="fx-input" />
            </label>
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-muted-foreground">Countries</span>
              <input name="locations" placeholder="United States, United Kingdom" className="fx-input" />
            </label>
          </div>
          <div className="grid gap-x-8 gap-y-5 lg:grid-cols-2">
            <ChipGroup
              name="seniority"
              label="Seniority"
              options={SENIORITY_LEVELS.map((s) => ({ value: String(s.id), label: s.label }))}
            />
            <ChipGroup
              name="companySize"
              label="Company size"
              options={COMPANY_SIZE_BUCKETS.map((b) => ({ value: b.value, label: b.label }))}
            />
            <ChipGroup name="departments" label="Department" options={DEPARTMENTS.map((d) => ({ value: d, label: d }))} />
            <ChipGroup name="industries" label="Industry" options={MAIN_INDUSTRIES.map((i) => ({ value: i, label: i }))} />
          </div>
          {search.status === "error" ? (
            <p className="rounded-xl border border-border border-l-2 border-l-[var(--fx-danger)] bg-[var(--fx-surface)] px-4 py-3 text-sm" role="alert">
              {search.message}
            </p>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border px-5 py-3.5">
          <p className="max-w-2xl text-xs text-muted-foreground">
            Titles &amp; countries are comma-separated; tick as many as you like in each list. Any
            combination works. Search costs a small per-page Lusha fee; revealing on import ~7 credits.
          </p>
          <Button type="submit" variant="primary" disabled={searching}>
            {searching ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />}
            {searching ? "Searching…" : "Search Lusha"}
          </Button>
        </div>
      </form>
    </section>
  );
}

/** Before the first search: what the column will hold, and what it costs. */
function BeforeSearch(rule: ReadyRule) {
  return (
    <section className="fx-card overflow-hidden">
      <Head title="Candidates">
        <ReadyLine {...rule} />
      </Head>
      <div className="flex flex-col items-center px-6 py-12 text-center">
        <span className="mb-3 flex size-11 items-center justify-center rounded-full bg-[var(--fx-accent-soft)] text-[var(--fx-accent-ink)]">
          <UsersRound size={20} aria-hidden />
        </span>
        <p className="text-sm font-semibold">Search to see who matches</p>
        <p className="mt-1 max-w-md text-xs text-muted-foreground">
          Lusha lists the people who fit your filters without revealing anyone. Nothing is added
          until you tick people and import them.
        </p>
      </div>
    </section>
  );
}

/** A search's candidates, ticked and imported. */
export function ProspectResults({
  search,
  imported,
  importing,
  importAction,
  rule,
}: {
  search: ProspectSearchState;
  imported: ProspectImportState;
  importing: boolean;
  importAction: (formData: FormData) => void;
  rule: ReadyRule;
}) {
  const candidates = search.candidates ?? [];
  // Pre-selected: candidates that have a mobile or work email (the ones worth
  // spending a reveal on), counted from the first render.
  const [selected, setSelected] = useState(() => candidates.filter(worthRevealing).length);
  const formRef = useRef<HTMLFormElement>(null);

  const boxes = () =>
    Array.from(formRef.current?.querySelectorAll<HTMLInputElement>('input[name="contactId"]') ?? []);
  // Reading the boxes rather than holding a set in state: the checkboxes are
  // uncontrolled (the form posts them), and a second source of truth for which
  // ones are ticked is the thing that would drift.
  const toggleAll = (on: boolean) => {
    const all = boxes();
    for (const box of all) box.checked = on;
    setSelected(on ? all.length : 0);
  };

  // When a fresh search lands, re-seed the selected count.
  useEffect(() => {
    setSelected(candidates.filter(worthRevealing).length);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search.requestId]);

  return (
    <section className="fx-card overflow-hidden" aria-label="Candidates">
      <Head title="Candidates">
        <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <p className="text-xs text-muted-foreground">{search.message}</p>
          <ReadyLine {...rule} />
        </span>
      </Head>
      {candidates.length === 0 ? (
        <div className="p-5">
          <EmptyState
            filtered
            title="No candidates"
            hint="Lusha matched nobody on these filters. Widen one (fewer job titles, or more countries) and search again."
          />
        </div>
      ) : (
        <form
          ref={formRef}
          action={importAction}
          onChange={(e) =>
            setSelected(e.currentTarget.querySelectorAll<HTMLInputElement>('input[name="contactId"]:checked').length)
          }
        >
          <input type="hidden" name="requestId" value={search.requestId ?? ""} />
          <div className="p-5 pb-0">
            <Table>
              <thead>
                <tr>
                  <Th className="w-8">
                    <input
                      type="checkbox"
                      className="size-4 max-sm:size-5"
                      aria-label="Select every candidate"
                      checked={selected > 0 && selected === candidates.length}
                      onChange={(e) => toggleAll(e.target.checked)}
                    />
                  </Th>
                  <Th>Name</Th>
                  <Th>Title</Th>
                  <Th>Company</Th>
                  <Th>Data</Th>
                </tr>
              </thead>
              <tbody>
                {candidates.map((c) => (
                  <tr key={c.contactId}>
                    <Td>
                      <input
                        type="checkbox"
                        name="contactId"
                        value={c.contactId}
                        className="size-4 max-sm:size-5"
                        aria-label={c.name ?? c.contactId}
                        defaultChecked={worthRevealing(c)}
                      />
                    </Td>
                    <Td className="font-medium">
                      {c.name ? (
                        <span className="inline-flex items-center gap-2">
                          <Avatar name={c.name} size="sm" />
                          {c.name}
                        </span>
                      ) : (
                        "—"
                      )}
                    </Td>
                    <Td className="text-muted-foreground">{c.jobTitle ?? "—"}</Td>
                    <Td className="text-muted-foreground">
                      {c.companyName ? (
                        <span className="inline-flex items-center gap-2">
                          <CompanyMark name={c.companyName} size="xs" />
                          {c.companyName}
                        </span>
                      ) : (
                        "—"
                      )}
                    </Td>
                    <Td>
                      <DataFlags mobile={c.hasMobilePhone} email={c.hasWorkEmail} any={c.hasEmails || c.hasPhones} />
                    </Td>
                  </tr>
                ))}
              </tbody>
            </Table>
            {/* Said plainly, because there is no page control to offer: a
                search returns one page and the rest of the matches are only
                reachable by asking Lusha a narrower question. */}
            {search.total && search.total > candidates.length ? (
              <p className="mt-2 text-xs text-muted-foreground">
                This is the first {candidates.length} of {search.total.toLocaleString()} matches: narrow
                the filters to reach the rest.
              </p>
            ) : null}
          </div>
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-border px-5 py-3.5">
            <p className="text-xs text-muted-foreground">
              {/* Lusha charges on a match, not on a tick, and the pre-tick
                  heuristic selects people who may not reveal, so this is
                  the ceiling, not the bill. The real figure comes back with
                  the import. */}
              Revealing costs ~7 Lusha credits per match, up to {(selected * 7).toLocaleString()} for
              this selection.
            </p>
            <Button variant="primary" type="submit" disabled={importing || selected === 0}>
              {importing ? "Importing…" : `Import ${selected} selected`}
            </Button>
          </div>
        </form>
      )}

      {imported.status === "ok" ? (
        <div className="px-5 pb-5">
          <div className="rounded-xl border border-border border-l-2 border-l-[var(--fx-success)] bg-[var(--fx-surface)] px-4 py-3 text-sm" role="status" aria-live="polite">
            <p className="font-medium">{imported.message}</p>
            {imported.created && imported.created.length > 0 ? (
              <ul className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1">
                {imported.created.map((l) => (
                  <li key={l.leadId}>
                    <Link href={`/leads/${l.leadId}`} className="inline-flex items-center gap-0.5 font-medium text-accent-700 hover:text-accent-800">
                      {l.name}
                      <ArrowUpRight size={14} aria-hidden />
                    </Link>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        </div>
      ) : imported.status === "error" ? (
        <div className="px-5 pb-5">
          <p className="rounded-xl border border-border border-l-2 border-l-[var(--fx-danger)] bg-[var(--fx-surface)] px-4 py-3 text-sm" role="alert">
            {imported.message}
          </p>
        </div>
      ) : null}
    </section>
  );
}

export function ProspectPanel(rule: ReadyRule) {
  const [search, searchAction, searching] = useActionState<ProspectSearchState, FormData>(
    searchProspectsAction,
    {},
  );
  const [imported, importAction, importing] = useActionState<ProspectImportState, FormData>(
    importProspectsAction,
    {},
  );

  return (
    <div className="space-y-5">
      <ProspectFilters search={search} searching={searching} onSearch={searchAction} />
      {search.status === "ok" ? (
        <ProspectResults search={search} imported={imported} importing={importing} importAction={importAction} rule={rule} />
      ) : (
        <BeforeSearch {...rule} />
      )}
    </div>
  );
}
