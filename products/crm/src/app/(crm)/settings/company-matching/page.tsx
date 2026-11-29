import Link from "next/link";
import { and, asc, countDistinct, count as sqlCount, eq, ilike, isNull } from "drizzle-orm";
import { Building2, Plus } from "lucide-react";
import { db } from "@/db/client";
import { requireAdmin } from "@/lib/session";
import { pageParam } from "@/lib/pager";
import { companies, companyAliases, contacts } from "@/db/schema";
import { renameLead } from "@/modules/leads/noun";
import { getSettings } from "@/modules/settings/registry";
import { listDuplicateCompanies } from "@/modules/companies/service";
import { ActionForm } from "@/components/action-form";
import { ListFilterBar } from "@/components/list-filter-bar";
import { Field, Pager, Table, Td, Th } from "@/components/ui";
import { ModalFooter } from "@/components/modal";
import { Popup } from "@/components/popup";
import { CloseOnSave } from "../close-on-save";
import { ConfirmSubmit } from "../confirm-submit";
import { RowActions } from "@brand/react/RowActions";
import { SaveRow, SettingsPageHeader, SettingsSection, SettingsStack } from "../components";
import {
  addAliasAction,
  mergeCompaniesAction,
  removeAliasAction,
  setThresholdAction,
} from "./actions";
import { Select } from "@brand/react/controls";
import { SETTINGS_HEADS } from "../heads";

export const dynamic = "force-dynamic";

const inputCls = "fx-input";

/** "1 contact" / "2 contacts", and nothing at all for zero, a merge candidate
 * reads as a list of what is actually attached, not a row of zeroes. */
function count(n: number, noun: string): string {
  return n === 0 ? "" : `${n} ${noun}${n === 1 ? "" : "s"}`;
}

// How many companies the picker will hold. The select used to map EVERY company
// with a contact on it, thousands of <option> nodes shipped on every page load,
// in a control nobody can type into. The catalogue page hit the same wall and
// answered it the same way: search narrows the list, the list stays bounded.
const COMPANY_OPTIONS = 100;
const ALIAS_PAGE_SIZE = 25;
// Duplicate GROUPS per page, not rows: a merge form posts the whole group, so a
// page boundary through the middle of one would render a live "Merge into the
// kept company" button over a single orphaned member, which merges nothing.
const DUPLICATE_PAGE_SIZE = 20;

