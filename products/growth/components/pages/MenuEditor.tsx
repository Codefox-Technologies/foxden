"use client";

import { useMemo, useState } from "react";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { SectionHead } from "@/packages/brand/react/Frame";
import { SideSection } from "./SideSection";
import { Button, Chip } from "@/packages/brand/react/controls";
import { Dialog, DialogContent, DialogDescription, DialogTitle, useConfirm } from "@/packages/brand/react/Dialog";
import { EmptyState } from "@/packages/brand/react/feedback";
import { Field } from "@/packages/brand/react/Form";
import { FormActions } from "@/packages/brand/react/FormLayout";
import { Icon } from "@/packages/brand/react/icons";
import { Input } from "@/packages/brand/react/inputs";
import { InlineEdit } from "@/packages/brand/react/InlineEdit";
import { Alert } from "@/packages/brand/react/Notice";
import { Picker } from "@/packages/brand/react/Picker";
import { SortableList } from "@/packages/brand/react/SortableList";
import { StateMark } from "@/components/moments/StateMark";
import { ReleaseCard } from "@/components/review/ReleaseCard";
import { menuChanges } from "@/lib/pages/menu-diff";
import { MENU_WORDS } from "@/lib/pages/words";
import { waitingWords } from "@/lib/outward/words";
import "./pages.css";
import { PressButton } from "@/components/shell/answers";
import { run } from "./run";

type Item = { kind: "page"; pageId: string; label: string } | { kind: "link"; href: string; label: string };
type Row = Item & { id: string };

export interface MenuEditorProps {
  where: string;
  items: readonly Item[];
  live: readonly Item[];
  pages: ReadonlyArray<{ id: string; name: string; slug: string; isHome: boolean; live: boolean; path: string }>;
  fingerprint: string;
  ask: { items: readonly Item[]; at: string; by: { name: string; agent: boolean } | null; note: string | null; fingerprint: string } | null;
  decide: boolean;
  save: (items: Item[]) => Promise<ActionState>;
  publish: (fingerprint: string) => Promise<ActionState>;
  takeOff: () => Promise<ActionState>;
  release: (fingerprint: string) => Promise<ActionState>;
  sendBack: (prev: ActionState, form: FormData) => Promise<ActionState>;
}

const rowsOf = (items: readonly Item[]): Row[] => items.map((i, n) => ({ ...i, id: i.kind === "page" ? `page:${i.pageId}` : `link:${n}:${i.href}` }));
const plain = (rows: readonly Row[]): Item[] => rows.map((r) => (r.kind === "page" ? { kind: "page", pageId: r.pageId, label: r.label } : { kind: "link", href: r.href, label: r.label }));
/** Compared whatever order their keys came in: a stored list's keys are the database's order. */
const keyed = (i: Item) => (i.kind === "page" ? ["page", i.pageId, i.label] : ["link", i.href, i.label]);
const same = (a: readonly Item[], b: readonly Item[]) => JSON.stringify(a.map(keyed)) === JSON.stringify(b.map(keyed));

