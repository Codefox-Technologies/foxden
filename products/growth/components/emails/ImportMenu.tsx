"use client";

import { useState } from "react";
import { Button } from "@/packages/brand/react/controls";
import { ConfirmDialog, Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/packages/brand/react/Dialog";
import { Field } from "@/packages/brand/react/Form";
import { Icon } from "@/packages/brand/react/icons";
import { Textarea } from "@/packages/brand/react/inputs";
import { Menu, MenuButton, MenuContent, MenuItem } from "@/packages/brand/react/Popover";
import { toast } from "@/packages/brand/react/Toaster";
import type { EmailDocument } from "@/lib/design/document";
import { HTML_LIMITS } from "@/lib/design/html";
import { MARKDOWN_LIMIT } from "@/lib/design/markdown";
import { addMarkdown, wholeHtmlEmail } from "@/lib/emails/import";
import { IMPORT_WORDS } from "@/lib/emails/words";

/**
 * Runs in the browser and changes only the document, so Undo takes it back and nothing is kept until
 * Save. A whole HTML email replaces the email's blocks, after a confirm that names how many go.
 */
export function ImportMenu({ doc, at, onChange, onSelect }: { doc: EmailDocument; at: () => number; onChange: (doc: EmailDocument) => void; onSelect: (id: string) => void }) {
  const [open, setOpen] = useState<"markdown" | "html" | null>(null);
  const [source, setSource] = useState("");
  const [whole, setWhole] = useState<ReturnType<typeof wholeHtmlEmail> | null>(null);
  const close = () => {
    setOpen(null);
    setSource("");
  };

  const add = () => {
    const done = addMarkdown(doc, source, at());
    if (done.added.length === 0) {
      toast(IMPORT_WORDS.nothing, { tone: "info", ...(done.notes.length ? { description: done.notes.join(" ") } : {}) });
      return;
    }
    onChange(done.doc);
    onSelect(done.added[0]!.id);
    toast(IMPORT_WORDS.added(done.added.length), { tone: "success", ...(done.notes.length ? { description: done.notes.join(" "), duration: 12_000 } : {}) });
    close();
  };

  const replace = (made: ReturnType<typeof wholeHtmlEmail>) => {
    onChange(made.doc);
    onSelect(made.block.id);
    toast(IMPORT_WORDS.htmlIn, { tone: "success", description: IMPORT_WORDS.footer, duration: 12_000 });
    setWhole(null);
    close();
  };
  const bringHtml = () => {
    const made = wholeHtmlEmail(doc, source);
    if (made.confirm) setWhole(made);
    else replace(made);
  };

  return (
    <>
      <Menu>
        <MenuButton label="Import" size="sm" />
        <MenuContent>
          <MenuItem onSelect={() => setOpen("markdown")}>
            <Icon name="file-text" /> Paste Markdown…
          </MenuItem>
          <MenuItem onSelect={() => setOpen("html")}>
            <Icon name="code" /> Paste a whole HTML email…
          </MenuItem>
        </MenuContent>
      </Menu>
      <Dialog open={open !== null} onOpenChange={(next) => (next ? null : close())}>
        <DialogContent size="md" closeLabel="Close">
          <DialogTitle>{open === "html" ? "Paste a whole HTML email" : "Paste Markdown"}</DialogTitle>
          <DialogDescription>{open === "html" ? IMPORT_WORDS.htmlAbout : IMPORT_WORDS.markdownAbout}</DialogDescription>
          <div className="growth-stack growth-dialog-body">
            <Field label={open === "html" ? "The email's HTML" : "Markdown"}>
              <Textarea mono value={source} rows={12} maxRows={20} autoGrow spellCheck={false} maxLength={open === "html" ? HTML_LIMITS.source : MARKDOWN_LIMIT} onValueChange={setSource} />
            </Field>
          </div>
          <DialogFooter>
            <Button type="button" variant="ghost" size="sm" onClick={close}>
              Cancel
            </Button>
            <Button type="button" variant="primary" size="sm" disabled={!source.trim()} onClick={open === "html" ? bringHtml : add}>
              {open === "html" ? "Bring it in" : "Add to the email"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={whole !== null}
        title="Replace the email?"
        message={whole?.confirm ?? ""}
        confirmLabel="Replace them"
        onConfirm={() => whole && replace(whole)}
        onCancel={() => setWhole(null)}
      />
    </>
  );
}