export default async function CompanyMatchingPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireAdmin();
  const params = await searchParams;
  const q = typeof params.q === "string" ? params.q.trim() : "";
  const aliasPage = pageParam(params.ap);
  const duplicatePage = pageParam(params.dp);

  // Companies with at least one contact, aliasing only bites when there are
  // people at the target company to dedup against.
  const companyWhere = and(
    isNull(contacts.archivedAt),
    q ? ilike(companies.name, `%${q}%`) : undefined,
  );

  const [settings, aliases, [aliasTotals], companyOptions, [companyTotals], duplicates] =
    await Promise.all([
      getSettings(db),
      db
        .select({
          id: companyAliases.id,
          alias: companyAliases.alias,
          companyId: companyAliases.companyId,
          companyName: companies.name,
        })
        .from(companyAliases)
        .innerJoin(companies, eq(companies.id, companyAliases.companyId))
        .orderBy(asc(companies.name), asc(companyAliases.alias))
        .limit(ALIAS_PAGE_SIZE)
        .offset((aliasPage - 1) * ALIAS_PAGE_SIZE),
      db.select({ total: sqlCount() }).from(companyAliases),
      db
        .selectDistinct({ id: companies.id, name: companies.name })
        .from(companies)
        .innerJoin(contacts, eq(contacts.companyId, companies.id))
        .where(companyWhere)
        .orderBy(companies.name)
        .limit(COMPANY_OPTIONS),
      // The picker is capped, so it has to say what it is capped against:
      // "100 of 2 400" is a different instruction to the reader than "100".
      db
        .select({ total: countDistinct(companies.id) })
        .from(companies)
        .innerJoin(contacts, eq(contacts.companyId, companies.id))
        .where(companyWhere),
      listDuplicateCompanies(db),
    ]);

  const aliasTotal = aliasTotals?.total ?? 0;
  const companyTotal = companyTotals?.total ?? 0;
  // Sliced here rather than in the query: the reader merges whole groups and
  // the service hands back whole groups, so the page is a page of groups. The
  // set is small and self-liquidating, every merge removes one, which is why
  // this does not pay for a LIMIT in the SQL and a second count beside it.
  const duplicatePages = duplicates.slice(
    (duplicatePage - 1) * DUPLICATE_PAGE_SIZE,
    duplicatePage * DUPLICATE_PAGE_SIZE,
  );

  return (
    <div>
      <SettingsPageHeader
        icon={Building2}
        title={SETTINGS_HEADS.companyMatching.title}
        description={SETTINGS_HEADS.companyMatching.description}
      />

      <SettingsStack>
      <SettingsSection
        title="Match sensitivity"
        description="How alike two company names must be to count as the same company."
      >
        <ActionForm action={setThresholdAction} className="space-y-4">
          <Field label="Threshold" className="max-w-40">
            <input
              name="threshold"
              type="number"
              // Loose enough for every value the registry takes, (0,1], which
              // MCP can write to any precision: a stored 0.62 must still save.
              // HTML has no exclusive minimum, so 0 itself is refused by the
              // server, in words, rather than by the browser.
              step="any"
              min="0"
              max="1"
              required
              defaultValue={settings.companyMatchThreshold}
              className={inputCls}
            />
          </Field>
          <SaveRow note={<p>From 0 to 1. Lower catches more (more rejections); higher is stricter. Takes effect immediately, with no deploy. Default 0.6.</p>} />
        </ActionForm>
      </SettingsSection>

        <SettingsSection
          title="Company aliases"
          description={`A name and the company it means, checked after exact, acronym and fuzzy matching. ${aliasTotal} recorded.`}
          flush
          actions={
            <Popup
              variant="primary"
              icon={<Plus className="size-3.5" aria-hidden />}
              label="Add alias"
              title="Add an alias"
              description="A name the automatic matching keeps missing, and the company it means."
            >
              <form action={addAliasAction} className="space-y-4">
                <Field label="Alias">
                  <input name="alias" required placeholder="Big Blue" className={inputCls} />
                </Field>
                <Field label="Means this company">
                  <Select name="companyId" required defaultValue="">
                    <option value="" disabled>
                      Select a company…
                    </option>
                    {companyOptions.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </Select>
                </Field>
                <p className="text-xs text-muted-foreground">
                  {companyTotal > COMPANY_OPTIONS
                    ? `Showing the first ${COMPANY_OPTIONS} of ${companyTotal} companies: search the companies on the page to reach the rest.`
                    : `${companyTotal} ${companyTotal === 1 ? "company" : "companies"} to choose from${q ? `, matching “${q}”` : ""}.`}
                </p>
                <ModalFooter label="Add alias" />
                <CloseOnSave />
              </form>
            </Popup>
          }
        >
          {/* The search narrows the company picker in Add alias. */}
          <div className="px-5 pt-4">
            <ListFilterBar
              search={{ label: "Search companies", value: q || undefined }}
              submitLabel="Search"
              summary={
                companyTotal > COMPANY_OPTIONS
                  ? `Showing the first ${COMPANY_OPTIONS} of ${companyTotal} companies. Narrow the search to reach the rest.`
                  : `${companyTotal} ${companyTotal === 1 ? "company" : "companies"} to choose from.`
              }
            />
          </div>

          {aliases.length === 0 ? (
            <p className="px-5 pt-1 pb-4 text-sm text-muted-foreground">
              {aliasTotal === 0
                ? "No aliases yet. Add one with Add alias for a company name the automatic matching keeps missing."
                : `Nothing on this page: ${aliasTotal} aliases are recorded, and this page is past the end of them.`}
            </p>
          ) : (
            <Table className="fx-table-stack table-fixed">
              <thead>
                <tr>
                  <Th>Alias</Th>
                  <Th>Means</Th>
                  <Th className="w-16">
                    <span className="sr-only">Actions</span>
                  </Th>
                </tr>
              </thead>
              <tbody>
                {aliases.map((a) => (
                  <tr key={a.id}>
                    <Td className="fx-cell-primary">
                      <span className="block truncate font-mono text-sm font-semibold">{a.alias}</span>
                    </Td>
                    <Td>
                      <Link href={`/companies/${a.companyId}`} className="block truncate text-sm text-foreground hover:text-accent-700">
                        {a.companyName}
                      </Link>
                    </Td>
                    <Td className="fx-cell-end text-right">
                      <RowActions
                        label={`Actions for ${a.alias}`}
                        actions={[
                          {
                            label: "Remove alias",
                            tone: "danger",
                            run: removeAliasAction.bind(null, a.alias, a.companyId),
                            confirm: {
                              title: `Remove the alias “${a.alias}”?`,
                              message: `Matching stops treating it as ${a.companyName}. You can add it again with Add alias.`,
                              confirmLabel: "Remove",
                            },
                          },
                        ]}
                      />
                    </Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}

          <div className="border-t border-border/60 px-5 py-3 empty:hidden">
            <Pager
              path="/settings/company-matching"
              param="ap"
              page={aliasPage}
              pageSize={ALIAS_PAGE_SIZE}
              total={aliasTotal}
              shown={aliases.length}
            />
          </div>
        </SettingsSection>

        <SettingsSection
          title="Duplicate companies"
          description="Companies the matching already reads as one, waiting to be merged."
          help="Companies whose names match once case, punctuation and endings such as Ltd are set aside: an import or a rename can leave two of them. Pick the row to keep; the rest are folded into it and their names kept as aliases, so re-importing an old spelling matches instead of creating a third."
        >
          {duplicatePages.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {duplicates.length === 0
                ? "No duplicates: every company has a distinct matching key."
                : `Nothing on this page: ${duplicates.length} groups are waiting, and this page is past the end of them.`}
            </p>
          ) : (
            <ul className="space-y-3">
              {duplicatePages.map((group) => (
                <li key={group.normalizedName}>
                  <ActionForm action={mergeCompaniesAction} className="rounded-xl border border-border px-4 py-3">
                    <p className="font-mono text-xs text-muted-foreground">{group.normalizedName}</p>
                    <ul className="mt-3 space-y-2">
                      {group.members.map((m, i) => {
                        const attached =
                          m.contacts + m.leads + m.deals + m.partners + m.partnerLeads + m.sites;
                        return (
                          <li key={m.id} className="flex flex-wrap items-center gap-3 text-sm">
                            <label className="flex items-center gap-2">
                              <input
                                type="radio"
                                name="keepId"
                                value={m.id}
                                defaultChecked={i === 0}
                                required
                              />
                              <span className="text-xs font-semibold text-muted-foreground">Keep</span>
                            </label>
                            <input type="hidden" name="mergeId" value={m.id} />
                            <Link
                              href={`/companies/${m.id}`}
                              className="font-medium hover:text-accent-700"
                            >
                              {m.name}
                            </Link>
                            <span className="text-xs text-muted-foreground">
                              {attached === 0
                                ? "nothing attached"
                                : [
                                    count(m.contacts, "contact"),
                                    // The counted string, never the noun: count() adds a bare "s".
                                    renameLead(count(m.leads, "lead"), settings.leadNoun),
                                    count(m.deals, "deal"),
                                    count(m.partners + m.partnerLeads, "partner record"),
                                    count(m.sites, "site"),
                                  ]
                                    .filter(Boolean)
                                    .join(" · ")}
                            </span>
                          </li>
                        );
                      })}
                    </ul>
                    <div className="mt-3 flex justify-end border-t border-border/60 pt-3">
                      {/* A merge folds the other rows into the kept one; it asks first. */}
                      <ConfirmSubmit
                        confirm={{
                          // The kept one is among the members, so the ones folded in are one fewer.
                          title: group.members.length === 2 ? "Merge the other company into the one you keep?" : `Merge the other ${group.members.length - 1} companies into the one you keep?`,
                          message: "Everything on the others moves onto it, and their names are kept as aliases. This cannot be undone.",
                          confirmLabel: "Merge",
                        }}
                      >
                        Merge into the kept company
                      </ConfirmSubmit>
                    </div>
                  </ActionForm>
                </li>
              ))}
            </ul>
          )}

          <Pager
            path="/settings/company-matching"
            param="dp"
            page={duplicatePage}
            pageSize={DUPLICATE_PAGE_SIZE}
            total={duplicates.length}
            shown={duplicatePages.length}
            label={
              duplicatePages.length > 0
                ? `Groups ${(duplicatePage - 1) * DUPLICATE_PAGE_SIZE + 1}–${(duplicatePage - 1) * DUPLICATE_PAGE_SIZE + duplicatePages.length} of ${duplicates.length}`
                : `${duplicates.length} groups`
            }
          />
        </SettingsSection>
      </SettingsStack>
    </div>
  );
}
