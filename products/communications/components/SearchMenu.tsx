"use client";
import {
  useEffect,
  useId,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent,
} from "react";

// The search box with a suggestion menu under it, as behaviour: the combobox
// ARIA, arrow keys that wrap, Enter to open, Escape that closes the menu then
// clears the box then leaves it, and a click outside that closes. The inbox's
// search and the knowledge register's search each carried this word for word;
// what they show in the menu stays theirs.
export function useSearchMenu({
  search,
  setSearch,
  count,
  visible,
  onChoose,
}: {
  search: string;
  setSearch: (value: string) => void;
  /** How many options the menu holds, in the order `optionProps(at)` numbers them. */
  count: number;
  /** Whether an open menu has anything to draw. */
  visible: boolean;
  onChoose: (at: number) => void;
}) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const listId = useId();
  const index = Math.min(active, Math.max(0, count - 1));
  const showing = open && visible;
  const optionId = (at: number) => `${listId}-${at}`;

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      if (!box.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onPointer);
    return () => document.removeEventListener("pointerdown", onPointer);
  }, [open]);

  function choose(at: number) {
    onChoose(at);
    setOpen(false);
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape") {
      if (showing) setOpen(false);
      else if (search) setSearch("");
      else event.currentTarget.blur();
      event.preventDefault();
      return;
    }
    if (!showing || !count) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const delta = event.key === "ArrowDown" ? 1 : -1;
      setActive((index + delta + count) % count);
    } else if (event.key === "Enter") {
      event.preventDefault();
      choose(index);
    }
  }

  return {
    box,
    listId,
    index,
    showing,
    inputProps: {
      role: "combobox" as const,
      "aria-expanded": showing,
      "aria-controls": listId,
      "aria-autocomplete": "list" as const,
      "aria-activedescendant": showing && count ? optionId(index) : undefined,
      autoComplete: "off",
      value: search,
      onFocus: () => setOpen(true),
      onChange: (event: ChangeEvent<HTMLInputElement>) => {
        setSearch(event.target.value);
        setActive(0);
        setOpen(true);
      },
      onKeyDown,
    },
    optionProps: (at: number) => ({
      id: optionId(at),
      role: "option" as const,
      "aria-selected": at === index,
      onMouseMove: () => at !== index && setActive(at),
      onMouseDown: (event: { preventDefault: () => void }) => event.preventDefault(),
      onClick: () => choose(at),
    }),
  };
}

// The caps are the suite's (`.fx-kbd` in packages/brand/css/ui.css), which
// Culpeo had its own `.palette-key` copy of.
export function SearchMenuFoot() {
  return (
    <p className="search-foot" aria-hidden="true">
      <kbd className="fx-kbd">↑</kbd>
      <kbd className="fx-kbd">↓</kbd> move
      <kbd className="fx-kbd">↵</kbd> open
      <kbd className="fx-kbd">esc</kbd> close
    </p>
  );
}
