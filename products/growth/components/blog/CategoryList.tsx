"use client";

import { useEffect, useState } from "react";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm, answerOf } from "@/components/shell/answers";
import { SubmitButton } from "@/packages/brand/react/ActionForm";
import { Switch } from "@/packages/brand/react/Choice";
import { Button, buttonClass } from "@/packages/brand/react/controls";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/packages/brand/react/Dialog";
import { Field } from "@/packages/brand/react/Form";
import { FormActions } from "@/packages/brand/react/FormLayout";
import { Icon } from "@/packages/brand/react/icons";
import { Input, Textarea } from "@/packages/brand/react/inputs";
import { Accordion } from "@/packages/brand/react/Navigation";
import { RowActions } from "@/packages/brand/react/RowActions";
import { SortableList } from "@/packages/brand/react/SortableList";
import { toast } from "@/packages/brand/react/Toaster";
import { BLOG_LIMITS } from "@/lib/blog/words";
import "./blog.css";

type Run = (prev: ActionState, form: FormData) => Promise<ActionState>;

export interface CategoryCard {
  id: string;
  name: string;
  slug: string;
  description: string;
  inMenu: boolean;
  livePosts: number;
}

export interface CategoryActions {
  create: Run;
  update: (id: string, prev: ActionState, form: FormData) => Promise<ActionState>;
  menu: (id: string, inMenu: boolean) => Promise<ActionState>;
  move: (ids: string[]) => Promise<ActionState>;
  archive: (id: string) => Promise<ActionState>;
  restore: (id: string) => Promise<ActionState>;
}

const posts = (n: number) => (n === 0 ? "No live posts" : n === 1 ? "1 live post" : `${n} live posts`);

