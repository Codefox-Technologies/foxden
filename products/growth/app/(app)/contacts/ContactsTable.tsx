"use client";

import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { answerOf } from "@/components/shell/answers";
import { RadioCards } from "@/packages/brand/react/Choice";
import { Button, Select } from "@/packages/brand/react/controls";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/packages/brand/react/Dialog";
import { Field } from "@/packages/brand/react/Form";
import { Icon } from "@/packages/brand/react/icons";
import { Input, Textarea } from "@/packages/brand/react/inputs";
import { BulkBar, BulkSelectionProvider, useBulkSelect } from "@/packages/brand/react/Selection";
import { Table } from "@/packages/brand/react/Table";
import { toast, toastError } from "@/packages/brand/react/Toaster";
import { figure } from "@/lib/audience/words";

type Done = { error?: string; changed?: number; unchanged?: number; note?: string | null };
type MatchingDone = Done & { state?: "done" | "running"; matched?: number };
type Mode = "tag" | "untag" | "subscribe" | "unsubscribe";

const TITLES: Record<Mode, string> = {
  tag: "Tag",
  untag: "Take a tag off",
  subscribe: "Subscribe to a topic",
  unsubscribe: "Unsubscribe from a topic",
};

const words = (n: number) => `${figure(n)} ${n === 1 ? "contact" : "contacts"}`;

const DONE_WORDS: Record<Mode | "archive" | "restore", string> = {
  tag: "tagged",
  untag: "had a tag taken off",
  subscribe: "subscribed",
  unsubscribe: "unsubscribed",
  archive: "archived",
  restore: "restored",
};
const DOING_WORDS: Record<Mode | "archive" | "restore", string> = {
  tag: "Tagging",
  untag: "Taking a tag off",
  subscribe: "Subscribing",
  unsubscribe: "Unsubscribing",
  archive: "Archiving",
  restore: "Restoring",
};

