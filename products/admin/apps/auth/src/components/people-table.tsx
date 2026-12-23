"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import { Avatar } from "@brand/react/Avatar";
import { CardHeader } from "@brand/react/Card";
import { Chip } from "@brand/react/controls";
import { EmptyState } from "@brand/react/feedback";
import { FilterMenu } from "@brand/react/Filter";
import { SearchInput } from "@brand/react/inputs";
import { LocalTime } from "@brand/react/LocalTime";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@brand/react/Dialog";
import { BulkBar, BulkSelectionProvider, PickAll, PickBox, useBulkSelect } from "@brand/react/Selection";
import { IdentCell, Table, TBody, Td, Th, THead, Tr } from "@brand/react/Table";
import { ToolbarBand } from "@brand/react/ToolbarBand";
import { savePeopleAccessAction } from "@/app/(console)/actions";
import { AccessLevels, type LevelModel } from "@/components/access-levels";
import { ActionForm, savedThenClose } from "@/components/action-form";
import { SuiteHead } from "@brand/react/SuiteHead";
import { appDisplayName } from "@/components/app-mark";
import { NO_ACCESS, levelLabel, levelShort, levelTone } from "@/lib/access-words";
import { inSuite } from "@/lib/console-apps";
import { headcount, headcountLine } from "@/lib/headcount";
import { productName } from "@/lib/workspace-products";

/** Only active people can be ticked: a suspended person holds nothing and can be given nothing. */

export interface PersonListRow {
  id: string;
  email: string;
  name: string | null;
  status: "active" | "suspended";
  /** An `agent` never signs in. */
  kind: "person" | "agent";
  /** An agent's owner, by name; null for a person. */
  ownerName: string | null;
  lastLoginAt: Date | string | null;
  apps: Array<{ app: AppId; role: string }>;
}