function AddLink({ onAdd, disabled }: { onAdd: (item: Item) => void; disabled: boolean }) {
  const [open, setOpen] = useState(false);
  const [label, setLabel] = useState("");
  const [href, setHref] = useState("https://");
  const bad = !/^https:\/\/[^\s"'<>]+\.[^\s"'<>]+$/i.test(href.trim());
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <Button type="button" variant="secondary" disabled={disabled} onClick={() => setOpen(true)}>
        <Icon name="link" />
        {MENU_WORDS.addLink}
      </Button>
      <DialogContent size="sm" closeLabel="Close">
        <DialogTitle>{MENU_WORDS.addLink}</DialogTitle>
        <DialogDescription>A link to somewhere outside these pages: your shop, your booking page.</DialogDescription>
        <div className="growth-stack growth-dialog-body">
          <Field label="Label" required hint="What a visitor reads in the menu.">
            <Input value={label} maxLength={60} onValueChange={setLabel} />
          </Field>
          <Field label="Address" required hint="An https address." error={href.trim() !== "https://" && bad ? "Give a whole https address." : undefined}>
            <Input value={href} inputMode="url" onValueChange={setHref} />
          </Field>
          <FormActions>
            <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button
              type="button"
              variant="primary"
              disabled={!label.trim() || bad}
              onClick={() => {
                onAdd({ kind: "link", href: href.trim(), label: label.trim() });
                setLabel("");
                setHref("https://");
                setOpen(false);
              }}
            >
              Add it
            </Button>
          </FormActions>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** Save keeps the draft; Publish makes it live. A tool's ask waits on top. */
export function MenuEditor(props: MenuEditorProps) {
  const confirm = useConfirm();
  const [rows, setRows] = useState<Row[]>(() => rowsOf(props.items));
  const [busy, setBusy] = useState(false);
  const [publishOpen, setPublishOpen] = useState(false);
  const items = plain(rows);
  const dirty = !same(items, props.items);
  const byId = useMemo(() => new Map(props.pages.map((p) => [p.id, p])), [props.pages]);
  const full = rows.length >= 12;
  const state = props.ask ? "waiting" : props.live.length ? (same(props.items, props.live) ? "live" : "changed") : "none";
  const changes = menuChanges(props.live, props.items);
  const set = (next: Row[]) => setRows(next);
  const free = props.pages.filter((p) => !rows.some((r) => r.kind === "page" && r.pageId === p.id));
  const saveDraft = async () => {
    setBusy(true);
    try {
      await run(() => props.save(items), "Not saved");
    } finally {
      setBusy(false);
    }
  };
  const takeOff = props.live.length ? (
    <Button type="button" variant="secondary" leading={<Icon name="eye-off" />} onClick={() => void confirm({ title: `${MENU_WORDS.takeOff}?`, message: MENU_WORDS.takeOffSure, confirmLabel: "Take it off", tone: "danger" }).then((ok) => (ok ? run(props.takeOff, "Still live") : undefined))}>
      {MENU_WORDS.takeOff}
    </Button>
  ) : (
    <span />
  );

  // An empty menu with nothing saved or live has nothing to save or publish.
  const idle = !dirty && rows.length === 0 && props.items.length === 0 && same(props.items, props.live);
  return (
    <div className={props.pages.length ? "growth-menu-grid" : "growth-stack"}>
      <div className="growth-stack">
        {props.ask ? (
          <ReleaseCard
            by={props.ask.by}
            at={props.ask.at}
            note={props.ask.note}
            asks="publish the menu"
            release={
              props.decide
                ? {
                    says: `This menu goes live on every page at ${props.where} with a menu block.`,
                    blocked: null,
                    release: { shape: "bare", act: () => props.release(props.ask!.fingerprint) },
                    failWords: "Not published",
                    sendBack: { shape: "form", act: props.sendBack, fields: {} },
                    reasonMax: 300,
                    stays: "Nothing changes on your pages.",
                  }
                : null
            }
          >
                <ol className="growth-page-list">
                  {props.ask.items.map((i, n) => (
                    <li key={n}>
                      {i.label} <span className="growth-muted">{i.kind === "page" ? (byId.get(i.pageId)?.path ?? "") : i.href}</span>
                    </li>
                  ))}
                </ol>
                {menuChanges(props.live, props.ask.items).length ? (
                  <p className="growth-muted growth-menu-changes">Against the live menu: {menuChanges(props.live, props.ask.items).join("; ")}.</p>
                ) : null}
          </ReleaseCard>
        ) : null}
        <section className="growth-stack growth-menu-section" aria-label="The menu">
          <SectionHead
            title="The menu"
            as="h2"
            aside="Pages not live are left out of it."
            actions={<StateMark state={state === "waiting" ? "waiting" : state === "live" ? "live" : state === "changed" ? "partly" : "draft"} label={state === "waiting" ? waitingWords(props.decide) : MENU_WORDS.states[state]} />}
          />
            <div className="growth-stack">
              {rows.length === 0 ? (
                <EmptyState bare headingLevel={3} title={MENU_WORDS.empty.title} hint={props.pages.length ? MENU_WORDS.empty.hint : MENU_WORDS.noPages} />
              ) : (
                <SortableList
                  label="The menu's items, in order"
                  items={rows}
                  onReorder={set}
                  renderItem={(row, n) => (
                    <div className="growth-menu-item">
                      <InlineEdit
                        className="growth-menu-item-label"
                        label={`Item ${n + 1}'s label`}
                        value={row.label}
                        validate={(label) => (!label.trim() ? "Give it a label." : label.length > 60 ? "60 characters at most." : undefined)}
                        onSave={(label) => set(rows.map((r) => (r.id === row.id ? { ...r, label: label.trim() } : r)))}
                      />
                      <span className="growth-menu-item-to">
                        <span className="growth-muted growth-menu-item-path">{row.kind === "page" ? (byId.get(row.pageId)?.path ?? "A page no longer here") : row.href.replace(/^https:\/\//, "")}</span>
                        {row.kind === "page" && !byId.get(row.pageId)?.live ? (
                          <Chip size="sm" tone="warning">
                            {MENU_WORDS.notLive}
                          </Chip>
                        ) : null}
                      </span>
                      <Button type="button" size="sm" variant="ghost" aria-label={`Take ${row.label || `item ${n + 1}`} out`} onClick={() => set(rows.filter((r) => r.id !== row.id))}>
                        <Icon name="x" />
                      </Button>
                    </div>
                  )}
                />
              )}
              <div className="growth-actions">
                <Picker
                  aria-label={MENU_WORDS.addPage}
                  value=""
                  placeholder={MENU_WORDS.addPage}
                  disabled={full || free.length === 0}
                  onValueChange={(id) => {
                    const p = byId.get(id);
                    if (p) set([...rows, ...rowsOf([{ kind: "page", pageId: p.id, label: p.name.slice(0, 60) }]).map((r) => ({ ...r, id: `page:${p.id}` }))]);
                  }}
                  options={free.map((p) => ({ value: p.id, label: p.name, hint: p.live ? p.path : `${p.path}, not live` }))}
                />
                <AddLink disabled={full} onAdd={(item) => set([...rows, { ...item, id: `link:${Date.now()}:${item.kind === "link" ? item.href : ""}` } as Row])} />
              </div>
              {dirty ? <p className="growth-muted growth-menu-changes">Save the draft before you publish it.</p> : props.ask && !idle ? <p className="growth-muted growth-menu-changes">The menu waiting above is decided first: Publish the menu opens again once it is released or sent back.</p> : null}
              {idle ? null : (
              <FormActions className="growth-actions-split">
                {takeOff}
                <span className="growth-actions">
                <Button type="button" variant="secondary" disabled={!dirty} loading={busy} loadingLabel="Saving…" onClick={() => void saveDraft()}>
                  Save
                </Button>
                <Dialog open={publishOpen} onOpenChange={setPublishOpen}>
                  <Button type="button" variant="primary" disabled={dirty || Boolean(props.ask) || same(props.items, props.live)} onClick={() => setPublishOpen(true)}>
                    <Icon name="globe" />
                    {MENU_WORDS.publish}
                  </Button>
                  <DialogContent size="md" closeLabel="Close">
                    <DialogTitle>{props.items.length ? "Publish the menu?" : "Take the menu off?"}</DialogTitle>
                    <DialogDescription>Every page at {props.where} with a menu block draws it at once.</DialogDescription>
                    <div className="growth-stack growth-dialog-body">
                      {rows.some((r) => r.kind === "page" && !byId.get(r.pageId)?.live) ? <Alert tone="info" title="Some pages are not live">They are left out of the menu until they are published.</Alert> : null}
                      <ul className="growth-page-list growth-muted">
                        {changes.map((c) => (
                          <li key={c}>{c}</li>
                        ))}
                      </ul>
                      <FormActions>
                        <Button type="button" variant="ghost" onClick={() => setPublishOpen(false)}>
                          Not yet
                        </Button>
                        <PressButton type="button" variant="primary" onPress={async () => {
                          if (await run(() => props.publish(props.fingerprint), "Not published")) setPublishOpen(false);
                        }}>
                          {MENU_WORDS.publish}
                        </PressButton>
                      </FormActions>
                    </div>
                  </DialogContent>
                </Dialog>
                </span>
              </FormActions>
              )}
            </div>
        </section>
      </div>
      {props.pages.length ? (
      <div className="growth-side">
      <SideSection title="Pages at this address">
            <ul className="growth-menu-pages" aria-label="Pages at this address">
              {props.pages.map((p) => (
                <li key={p.id}>
                  <span className="growth-stack-tight">
                    <span>
                      {p.name} {p.isHome ? <Chip size="sm">Home</Chip> : null}
                    </span>
                    <span className="growth-muted">{p.path}</span>
                  </span>
                  <StateMark state={p.live ? "live" : "draft"} label={p.live ? "Live" : "Not live"} />
                </li>
              ))}
            </ul>
      </SideSection>
      </div>
      ) : null}
    </div>
  );
}