export function NewCategory({ create, label = "New category", primary = true }: { create: Run; label?: string; primary?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <Button type="button" variant={primary ? "primary" : "secondary"} onClick={() => setOpen(true)}>
        <Icon name="plus" />
        {label}
      </Button>
      <DialogContent size="sm" closeLabel="Close">
        <DialogTitle>New category</DialogTitle>
        <DialogDescription>A group of posts with a page of its own. It shows nowhere until a live post is in it.</DialogDescription>
        <div className="growth-dialog-body">
          <ActionForm
            action={create}
            closeDialogOnSuccess
            onSuccess={(state) => toast(state.notice ?? "Made.", { tone: "success" })}
            className="growth-blog-new"
            footer={
              <FormActions>
                <SubmitButton className={buttonClass({ variant: "primary" })} pendingLabel="Making it…">
                  Make the category
                </SubmitButton>
              </FormActions>
            }
          >
            <Field label="Name" required>
              <Input name="name" maxLength={BLOG_LIMITS.categoryName} placeholder="Warehouse tips" data-autofocus="" />
            </Field>
            <Field label="Line for its page" optional hint="Under the category's name on its page, and in search results.">
              <Textarea name="description" rows={2} maxLength={BLOG_LIMITS.categoryDescription} />
            </Field>
            <Switch name="inMenu" label="Show it in the blog's menu" description={`At most ${BLOG_LIMITS.menu} show there.`} />
          </ActionForm>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** The address is fixed while live posts are listed under it. */
function RenameCategory({ category, update, open, onOpenChange }: { category: CategoryCard; update: Run; open: boolean; onOpenChange: (open: boolean) => void }) {
  const fixed = category.livePosts > 0;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="sm" closeLabel="Close">
        <DialogTitle>Rename {category.name}</DialogTitle>
        <DialogDescription>Posts keep their category; its page and the menu show the new name.</DialogDescription>
        <div className="growth-dialog-body">
          <ActionForm
            action={update}
            closeDialogOnSuccess
            onSuccess={(state) => toast(state.notice ?? "Saved.", { tone: "success" })}
            className="growth-blog-new"
            footer={
              <FormActions>
                <SubmitButton className={buttonClass({ variant: "primary" })} pendingLabel="Saving…">
                  Save
                </SubmitButton>
              </FormActions>
            }
          >
            <Field label="Name" required>
              <Input name="name" defaultValue={category.name} maxLength={BLOG_LIMITS.categoryName} data-autofocus="" />
            </Field>
            <Field
              label="Address"
              hint={fixed ? "Live posts are listed at this address, so it stays while they are." : "Its page's own part of the address: lower-case letters, digits and hyphens."}
            >
              {fixed ? <Input value={category.slug} readOnly disabled /> : <Input name="slug" defaultValue={category.slug} maxLength={60} spellCheck={false} />}
            </Field>
            <Field label="Line for its page" optional>
              <Textarea name="description" defaultValue={category.description} rows={2} maxLength={BLOG_LIMITS.categoryDescription} />
            </Field>
          </ActionForm>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function CategoryList({ categories, archived, actions }: { categories: readonly CategoryCard[]; archived: readonly CategoryCard[]; actions: CategoryActions }) {
  const [items, setItems] = useState(() => categories.map((c) => ({ ...c, label: c.name })));
  const [renaming, setRenaming] = useState<CategoryCard | null>(null);
  useEffect(() => setItems(categories.map((c) => ({ ...c, label: c.name }))), [categories]);

  const reorder = async (next: typeof items) => {
    const before = items;
    setItems(next);
    const done = await answerOf(actions.move(next.map((c) => c.id)));
    if (done.error) {
      setItems(before);
      toast("The order is not saved", {
        tone: "danger",
        description: done.error,
      });
    } else toast("The new order is saved.", { tone: "success" });
  };
  const menu = async (c: CategoryCard, on: boolean) => {
    setItems((list) => list.map((x) => (x.id === c.id ? { ...x, inMenu: on } : x)));
    const done = await answerOf(actions.menu(c.id, on));
    if (done.error) {
      setItems((list) => list.map((x) => (x.id === c.id ? { ...x, inMenu: !on } : x)));
      toast(c.name, { tone: "danger", description: done.error });
    } else toast(on ? `${c.name} is in the menu.` : `${c.name} is out of the menu.`, { tone: "success" });
  };

  return (
    <div className="growth-blog-categories">
      {items.length === 0 ? <p className="growth-blog-note">Every category is archived. Bring one back below, or make a new one.</p> : null}
      <SortableList
        label="Categories, in the menu's order"
        items={items}
        onReorder={(next) => void reorder(next)}
        renderItem={(c) => (
          <div className="growth-blog-category">
            <div className="growth-blog-category-words">
              <span className="growth-blog-category-name">{c.name}</span>
              <span className="growth-blog-category-meta">
                <span className="growth-blog-slug">/category/{c.slug}</span>
                {c.description ? <span>{c.description}</span> : null}
              </span>
            </div>
            <span className="growth-blog-category-count">{posts(c.livePosts)}</span>
            <Switch label="In the menu" checked={c.inMenu} onCheckedChange={(on) => void menu(c, on)} size="sm" />
            <RowActions
              label={`Actions for ${c.name}`}
              actions={[
                {
                  label: "Rename",
                  icon: <Icon name="pen-line" />,
                  run: () => setRenaming(c),
                },
                {
                  label: "Archive",
                  icon: <Icon name="archive" />,
                  run: () => actions.archive(c.id),
                  done: `${c.name} is archived.`,
                  tone: "danger",
                  confirm: {
                    title: `Archive ${c.name}?`,
                    message: c.livePosts
                      ? "It leaves the menu and its page. Its live posts stay live, without it."
                      : "It leaves the menu, and waits under Archived, where you can bring it back.",
                    confirmLabel: "Archive",
                  },
                },
              ]}
            />
          </div>
        )}
      />
      {archived.length ? (
        <Accordion
          items={[
            {
              value: "archived",
              title: `Archived (${archived.length})`,
              content: (
                <ul className="growth-blog-archived-list">
                  {archived.map((c) => (
                    <li key={c.id}>
                      <span>
                        <b>{c.name}</b> <span className="growth-blog-slug">/category/{c.slug}</span>
                      </span>
                      <RowActions
                        label={`Actions for ${c.name}`}
                        actions={[
                          {
                            label: "Bring it back",
                            icon: <Icon name="archive-restore" />,
                            run: () => actions.restore(c.id),
                            done: `${c.name} is back.`,
                          },
                        ]}
                      />
                    </li>
                  ))}
                </ul>
              ),
            },
          ]}
        />
      ) : null}
      {renaming ? <RenameCategory category={renaming} update={actions.update.bind(null, renaming.id)} open onOpenChange={(open) => !open && setRenaming(null)} /> : null}
    </div>
  );
}
