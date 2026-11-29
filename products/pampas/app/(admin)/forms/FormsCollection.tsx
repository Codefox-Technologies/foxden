"use client";

import { useEffect, useState, type ReactNode } from "react";
import NextLink from "next/link";
import { Chip } from "@/packages/brand/react/controls";
import { HeadBand, ScopeLine } from "@/packages/brand/react/Frame";
import { PageHeader } from "@/packages/brand/react/feedback";
import { Figure, FiguresBand } from "@/packages/brand/react/Figures";
import { Table, THead, TBody, Tr, Th, Td, IdentCell, TableEmpty } from "@/packages/brand/react/Table";
import { BulkSelectionProvider, BulkBar, PickAll, PickBox, useBulkSelect } from "@/packages/brand/react/Selection";
import { ToolbarBand } from "@/packages/brand/react/ToolbarBand";
import { SearchInput } from "@/packages/brand/react/inputs";
import { Segmented } from "@/packages/brand/react/Filter";
import { RowActions } from "@/packages/brand/react/RowActions";
import { Menu, MenuButton, MenuContent, MenuRadioGroup, MenuRadioItem } from "@/packages/brand/react/Popover";
import { LogoTile } from "@/packages/brand/react/Marks";
import { Icon, type IconName } from "@/packages/brand/react/icons";
import { Sparkline } from "@/packages/brand/react/Charts";
import { Link } from "@/packages/brand/react/Link";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { VisuallyHidden } from "@/packages/brand/react/Spinner";
import { toast, toastError } from "@/packages/brand/react/Toaster";
import { isRedirect } from "@/packages/brand/react/toast-store";
import { readChoice, writeChoice } from "@/packages/brand/react/storage";
import { FormStatus } from "@/components/FormStatus";
import { deleteFormAction, duplicateFormAction, duplicateFormsAction, reopenFormAction, unpublishFormAction } from "./actions";
import { collectionFigures, headSentence, liveDetail, needsLookDetail, weekOnWeek, type FormRow } from "./collection-figures";

// A form's screens, in the rail's order (components/AdminShell.tsx) with its icons.
const SCREENS: [path: string, label: string, icon: IconName][] = [
  ["build", "Build", "hammer"],
  ["logic", "Logic", "split"],
  ["responses", "Responses", "inbox"],
  ["summary", "Summary", "chart-column"],
  ["share", "Share", "share-2"],
  ["destinations", "Destinations", "send"],
  ["versions", "Versions", "history"],
];
const SORTS = ["Recently updated", "Created", "Name", "Responses"] as const;
type Sort = (typeof SORTS)[number];
const SORT_KEY = "pampas:forms-sort";

/** Delete is only for a draft nobody has answered: anything else is closed, so its responses stay. */
const deletable = (row: FormRow) => row.status === "draft" && row.version === null && row.responses === 0 && row.testResponses === 0 && row.drafts === 0;

const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

/**
 * The forms list as den canon v9's collection (the showroom's `PampasForms`):
 * the head band with the figures, then the table with its toolbar. Filtering
 * and sorting run here over the server's list; the URL stays clean, as the
 * builder's own filters do.
 */