/** Picking or unpicking a row goes back from "Select all N that match" to the rows picked. */
export function ContactsTable({
  ids,
  topics,
  archived,
  toolbar,
  footer,
  tag,
  subscription,
  archive,
  matching,
  children,
}: {
  ids: string[];
  topics: Array<{ id: string; name: string }>;
  archived: boolean;
  toolbar: ReactNode;
  footer?: ReactNode;
  tag: (ids: string[], tags: string, untag: boolean) => Promise<Done>;
  subscription: (ids: string[], topicId: string, to: "subscribed" | "unsubscribed", basis: "consent" | "customer", note: string) => Promise<Done>;
  archive: (ids: string[], restore: boolean) => Promise<Done>;
  matching: { total: number; params: Record<string, string>; change: (params: Record<string, string>, change: { kind: string; tags?: string; topicId?: string; basis?: string; note?: string }) => Promise<MatchingDone> };
  children: ReactNode;
}) {
  const selection = useBulkSelect(ids);
  const router = useRouter();
  const [mode, setMode] = useState<Mode | null>(null);
  const [busy, setBusy] = useState(false);
  // "Select all that match": only while every row of the page is still picked.
  const [everyone, setEveryone] = useState(false);
  const pageAll = selection.count > 0 && selection.count === selection.total;
  useEffect(() => {
    if (!pageAll) setEveryone(false);
  }, [pageAll]);
  const all = everyone && pageAll;
  const picked = all ? matching.total : selection.count;

  async function settle(run: Promise<Done>, said: (n: number, done: Done) => string) {
    const done = await answerOf(run);
    if (done.error) {
      toastError("That did not work", done.error);
      return false;
    }
    toast(said(done.changed ?? 0, done), { tone: "success", description: done.note ?? undefined });
    selection.clear();
    router.refresh();
    return true;
  }

  async function settleAll(kind: Mode | "archive" | "restore", extra: { tags?: string; topicId?: string; basis?: string; note?: string } = {}) {
    const done = await answerOf(matching.change(matching.params, { kind, ...extra }));
    if (done.error) {
      toastError("That did not work", done.error);
      return false;
    }
    if (done.state === "running") {
      toast(`${DOING_WORDS[kind]} ${words(done.matched ?? matching.total)}`, { tone: "info", description: "It goes on in the background: Contacts shows how far it has got, and the bell says when it is done." });
    } else {
      toast(`${words(done.changed ?? 0)} ${DONE_WORDS[kind]}`, { tone: "success", description: done.note ?? undefined });
    }
    setEveryone(false);
    selection.clear();
    router.refresh();
    return true;
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!mode) return;
    const form = new FormData(event.currentTarget);
    const picked = [...selection.picked];
    setBusy(true);
    try {
      if (all) {
        const ok = await settleAll(mode, {
          tags: mode === "tag" || mode === "untag" ? String(form.get("tags") ?? "") : undefined,
          topicId: mode === "subscribe" || mode === "unsubscribe" ? String(form.get("topic") ?? "") : undefined,
          basis: mode === "subscribe" ? (form.get("basis") === "customer" ? "customer" : "consent") : undefined,
          note: mode === "subscribe" ? String(form.get("note") ?? "") : undefined,
        });
        if (ok) setMode(null);
        return;
      }
      const ok =
        mode === "tag" || mode === "untag"
          ? await settle(tag(picked, String(form.get("tags") ?? ""), mode === "untag"), (n) => (mode === "tag" ? `${words(n)} tagged` : `Tag taken off ${words(n)}`))
          : await settle(
              subscription(picked, String(form.get("topic") ?? ""), mode === "subscribe" ? "subscribed" : "unsubscribed", form.get("basis") === "customer" ? "customer" : "consent", String(form.get("note") ?? "")),
              (n, done) => (mode === "subscribe" ? `${words(n)} subscribed` : `${words(n)} unsubscribed`) + (done.unchanged ? `; ${done.unchanged} already were` : ""),
            );
      if (ok) setMode(null);
    } finally {
      setBusy(false);
    }
  }

  return (
    <BulkSelectionProvider selection={selection}>
      <Table
        caption="Contacts"
        className="growth-fit"
        stack="line"
        layout="fixed"
        toolbar={
          selection.count ? (
            <BulkBar
              count={picked}
              total={all ? matching.total : selection.total}
              onClear={() => {
                setEveryone(false);
                selection.clear();
              }}
              note={
                all ? (
                  <span className="growth-chips">
                    <span>Every contact this filter matches.</span>
                    <Button size="sm" variant="ghost" onClick={() => setEveryone(false)}>
                      Only this page
                    </Button>
                  </span>
                ) : pageAll && matching.total > selection.total ? (
                  <Button size="sm" variant="ghost" onClick={() => setEveryone(true)}>
                    Select all {figure(matching.total)} that match
                  </Button>
                ) : !pageAll ? (
                  // The header's box is not drawn on a phone, where the table stacks: the bar offers the page instead.
                  <Button size="sm" variant="ghost" onClick={() => selection.toggleAll()}>
                    Select all {figure(selection.total)} on this page
                  </Button>
                ) : undefined
              }
              actions={[
                { label: "Tag", icon: <Icon name="tag" />, onAction: () => setMode("tag") },
                { label: "Take a tag off", icon: <Icon name="tags" />, onAction: () => setMode("untag") },
                { label: "Subscribe", icon: <Icon name="mail" />, disabled: topics.length === 0, onAction: () => setMode("subscribe") },
                { label: "Unsubscribe", icon: <Icon name="bell-off" />, disabled: topics.length === 0, onAction: () => setMode("unsubscribe") },
                archived
                  ? {
                      label: "Restore",
                      icon: <Icon name="archive-restore" />,
                      onAction: () => void (all ? settleAll("restore") : settle(archive([...selection.picked], true), (n) => `${words(n)} restored`)),
                    }
                  : {
                      label: "Archive",
                      icon: <Icon name="archive" />,
                      destructive: true,
                      confirm: {
                        title: `Archive ${words(picked)}?`,
                        message: "They leave the list and are never mailed while archived. Their consent record stays, and Restore brings them back.",
                        confirmLabel: "Archive",
                      },
                      onAction: async () => {
                        if (all) await settleAll("archive");
                        else await settle(archive([...selection.picked], false), (n) => `${words(n)} archived`);
                      },
                    },
              ]}
            />
          ) : (
            toolbar
          )
        }
        footer={footer}
      >
        {children}
      </Table>
      <Dialog open={mode !== null} onOpenChange={(open) => !open && setMode(null)}>
        <DialogContent size="sm" closeLabel="Close">
          {mode ? (
            <form onSubmit={submit} className="growth-stack">
              <DialogTitle>{TITLES[mode]}</DialogTitle>
              <DialogDescription>{all ? `Every contact this filter matches: ${words(matching.total)}.` : `${words(selection.count)} picked.`}</DialogDescription>
              {mode === "tag" || mode === "untag" ? (
                <Field label="Tags" hint="Separate several with commas." required>
                  <Input name="tags" required autoComplete="off" />
                </Field>
              ) : (
                <Field label="Topic" required>
                  <Select name="topic" required defaultValue={topics[0]?.id}>
                    {topics.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                      </option>
                    ))}
                  </Select>
                </Field>
              )}
              {mode === "subscribe" ? (
                <>
                  <RadioCards
                    legend="Why may they be mailed?"
                    name="basis"
                    defaultValue="consent"
                    options={[
                      { value: "consent", label: "They asked to hear from us" },
                      { value: "customer", label: "They are existing customers", description: "Mailed only on topics that reach customers, and they can unsubscribe at any time." },
                    ]}
                  />
                  <Field label="How did they agree?" hint="Kept in each contact's consent history.">
                    <Textarea name="note" rows={2} maxLength={500} />
                  </Field>
                </>
              ) : null}
              <DialogFooter>
                <Button type="button" variant="secondary" onClick={() => setMode(null)}>
                  Cancel
                </Button>
                <Button type="submit" variant="primary" loading={busy}>
                  {TITLES[mode]}
                </Button>
              </DialogFooter>
            </form>
          ) : null}
        </DialogContent>
      </Dialog>
    </BulkSelectionProvider>
  );
}
