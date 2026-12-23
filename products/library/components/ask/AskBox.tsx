"use client";

import { useState, useSyncExternalStore, type Dispatch, type SetStateAction } from "react";
import { Dialog, DialogContent, DrawerHeader } from "@/packages/brand/react/Dialog";
import { Button } from "@/packages/brand/react/controls";
import { AskPanel, type Turn } from "./AskPanel";
import styles from "./ask.module.css";

const PHONE = "(max-width: 639px)";
const subscribe = (change: () => void) => {
  const query = window.matchMedia(PHONE);
  query.addEventListener("change", change);
  return () => query.removeEventListener("change", change);
};
const usePhone = () => useSyncExternalStore(subscribe, () => window.matchMedia(PHONE).matches, () => false);

export type AskSpace = { id: string; name: string };

/**
 * Whoever opens it holds the conversation (`turns`), so closing it loses nothing. A space Ask may not read
 * says so instead (`offWords`). `asked` is asked as it opens.
 */
export function AskDrawer({
  open,
  onClose,
  space,
  offWords,
  question,
  asked = false,
  turns,
  setTurns,
}: {
  open: boolean;
  onClose: () => void;
  space?: AskSpace | null;
  offWords?: string | null;
  question?: string;
  asked?: boolean;
  turns: Turn[];
  setTurns: Dispatch<SetStateAction<Turn[]>>;
}) {
  const phone = usePhone();
  const scope = space ? space.name : "every space you can open";
  return (
    <Dialog open={open} onClose={onClose}>
      {/* Its page links go where they say: the side panel would open behind this one, out of sight. */}
      <DialogContent variant={phone ? "dialog" : "drawer"} size="lg" className={styles.panel} data-preview-off>
        <DrawerHeader title={space ? `Ask ${space.name}` : "Ask"} subtitle={space ? `Answers from the pages you can open in ${space.name}` : "Answers from the pages you can open"} closeLabel="Close Ask" />
        {offWords ? (
          <div className={styles.body}>
            <p>{offWords}</p>
          </div>
        ) : (
          <AskPanel spaceId={space?.id ?? null} scopeName={scope} initial={question} asked={asked} turns={turns} setTurns={setTurns} />
        )}
      </DialogContent>
    </Dialog>
  );
}

export function AskBox({ space, offWords, question, asked, label = "Ask", size }: { space?: AskSpace | null; offWords?: string | null; question?: string; asked?: boolean; label?: string; size?: "sm" }) {
  const [open, setOpen] = useState(false);
  const [turns, setTurns] = useState<Turn[]>([]);
  return (
    <>
      <Button type="button" size={size} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)} title={space ? `Ask a question of ${space.name}` : "Ask a question of every space you can open"}>
        {label}
      </Button>
      <AskDrawer open={open} onClose={() => setOpen(false)} space={space} offWords={offWords} question={question} asked={asked} turns={turns} setTurns={setTurns} />
    </>
  );
}
