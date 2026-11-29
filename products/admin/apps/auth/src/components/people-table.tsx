"use client";

import { useMemo, useState } from "react";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import { Person } from "@brand/react/Avatar";
import { CardHeader, SubHead } from "@brand/react/Card";
import { Checkbox } from "@brand/react/Choice";
import { Chip, IconButton } from "@brand/react/controls";
import { Drawer, DrawerHeader } from "@brand/react/Dialog";
import { EmptyState } from "@brand/react/feedback";
import { FilterMenu } from "@brand/react/Filter";
import { Icon } from "@brand/react/icons";
import { SearchInput } from "@brand/react/inputs";
import { LocalTime } from "@brand/react/LocalTime";
import { Table, TBody, Td, Th, THead, Tr } from "@brand/react/Table";
import { ToolbarBand } from "@brand/react/ToolbarBand";
import { setIdentityStatusAction, suspendIdentitiesAction } from "@/app/(console)/actions";
import { ActionForm } from "@/components/action-form";
import { AppMark, appDisplayName } from "@/components/app-mark";
import { PersonAccess } from "@/components/person-access";
import { Disclosure } from "@/components/ui";
import { NO_ACCESS, levelLabel, levelShort, levelTone } from "@/lib/access-words";
import { inSuite } from "@/lib/console-apps";
import { headcount, headcountLine } from "@/lib/headcount";
import { productName } from "@/lib/workspace-products";

/**
 * People and their access, as one table: a row is a person, a column is a product, and a cell is the level that
 * person has in it. "Who is here", "what can this person do" and "who can use this product" are the same page read
 * across or down, which is why there is no separate access page.
 *
 * The table is for reading. A row opens the person's record in a drawer (`PersonRecord`), where every level is
 * changed and saved together; the drawer steps through the rows as they are filtered, so checking three people and
 * changing one never goes back to the table. The name is a real link to `/people/<id>`, the same record on a page
 * of its own, which is how the console stays usable with scripts off.
 *
 * The bar above the table is a search and one Filter: status (drawn only once somebody is suspended, since until
 * then it has nothing to narrow) and the product somebody has access to. Filtering, selection and which row is open
 * are the only state here. Everything that changes anything is a server action on a real form.
 */

export interface PersonListRow {
  id: string;
  email: string;
  name: string | null;
  status: "active" | "suspended";
  /** An `agent` never signs in; it is drawn with a chip and its owner. */
  kind: "person" | "agent";
  /** An agent's owner, by name; null for a person. */
  ownerName: string | null;
  lastLoginAt: Date | string | null;
  apps: Array<{ app: AppId; role: string }>;
  /** The connected directory that knows them (`listIdentities`), if any. */
  directorySource?: "google" | "entra" | null;
}

