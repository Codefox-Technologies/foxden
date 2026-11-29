"use client";

import { useEffect, useRef, useState } from "react";
import { EmptyState } from "@/packages/brand/react/feedback";
import { MenuItem } from "@/packages/brand/react/Popover";
import { TextIcon } from "@/components/icons";
import { LivePage, type LivePageProps } from "@/components/live/LivePage";
import { PageList } from "@/components/spaces/PageList";
import type { SpaceTreeNode } from "@/components/spaces/SpaceTree";
import { AddExistingPages } from "@/components/spaces/MoveWithin";

/** What "Add text" in a folder's "More actions" says to its body. */
const ADD_TEXT = "library:folder-add-text";

/** "Add text", in a folder's "More actions": its body (FolderView) starts the folder's own text in place. */
export function AddTextMenuItem() {
  return (
    <MenuItem onSelect={() => window.dispatchEvent(new Event(ADD_TEXT))}>
      <span className="fx-menu-icon">
        <TextIcon size={16} />
      </span>
      Add text
    </MenuItem>
  );
}

/**
 * A folder's page (`isFolder`, design §7.1): what it holds is its body, drawn as its space's table draws it
 * (ruling C: one card, its toolbar band, the dense table unfolding in place); a new page, a new folder and an
 * upload into it are the head's (the page view puts them there), and "Add text" is in its "More actions". It starts
 * the folder's own text in place, in
 * the live editor; once that text is saved the page is a doc that also holds pages, and lists them under its
 * text. Nothing is written until someone types.
 */
export function FolderView({ pageId, spaceId, space, title, nodes, canEdit, live, addable = [] }: {
  pageId: string;
  spaceId: string;
  /** Its space, which the toolbar's search reads. */
  space: { name: string; slug: string };
  title: string;
  nodes: SpaceTreeNode[];
  /** Add text: the edit right, on a page that is not in the trash. */
  canEdit: boolean;
  /** The live editor's props, when the person may start the folder's text. */
  live: LivePageProps | null;
  /** While it is empty, the space's pages that may be put in it ("Add existing pages"), for a person who may. */
  addable?: Array<{ id: string; label: string }>;
}) {
  const [writing, setWriting] = useState(false);
  const page = useRef<HTMLElement>(null);

  // The editor mounts once the collab service answers: the cursor goes to it then.
  useEffect(() => {
    const box = page.current;
    if (!writing || !box) return;
    const editor = () => box.querySelector<HTMLElement>('[role="textbox"][contenteditable="true"]');
    const found = editor();
    if (found) return void found.focus();
    const watch = new MutationObserver(() => {
      const el = editor();
      if (!el) return;
      el.focus();
      watch.disconnect();
    });
    watch.observe(box, { subtree: true, childList: true, attributes: true, attributeFilter: ["contenteditable"] });
    return () => watch.disconnect();
  }, [writing]);

  // "Add text" is the head's, in its "More actions" (AddTextMenuItem): the folder's body is its pages alone.
  useEffect(() => {
    if (!canEdit || !live) return;
    const start = () => setWriting(true);
    window.addEventListener(ADD_TEXT, start);
    return () => window.removeEventListener(ADD_TEXT, start);
  }, [canEdit, live]);

  const contents = nodes.length ? (
    // The space's card (den canon v9, 7.4): the toolbar band, then the table that owns the width.
    <PageList label={`Pages in ${title}`} place={title} space={space} nodes={nodes} storageKey={`library:space-open:${spaceId}`} />
  ) : (
    <EmptyState
      bare
      headingLevel={3}
      title="Nothing in this folder yet"
      hint={canEdit ? (addable.length ? "Make a new page, folder or file with the buttons above, or put pages you already have in it." : "Add the first page, folder or file with the buttons above.") : "Nobody has put anything here yet."}
      action={canEdit && addable.length ? <AddExistingPages folderId={pageId} folder={title} pages={addable} /> : undefined}
    />
  );

  return (
    <>
      {writing && live && (
        <section ref={page} aria-label="Page" className="lib-content-card lib-folder-text">
          <LivePage {...live} />
        </section>
      )}
      <section className={writing ? "lib-section" : "lib-folder-contents"} aria-labelledby="folder-inside">
        <h2 id="folder-inside" className={writing ? undefined : "fx-sr-only"}>Pages inside</h2>
        {contents}
      </section>
    </>
  );
}