export function PeopleTable({
  people,
  initialQuery,
  canWrite,
  availableApps,
  models = [],
}: {
  people: PersonListRow[];
  models?: readonly LevelModel[];
  initialQuery: string;
  canWrite: boolean;
  availableApps: readonly AppId[];
}) {
  const [query, setQuery] = useState(initialQuery);
  const [status, setStatus] = useState("");
  const [product, setProduct] = useState("");

  const rows = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return people.filter((person) => {
      if (status && person.status !== status) return false;
      if (product === "none" && person.apps.some((grant) => inSuite(grant.app))) return false;
      if (product && product !== "none" && !person.apps.some((grant) => grant.app === product)) return false;
      if (!needle) return true;
      return person.email.toLowerCase().includes(needle) || (person.name?.toLowerCase().includes(needle) ?? false);
    });
  }, [people, query, status, product]);

  // What can be ticked is what is shown: a filter never leaves an unseen person in a change. A suspended person
  // is not picked.
  const pickable = (person: { status: string }) => canWrite && person.status === "active";
  const selection = useBulkSelect(rows.filter(pickable).map((person) => person.id));
  const [changing, setChanging] = useState(false);
  const [asked, setAsked] = useState<Partial<Record<AppId, string>>>({});
  const picked = rows.filter((person) => selection.has(person.id));
  const whom = picked.length === 1 ? "1 person" : `${picked.length} people`;
  const save = useMemo(
    () =>
      savedThenClose(savePeopleAccessAction, () => {
        setChanging(false);
        selection.clear();
      }),
    // `selection` is a new object each render; its `clear` reads the latest state itself.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  // The same words as Home and the People badge.
  const count = headcountLine(headcount(rows));
  const anySuspended = people.some((person) => person.status === "suspended");

  return (
    <>
      <ToolbarBand label="Filter people">
        <SearchInput
          aria-label="Search by name or email"
          data-fx-search
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search by name or email"
          size="sm"
          className="admin-people-search"
        />
        <FilterMenu
          size="sm"
          facets={[
            ...(anySuspended
              ? [{ name: "status", label: "Status", anyLabel: "Any status", options: [{ value: "active", label: "Active" }, { value: "suspended", label: "Suspended" }] }]
              : []),
            {
              name: "product",
              label: "Has access to",
              anyLabel: "Any product",
              options: [...availableApps.map((app) => ({ value: app as string, label: productName(app) })), { value: "none", label: "Nothing yet" }],
            },
          ]}
          value={{ status, product }}
          onValueChange={(value) => {
            setStatus(value.status ?? "");
            setProduct(value.product ?? "");
          }}
        />
      </ToolbarBand>

      <BulkSelectionProvider selection={selection}>
      <div className="fx-card">
        <BulkBar
          count={selection.count}
          total={selection.total}
          onClear={selection.clear}
          actions={[{ label: "Change access", onAction: () => { setAsked({}); setChanging(true); } }]}
        />
        <CardHeader
          ruled
          title={
            <>
              {count}
              {rows.length !== people.length && <span className="fx-hint">, of {people.length} in all</span>}
            </>
          }
          subtitle={canWrite ? undefined : "Only an Owner can change access."}
        />

        {rows.length === 0 ? (
          <EmptyState
            filtered={people.length > 0}
            title={people.length === 0 ? "Nobody here yet" : "Nobody matches"}
            hint={people.length === 0 ? "People appear after they accept an invitation or sign in." : "Clear the search or the filter."}
          />
        ) : (
          <Table embedded caption="People and their level in each product" stack="line" wide className="console-table admin-people-table">
            <THead>
              <Tr>
                <Th>{canWrite && <PickAll aria-label="Select everyone shown" />} Person</Th>
                {availableApps.map((app) => (
                  <Th key={app} align="center" className="admin-level-col">
                    <span className="admin-level-head">
                      <SuiteHead app={app} tile size={24} />
                      <span>{appDisplayName(app)}</span>
                    </span>
                  </Th>
                ))}
                <Th align="end">Last sign-in</Th>
              </Tr>
            </THead>
            <TBody>
              {rows.map((person) => {
                const held = person.apps.filter((grant) => inSuite(grant.app));
                return (
                  <Tr key={person.id} href={`/people/${encodeURIComponent(person.id)}`} picked={selection.has(person.id)}>
                    <Td className="fx-cell-primary">
                      <IdentCell
                        lead={<Avatar name={person.name ?? person.email} />}
                        pick={pickable(person) ? <PickBox id={person.id} aria-label={`Select ${person.name ?? person.email}`} /> : undefined}
                        title={<Link href={`/people/${encodeURIComponent(person.id)}`} className="person-link">{person.name ?? person.email}</Link>}
                        titleText={person.name ?? person.email}
                        sub={person.name ? person.email : undefined}
                        flags={person.status !== "active" || person.kind === "agent" ? (
                          <>
                            {person.status !== "active" && <Chip tone="danger">Suspended</Chip>}
                            {person.kind === "agent" && <Chip tone="accent" title={person.ownerName ? `Owned by ${person.ownerName}` : undefined}>Agent</Chip>}
                          </>
                        ) : undefined}
                      />
                    </Td>
                    {availableApps.map((app) => {
                      const role = held.find((grant) => grant.app === app)?.role;
                      return (
                        <Td key={app} align="center" className="admin-level-col max-sm:hidden">
                          {role ? (
                            <Chip tone={levelTone(app, role)} title={`${productName(app)}: ${levelLabel(app, role)}`}>
                              {levelShort(app, role)}
                            </Chip>
                          ) : (
                            <span className="admin-level-none" title={`${productName(app)}: ${NO_ACCESS}`}>
                              <span className="sr-only">{NO_ACCESS}</span>
                            </span>
                          )}
                        </Td>
                      );
                    })}
                    <Td align="end" end className="admin-last-seen">
                      {person.lastLoginAt ? <LocalTime at={person.lastLoginAt} format="relative" /> : <span className="fx-hint">Never</span>}
                    </Td>
                  </Tr>
                );
              })}
            </TBody>
          </Table>
        )}
      {/* A direct child of the page is laid out as a section of it, a dialog too. */}
      <Dialog open={changing} onOpenChange={setChanging}>
        <DialogContent size="lg" closeLabel="Close">
          <DialogTitle>Change access for {whom}</DialogTitle>
          <DialogDescription>
            {picked.map((person) => person.name ?? person.email).join(", ")}. A product you leave alone stays as each of them has it.
          </DialogDescription>
          <ActionForm
            action={save}
            submitLabel={`Save for ${whom}`}
            tone="primary"
            className="mt-4"
            // Always asked: every row that is set is set for all of them, whatever each held before.
            confirm={!availableApps.some((app) => (asked[app] ?? "") !== "") ? undefined : `Change access for ${whom}?\n\n${availableApps
              .filter((app) => (asked[app] ?? "") !== "")
              .map((app) => `${productName(app)}: ${asked[app] === "none" ? NO_ACCESS : levelLabel(app, asked[app]!)}`)
              .join("\n")}\n\nAnyone who holds a different level there is changed to this one. A product taken away is lost within a minute.`}
          >
            {picked.map((person) => (
              <input key={person.id} type="hidden" name="identityId" value={person.id} />
            ))}
            <AccessLevels
              apps={availableApps.filter((app) => app !== "management")}
              models={models}
              several
              idPrefix="bulk-level"
              onLevels={setAsked}
            />
          </ActionForm>
        </DialogContent>
      </Dialog>
      </div>
      </BulkSelectionProvider>
    </>
  );
}