export function FormsCollection({ rows, countedAt, newForm }: { rows: FormRow[]; countedAt: string; newForm: ReactNode }) {
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("all");
  const [sort, setSort] = useState<Sort>("Recently updated");
  // The chosen sort is kept for this browser; read after hydration so the server's first paint agrees.
  useEffect(() => setSort((current) => readChoice(SORT_KEY, SORTS) ?? current), []);
  const chooseSort = (next: Sort) => {
    setSort(next);
    writeChoice(SORT_KEY, next === "Recently updated" ? null : next);
  };
  const figures = collectionFigures(rows);
  const needle = query.trim().toLowerCase();
  // The tab counts follow the search, so a tab never promises rows the search has hidden.
  const matching = rows.filter((row) => `${row.name} ${row.key}`.toLowerCase().includes(needle));
  const counts = collectionFigures(matching).byStatus;
  const shown = matching.filter((row) => status === "all" || row.status === status);
  if (sort === "Name") shown.sort((a, b) => a.name.localeCompare(b.name));
  if (sort === "Created") shown.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  if (sort === "Responses") shown.sort((a, b) => b.responses - a.responses || b.testResponses - a.testResponses);
  const selection = useBulkSelect(shown.map((row) => row.id));
  const pressStatus = (next: string) => setStatus(status === next ? "all" : next);
  const picked = rows.filter((row) => selection.picked.has(row.id));
  const pickedOpen = picked.filter((row) => row.status === "published");
  const pickedDeletable = picked.filter(deletable);

  /** Runs one action per form, then says how many it did and what refused. */
  async function each(forms: FormRow[], run: (id: string) => Promise<unknown>, did: string) {
    const failed: string[] = [];
    for (const form of forms) {
      try {
        const result = await run(form.id);
        if (result && typeof result === "object" && "error" in result && result.error) failed.push(form.name);
      } catch (err) {
        if (isRedirect(err)) throw err;
        failed.push(form.name);
      }
    }
    selection.clear();
    const done = forms.length - failed.length;
    if (done) toast(`${plural(done, "form")} ${did}`, { tone: "success" });
    if (failed.length) toastError(`Could not change ${failed.join(", ")}`, new Error("Try again."));
  }

  async function duplicate(ids: string[]) {
    try {
      await (ids.length === 1 ? duplicateFormAction(ids[0]!) : duplicateFormsAction(ids));
    } catch (err) {
      if (isRedirect(err)) throw err;
      toastError(ids.length === 1 ? "Could not duplicate the form" : "Could not duplicate the forms", err);
      return;
    }
    selection.clear();
    setStatus("all");
    toast(`${plural(ids.length, "form")} duplicated as ${ids.length === 1 ? "a draft" : "drafts"}`, { tone: "success" });
  }

  return (
    <>
      <HeadBand>
        <PageHeader title="Forms" description={headSentence(figures)} actions={newForm} />
        <ScopeLine icon={<Icon name="building-2" />} scope={`All ${plural(figures.total, "form")}`}>
          in this workspace · responses counted to <LocalTime at={countedAt} format="time" />
        </ScopeLine>
        <FiguresBand label="Forms in this workspace">
          <Figure
            name="Needs a look"
            value={figures.needsLook.forms}
            unit={figures.needsLook.forms === 1 ? "form" : "forms"}
            tone={figures.needsLook.forms ? "attention" : "plain"}
            detail={needsLookDetail(figures.needsLook)}
          />
          <Figure
            name="Responses, last 7 days"
            value={figures.lastWeek}
            unit={`across ${plural(figures.respondingForms, "form")}`}
            detail={weekOnWeek(figures.lastWeek, figures.previousWeek)}
          />
          <Figure
            name="Live forms"
            value={figures.live.published}
            unit="published"
            detail={liveDetail(figures.live)}
            pressed={status === "published"}
            onPress={() => pressStatus("published")}
          />
          <Figure
            name="Unfinished responses"
            value={figures.drafts.total}
            detail={figures.drafts.top ? `Most on ${figures.drafts.top.name}, ${figures.drafts.top.count}` : "No one has left a form half done"}
          />
        </FiguresBand>
      </HeadBand>
      <div className="px-[var(--fx-page-px)] pt-6 pb-14">
        <BulkSelectionProvider selection={selection}>
          <Table
            caption="Forms in this workspace"
            wide
            stack
            toolbar={selection.count ? (
              <BulkBar
                count={selection.count}
                total={selection.total}
                onClear={selection.clear}
                // A greyed action says why: only an unpublished draft with no responses can be deleted.
                note={!pickedDeletable.length
                  ? (pickedOpen.length ? "Only unpublished drafts with no responses can be deleted. Close a published form instead; its responses stay." : "Only unpublished drafts with no responses can be deleted.")
                  : undefined}
                actions={[
                  { label: "Duplicate", icon: <Icon name="copy" />, onAction: () => duplicate([...selection.picked]) },
                  {
                    label: pickedOpen.length && pickedOpen.length < picked.length ? `Close ${pickedOpen.length} published` : "Close",
                    icon: <Icon name="lock" />,
                    disabled: !pickedOpen.length,
                    confirm: { title: `Close ${plural(pickedOpen.length, "form")}?`, message: "They stop taking new responses. Responses already in stay, and you can reopen them.", confirmLabel: "Close", tone: "primary" },
                    onAction: () => each(pickedOpen, unpublishFormAction, "closed"),
                  },
                  {
                    label: pickedDeletable.length && pickedDeletable.length < picked.length ? `Delete ${pickedDeletable.length} empty drafts` : "Delete",
                    icon: <Icon name="trash-2" />,
                    disabled: !pickedDeletable.length,
                    destructive: true,
                    confirm: { title: `Delete ${plural(pickedDeletable.length, "draft")}?`, message: "Only drafts that were never published and have no responses are deleted. This cannot be undone.", confirmLabel: "Delete" },
                    onAction: () => each(pickedDeletable, deleteFormAction, "deleted"),
                  },
                ]}
              />
            ) : (
              <ToolbarBand label="Find forms">
                <SearchInput aria-label="Search forms" placeholder="Search forms" value={query} onValueChange={setQuery} />
                <Segmented
                  label="Status"
                  value={status}
                  onValueChange={setStatus}
                  options={[
                    { value: "all", label: "All", hint: matching.length },
                    { value: "published", label: "Published", hint: counts.published ?? 0 },
                    { value: "draft", label: "Drafts", hint: counts.draft ?? 0 },
                    { value: "closed", label: "Closed", hint: counts.closed ?? 0 },
                  ]}
                />
                <Menu>
                  <MenuButton label={<><Icon name="arrow-down-wide-narrow" /><VisuallyHidden>Sort forms</VisuallyHidden></>} value={sort} />
                  <MenuContent>
                    <MenuRadioGroup value={sort} onValueChange={(next) => chooseSort(next as Sort)}>
                      {SORTS.map((value) => <MenuRadioItem key={value} value={value}>{value}</MenuRadioItem>)}
                    </MenuRadioGroup>
                  </MenuContent>
                </Menu>
              </ToolbarBand>
            )}
          >
            <THead>
              <Tr>
                <Th><PickAll aria-label="Select all forms" /> Form</Th>
                {/* Fixed widths, so the columns keep their places when a search empties the table. */}
                <Th width={120}>Status</Th>
                <Th width={120}>Version</Th>
                <Th numeric width={200}>Responses, last 9 weeks</Th>
                <Th width={220}>Last activity</Th>
                <Th aria-label="Actions" width={56} />
              </Tr>
            </THead>
            <TBody>
              {shown.map((row) => (
                <Tr key={row.id} picked={selection.has(row.id)}>
                  <Td>
                    <IdentCell
                      lead={<LogoTile kind="form" name={row.name} icon={<Icon name="file-text" />} />}
                      pick={<PickBox id={row.id} aria-label={`Select ${row.name}`} />}
                      title={<Link asChild><NextLink href={`/forms/${row.id}/build`}>{row.name}</NextLink></Link>}
                      titleText={row.name}
                      flags={row.testMode || row.suspectedSpam > 0 ? (
                        <>
                          {row.testMode && <Chip size="sm" tone="info" icon={<Icon name="flask-conical" size={12} />}>Test mode</Chip>}
                          {row.suspectedSpam > 0 && (
                            <Link asChild><NextLink href={`/forms/${row.id}/responses?filter=spam`}>
                              Review {row.suspectedSpam} of {row.responses} as spam
                            </NextLink></Link>
                          )}
                        </>
                      ) : undefined}
                    />
                  </Td>
                  <Td><FormStatus status={row.status} /></Td>
                  <Td>{row.version === null ? "Not published" : `v${row.version}`}</Td>
                  <Td numeric>
                    {row.weeks.some(Boolean) && <Sparkline label={`${row.name}, responses in the last 9 weeks`} values={row.weeks} period="week" tone="accent" zeroBaseline width={84} height={24} />}{" "}
                    {/* A zero is a plain figure, not a link that reads as an error. */}
                    {/* nowrap: on a phone the row is a card, and a value must not split under its label. */}
                    <span className="whitespace-nowrap">
                      {row.responses
                        ? <Link asChild><NextLink href={`/forms/${row.id}/responses`} aria-label={`Responses for ${row.name}`}>{row.responses}</NextLink></Link>
                        : <span className="text-muted" aria-label={`No responses for ${row.name}`}>0</span>}
                      {/* In test mode Responses lists the test rows too: say how many, marked, so the two pages agree. */}
                      {row.testMode && row.testResponses > 0 && (
                        <>{" "}<Link asChild><NextLink href={`/forms/${row.id}/responses`} aria-label={`Test responses for ${row.name}`}>+ {row.testResponses} test</NextLink></Link></>
                      )}
                    </span>
                  </Td>
                  <Td><span className="whitespace-nowrap">{row.last.what}, <LocalTime at={row.last.at} format="relative" /></span></Td>
                  <Td>
                    <RowActions
                      label={`Actions for ${row.name}`}
                      actions={[
                        ...SCREENS.map(([path, label, icon]) => ({ label, icon: <Icon name={icon} />, href: `/forms/${row.id}/${path}` })),
                        { label: "Duplicate", icon: <Icon name="copy" />, run: () => duplicate([row.id]) },
                        {
                          label: "Close",
                          icon: <Icon name="lock" />,
                          hidden: row.status !== "published",
                          confirm: { title: `Close ${row.name}?`, message: "It stops taking new responses. Responses already in stay, and you can reopen it.", confirmLabel: "Close", tone: "primary" },
                          run: () => unpublishFormAction(row.id),
                          done: "Form closed. It no longer accepts responses.",
                        },
                        {
                          label: "Reopen",
                          icon: <Icon name="unlock" />,
                          hidden: row.status !== "closed" || row.version === null,
                          run: () => reopenFormAction(row.id),
                          done: "Form reopened. It accepts responses again.",
                        },
                        {
                          label: "Delete",
                          icon: <Icon name="trash-2" />,
                          tone: "danger",
                          hidden: !deletable(row),
                          confirm: { title: `Delete ${row.name}?`, message: "This draft was never published and has no responses. Deleting it cannot be undone.", confirmLabel: "Delete" },
                          run: () => deleteFormAction(row.id),
                          done: "Form deleted.",
                        },
                      ]}
                    />
                  </Td>
                </Tr>
              ))}
              {!shown.length && <TableEmpty columns={6} title="No matching forms" filtered />}
            </TBody>
          </Table>
        </BulkSelectionProvider>
      </div>
    </>
  );
}