export function PeopleTable({
  people,
  initialQuery,
  canWrite,
  availableApps,
  viewerId,
}: {
  people: PersonListRow[];
  /** Seeds the text filter, so `?q=` from the palette lands on the person searched for. */
  initialQuery: string;
  canWrite: boolean;
  /** The products this server has, Admin first: the table's columns. */
  availableApps: readonly AppId[];
  /** Who is looking: nobody is offered to suspend themselves (the server refuses it). */
  viewerId: string | null;
}) {
  const [query, setQuery] = useState(initialQuery);
  const [status, setStatus] = useState("");
  const [product, setProduct] = useState("");
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [openId, setOpenId] = useState<string | null>(null);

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

  // Selection is kept as ids, so a row that leaves the filter is not silently still selected when the bulk action
  // fires. What is submitted is the intersection.
  const selectedRows = rows.filter((person) => selected.has(person.id));
  // What a selection can hold: everyone shown but the viewer, since the one bulk action is Suspend.
  const selectable = rows.filter((person) => person.id !== viewerId);
  const openIndex = rows.findIndex((person) => person.id === openId);
  const open = openIndex >= 0 ? rows[openIndex]! : null;
  // The same words as Home and the People badge: active people, agents apart, the suspended apart again.
  const count = headcountLine(headcount(rows));
  const anySuspended = people.some((person) => person.status === "suspended");

  function toggle(id: string) {
    setSelected((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }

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

      <div className="fx-card">
        <CardHeader
          ruled
          title={
            <span className="admin-people-count">
              {canWrite && selectable.length > 0 && (
                <Checkbox
                  aria-label="Select everyone shown"
                  checked={selectedRows.length === selectable.length}
                  indeterminate={selectedRows.length > 0 && selectedRows.length < selectable.length}
                  onChange={(event) => setSelected(event.target.checked ? new Set(selectable.map((person) => person.id)) : new Set())}
                />
              )}
              <span>
                {count}
                {rows.length !== people.length && <span className="fx-hint">, of {people.length} in all</span>}
              </span>
            </span>
          }
          subtitle={canWrite ? undefined : "Only an Owner can change access."}
          actions={
            canWrite && selectedRows.length > 0 ? (
              <span className="admin-inline-actions">
                <span className="fx-hint">{selectedRows.length} selected</span>
                <ActionForm
                  action={suspendIdentitiesAction}
                  submitLabel="Suspend"
                  tone="danger"
                  size="sm"
                  inline
                  confirm={`Suspend ${selectedRows.length} ${selectedRows.length === 1 ? "person" : "people"}?\n\nEach of them loses access to every product and is signed out of Admin. Reinstating does not give the access back.\n\n${selectedRows.map((person) => person.email).join("\n")}`}
                >
                  {selectedRows.map((person) => (
                    <input key={person.id} type="hidden" name="identityId" value={person.id} />
                  ))}
                </ActionForm>
              </span>
            ) : undefined
          }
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
                <Th>Person</Th>
                {availableApps.map((app) => (
                  <Th key={app} align="center" className="admin-level-col">
                    <span className="admin-level-head">
                      <AppMark appId={app} className="size-6" />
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
                  <Tr
                    key={person.id}
                    // The whole row opens the record under a pointer; the name stays the keyboard's way in. A press
                    // on the checkbox is the checkbox's.
                    onClick={(event) => {
                      if ((event.target as HTMLElement).closest("input, button, a, form")) return;
                      setOpenId(person.id);
                    }}
                    className={person.id === openId ? "row-open row-current" : "row-open"}
                  >
                    <Td className="fx-cell-primary">
                      <span className="admin-person-cell">
                        {/* Your own row has no box: the one thing a selection does is Suspend, and you cannot suspend
                            yourself. It stays drawn, disabled, so the names keep one column. */}
                        {canWrite && (person.id === viewerId ? (
                          <Checkbox aria-label="You cannot select yourself" title="You cannot suspend yourself" checked={false} disabled onChange={() => {}} />
                        ) : (
                          <Checkbox aria-label={`Select ${person.email}`} checked={selected.has(person.id)} onChange={() => toggle(person.id)} />
                        ))}
                        <a
                          href={personHref(person.id)}
                          onClick={(event) => {
                            if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                            event.preventDefault();
                            setOpenId(person.id);
                          }}
                          className="person-link"
                        >
                          <Person name={person.name ?? person.email} detail={person.name ? person.email : undefined} />
                        </a>
                        {/* Active is the resting state and is not drawn; only the exception is. */}
                        {person.status !== "active" && <Chip tone="danger">Suspended</Chip>}
                        {person.kind === "agent" && <Chip tone="accent" title={person.ownerName ? `Owned by ${person.ownerName}` : undefined}>Agent</Chip>}
                      </span>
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
      </div>

      <Drawer open={open !== null} onClose={() => setOpenId(null)} aria-label={open ? `${open.name ?? open.email}: access` : ""}>
        {open && (
          <>
            <DrawerHeader
              title={<Person name={open.name ?? open.email} detail={open.name ? open.email : undefined} size="md" />}
              actions={
                <>
                  <IconButton type="button" aria-label="Previous person" title="Previous person" onClick={() => setOpenId(rows[openIndex - 1]!.id)} disabled={openIndex <= 0}>
                    <Icon name="chevron-left" />
                  </IconButton>
                  <IconButton type="button" aria-label="Next person" title="Next person" onClick={() => setOpenId(rows[openIndex + 1]!.id)} disabled={openIndex >= rows.length - 1}>
                    <Icon name="chevron-right" />
                  </IconButton>
                </>
              }
            />
            {/* The key resets every draft inside: a level left half changed on one person must not carry to the next. */}
            <PersonRecord key={open.id} person={open} canWrite={canWrite} availableApps={availableApps} viewerId={viewerId} inDrawer className="admin-person-drawer" />
          </>
        )}
      </Drawer>
    </>
  );
}

/** Where a person's record lives without the drawer: the page a link opens in a new tab, and scripts-off navigation. */
export function personHref(id: string): string {
  return `/people/${encodeURIComponent(id)}`;
}

/**
 * A person's record: who they are, their level in each product, and, folded away, the one thing done to the person
 * rather than to their access (suspend). A suspended person shows the way back in instead, since that is what is
 * wrong. Drawn in the drawer, and on its own at `/people/[id]`.
 */
export function PersonRecord({
  person,
  canWrite,
  availableApps,
  inDrawer = false,
  className = "",
  viewerId = null,
}: {
  person: PersonListRow;
  canWrite: boolean;
  availableApps: readonly AppId[];
  /** Who is looking: their own record offers no Suspend (the server refuses it). */
  viewerId?: string | null;
  /** In the drawer an agent's keys are a link to its page; on its page they are drawn right below the record. */
  inDrawer?: boolean;
  className?: string;
}) {
  const suspended = person.status !== "active";
  const agent = person.kind === "agent";
  const statusForm = (
    <ActionForm
      action={setIdentityStatusAction}
      submitLabel={suspended ? "Reinstate" : "Suspend"}
      tone={suspended ? "default" : "danger"}
      size="sm"
      confirm={suspended ? undefined : `Suspend ${person.email}?\n\nThey lose access to every product and are signed out of Admin. Reinstating does not give the access back.`}
    >
      <input type="hidden" name="identityId" value={person.id} />
      <input type="hidden" name="status" value={suspended ? "active" : "suspended"} />
    </ActionForm>
  );

  return (
    <div className={`admin-person-record ${className}`}>
      {/* Active is the resting state and is not drawn here either; only the exceptions are. */}
      <div className="admin-person-meta">
        {suspended && <Chip tone="danger">Suspended</Chip>}
        {agent && <Chip tone="accent">Agent</Chip>}
        {person.directorySource && <Chip tone="neutral">{person.directorySource === "entra" ? "From Microsoft 365" : "From Google Workspace"}</Chip>}
        <span className="fx-hint">
          {agent
            ? person.ownerName ? `Owned by ${person.ownerName}` : "An assistant, not a person"
            : person.lastLoginAt ? <>Last signed in <LocalTime at={person.lastLoginAt} format="relative" /></> : "Has not signed in yet"}
        </span>
      </div>

      <section className="admin-person-section" aria-label="Access">
        <SubHead>Access</SubHead>
        <PersonAccess
          identityId={person.id}
          email={person.email}
          agent={agent}
          suspended={suspended}
          grants={person.apps}
          canWrite={canWrite}
          availableApps={availableApps}
        />
      </section>

      {agent && inDrawer && (
        <p className="fx-hint">
          <a className="admin-text-link" href={personHref(person.id)}>Manage keys</a>
        </p>
      )}

      {canWrite && suspended && (
        <section className="admin-person-section" aria-label="Reinstate">
          <SubHead>Reinstate</SubHead>
          <p className="fx-hint">Lets them sign in again. Their access is not given back: set it above afterwards.</p>
          {statusForm}
        </section>
      )}
      {canWrite && !suspended && person.id !== viewerId && (
        <Disclosure summary={agent ? "Suspend this agent" : "Suspend this person"}>
          <p className="fx-hint">Signs them out and removes their access to every product. Reinstating does not give the access back: it has to be set again. Their work stays where it is.</p>
          {statusForm}
        </Disclosure>
      )}
    </div>
  );
}
