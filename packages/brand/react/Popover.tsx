"use client";

import {
  Children,
  isValidElement,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type FocusEvent,
  type KeyboardEvent,
  type MouseEvent,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from "react";
import { cx } from "./cx";
import { Icon } from "./icons";
import { onFormReset } from "./form-reset";
import { logicalPlacement, menuChoiceDefault, menuTypeahead, place, rove, type Align, type Side, type MenuChoiceValue } from "./overlay";
import { logicalKey } from "./locale-defaults";
import { readingDirection } from "./locale";
import { slot, slotOrButton } from "./slot";
import { useOpenState } from "./open-state";
import { useKeydown } from "./use-keydown";
import { inBox, inGrace, type Point } from "./pointer-grace";
import type { ControlSize } from "./vocabulary";

/**
 * The suite's floating layer: Popover, Menu and Tooltip, wearing `css/ui.css`'s
 * `fx-popover`, `fx-menu*` and `fx-tooltip`.
 *
 * HTML popovers in the top layer, so no portal and no z-index or
 * `overflow: hidden` ancestor clips them. "Manual" rather than "auto" so the
 * dismissal rules are ours in every engine: auto's light dismiss would close
 * on the trigger's own press, and the click would open it again.
 *
 * The Menu keeps Radix's behaviour (Pampas wrote against its shape). Its
 * `role="menu"` is what `keys.ts`'s `inPopover()` reads to keep bare-key
 * shortcuts out of it.
 */

type FloatState = {
  open: boolean;
  setOpen: (open: boolean) => void;
  triggerRef: RefObject<HTMLElement | null>;
  contentId: string;
  choice: (key: string, fallback: MenuChoiceValue) => MenuChoiceValue;
  setChoice: (key: string, value: MenuChoiceValue) => void;
  resetChoice: (key: string) => void;
  /** Closes the whole menu, from a submenu's item as from the menu's own. */
  closeAll: () => void;
  /** Present inside a MenuSub: the pointer's way between its row and its panel. */
  sub?: SubIntent;
};

type SubIntent = {
  enterTrigger: () => void;
  leaveTrigger: (event: PointerEvent | { clientX: number; clientY: number }) => void;
  enterPanel: () => void;
  leavePanel: () => void;
};

const FloatContext = createContext<FloatState | null>(null);

function useFloat(part: string): FloatState {
  const state = useContext(FloatContext);
  if (!state) throw new Error(`<${part}> must be inside its <Popover> or <Menu>`);
  return state;
}

function Root({
  anchorRef,
  children,
  ...state
}: {
  /** Controlled visibility of the floating panel. */
  open?: boolean;
  /** Initial visibility when uncontrolled; defaults to closed. */
  defaultOpen?: boolean;
  /** Called with the requested panel visibility. */
  onOpenChange?: (open: boolean) => void;
  /** Anchor to an element the popover does not own (no trigger inside it). */
  anchorRef?: RefObject<HTMLElement | null>;
  /** Trigger and content parts sharing this floating-layer state. */
  children: ReactNode;
}) {
  const [open, setOpen] = useOpenState(state);
  const ownTrigger = useRef<HTMLElement | null>(null);
  const triggerRef = anchorRef ?? ownTrigger;
  const contentId = useId();
  // Choices belong to the root, which outlives its floating panel. Reopening
  // an uncontrolled menu must not discard the value the user just picked.
  const [choices, setChoices] = useState<ReadonlyMap<string, MenuChoiceValue>>(() => new Map());
  const defaults = useRef(new Map<string, MenuChoiceValue>());
  const choice = useCallback((key: string, fallback: MenuChoiceValue) => {
    const initial = menuChoiceDefault(defaults.current, key, fallback);
    return choices.has(key) ? choices.get(key) : initial;
  }, [choices]);
  const setChoice = useCallback((key: string, value: MenuChoiceValue) => {
    setChoices(previous => new Map(previous).set(key, value));
  }, []);
  const resetChoice = useCallback((key: string) => {
    setChoices(previous => new Map(previous).set(key, defaults.current.get(key)));
  }, []);
  const closeAll = useCallback(() => setOpen(false), [setOpen]);
  const value = useMemo(() => ({ open, setOpen, triggerRef, contentId, choice, setChoice, resetChoice, closeAll }), [open, setOpen, triggerRef, contentId, choice, setChoice, resetChoice, closeAll]);
  return <FloatContext.Provider value={value}>{children}</FloatContext.Provider>;
}

/** Shared state root for a trigger and its non-modal floating content. */
export const Popover = Root;
/** Shared state root for a menu, retaining uncontrolled choices between openings. */
export const Menu = Root;

type TriggerProps = ComponentProps<"button"> & {
  /** Applies trigger behaviour to the single child instead of creating a button. */
  asChild?: boolean
};

function Trigger({ popup, asChild, children, onClick, onKeyDown, ref, ...props }: TriggerProps & { popup: "dialog" | "menu" }) {
  const { open, setOpen, triggerRef, contentId } = useFloat(popup === "menu" ? "MenuTrigger" : "PopoverTrigger");
  useImperativeHandle(ref, () => triggerRef.current as HTMLButtonElement);
  const ours = {
    ...props,
    "aria-haspopup": popup,
    "aria-expanded": open,
    "aria-controls": open ? contentId : undefined,
    onClick: (event: MouseEvent<HTMLButtonElement>) => {
      onClick?.(event);
      if (!event.defaultPrevented) setOpen(!open);
    },
    onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => {
      onKeyDown?.(event);
      if (event.defaultPrevented || popup !== "menu") return;
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        opening.set(contentId, event.key === "ArrowUp" ? "last" : "first");
        setOpen(true);
      }
    },
  };
  return slotOrButton(asChild, children, { ...ours, ref: triggerRef });
}

/** Which end a menu opened from the keyboard lands on, keyed by content id. A submenu the
 * pointer opened takes no focus ("none"): the keyboard is still where it was. */
const opening = new Map<string, "first" | "last" | "none">();

/** Button or slotted child that toggles its enclosing popover. */
export function PopoverTrigger(props: TriggerProps) {
  return <Trigger popup="dialog" {...props} />;
}

/** Menu trigger supporting click and arrow-key opening with the appropriate focus landing. */
export function MenuTrigger(props: TriggerProps) {
  return <Trigger popup="menu" {...props} />;
}

type Placement = {
  /** Preferred side of the anchor; defaults to bottom and may flip to fit. */
  side?: Side;
  /** Alignment along the anchor edge; defaults to start. */
  align?: Align;
  /** Gap from the anchor in CSS pixels; defaults to 6. */
  sideOffset?: number
};

/** Top layer on mount, positioned against `anchor`, following scroll and resize. */
function useFloating(panel: RefObject<HTMLElement | null>, anchor: RefObject<HTMLElement | null>, { side = "bottom", align = "start", sideOffset = 6 }: Placement, enabled = true) {
  useLayoutEffect(() => {
    const node = panel.current;
    if (!node) return;
    if (!enabled) {
      if (typeof node.hidePopover === "function" && node.matches(":popover-open")) node.hidePopover();
      return;
    }
    if (typeof node.showPopover === "function" && !node.matches(":popover-open")) node.showPopover();
    const position = () => {
      const target = anchor.current;
      if (!target) return;
      // Read on every move, so a panel follows the direction its trigger is laid out in.
      const placement = logicalPlacement(side, align, readingDirection(target));
      // The panel's layout size, not its box: it opens from scale(0.97), and a
      // measure taken mid-entrance let a full-width panel overhang the edge.
      const size = { width: node.offsetWidth, height: node.offsetHeight };
      const spot = place(target.getBoundingClientRect(), size, { width: window.innerWidth, height: window.innerHeight }, { ...placement, offset: sideOffset });
      node.style.top = `${spot.top}px`;
      node.style.left = `${spot.left}px`;
      node.dataset.side = spot.side;
      node.dataset.align = placement.align;
    };
    position();
    window.addEventListener("resize", position);
    window.addEventListener("scroll", position, true);
    // A panel whose content settles after it opens (a menu whose choices load,
    // a font swap) changes height; placed above its trigger, it would then
    // hang off the bottom of the screen. Place it again whenever it resizes.
    const resized = typeof ResizeObserver === "function" ? new ResizeObserver(position) : null;
    resized?.observe(node);
    return () => {
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", position, true);
      resized?.disconnect();
    };
  }, [panel, anchor, side, align, sideOffset, enabled]);
}

/** Close on a press outside the panel and its trigger. */
function useOutsidePress(panel: RefObject<HTMLElement | null>, { triggerRef, setOpen }: FloatState, enabled = true) {
  useEffect(() => {
    if (!enabled) return;
    const onPress = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target || panel.current?.contains(target) || triggerRef.current?.contains(target)) return;
      setOpen(false);
    };
    document.addEventListener("pointerdown", onPress, true);
    return () => document.removeEventListener("pointerdown", onPress, true);
  }, [panel, triggerRef, setOpen, enabled]);
}

type ContentProps = ComponentProps<"div"> & Placement & {
  /** Choice children are retained automatically. Set this when a custom
   * component hides them from MenuContent, including named form controls. */
  keepMounted?: boolean;
};

function hasMenuChoice(children: ReactNode): boolean {
  return Children.toArray(children).some(child => isValidElement<{ children?: ReactNode }>(child) &&
    (child.type === MenuRadioGroup || child.type === MenuCheckboxItem || hasMenuChoice(child.props.children)));
}

/** How long a closed panel stays drawn: its exit (two-thirds of `--fx-motion`) plus slack. */
const EXIT_MS = 150;

function Content({ kind, side, align, sideOffset, className, onKeyDown, children, keepMounted, ...props }: ContentProps & { kind: "popover" | "menu" }) {
  const state = useFloat(kind === "menu" ? "MenuContent" : "PopoverContent");
  // A closed panel is kept a moment, marked leaving, so it fades back into its
  // trigger instead of vanishing. Reopened meanwhile, it remounts fresh (a new
  // key), so the entrance and the focus landing run again.
  const [drawn, setDrawn] = useState(state.open);
  const [leaving, setLeaving] = useState(false);
  const [mount, setMount] = useState(0);
  if (state.open && (!drawn || leaving)) {
    setDrawn(true);
    if (leaving) setMount((n) => n + 1);
    setLeaving(false);
  } else if (!state.open && drawn && !leaving) {
    setLeaving(true);
  }
  useEffect(() => {
    if (!leaving) return;
    const timer = setTimeout(() => {
      setDrawn(false);
      setLeaving(false);
    }, EXIT_MS);
    return () => clearTimeout(timer);
  }, [leaving]);
  const retain = keepMounted ?? (kind === "menu" && hasMenuChoice(children));
  if (!drawn && !retain) return null;
  return (
    <Panel key={mount} hidden={!drawn || undefined} kind={kind} state={state} leaving={leaving} placement={{ side, align, sideOffset }} className={className} onKeyDown={onKeyDown} {...props}>
      {children}
    </Panel>
  );
}

/** A menu's own items: a submenu's panel sits inside its menu's, and its items are its own. */
function items(panel: HTMLElement | null): HTMLElement[] {
  return panel ? [...panel.querySelectorAll<HTMLElement>(':is([role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"]):not([aria-disabled="true"]):not(:disabled)')].filter((item) => item.closest('[role="menu"]') === panel) : [];
}

function Panel({
  kind,
  state,
  leaving,
  hidden,
  placement,
  className,
  onKeyDown,
  children,
  ...props
}: ComponentProps<"div"> & { kind: "popover" | "menu"; state: FloatState; leaving: boolean; placement: Placement }) {
  const ref = useRef<HTMLDivElement>(null);
  const search = useRef({ text: "", at: 0 });
  useFloating(ref, state.triggerRef, placement, !hidden);
  useOutsidePress(ref, state, !leaving && !hidden);

  // Leaving: focus goes home now, not when the exit ends, so the next key
  // press is not typed into a panel that is on its way out.
  useEffect(() => {
    if (!leaving) return;
    const node = ref.current;
    if (node && (!document.activeElement || document.activeElement === document.body || node.contains(document.activeElement))) state.triggerRef.current?.focus();
  }, [leaving, state.triggerRef]);

  // Escape closes even when focus has left the panel. The handler below only
  // sees the key while focus is inside, and a control in the panel that
  // re-renders on its own result drops focus to <body>, after which the panel
  // could not be dismissed by keyboard at all. (Arctic's own popover listened
  // on the document for this reason before it moved onto the chassis; its e2e
  // caught the loss.) When focus IS inside, the handler below stops the event
  // before it reaches this one. Only the topmost panel acts, so a menu opened
  // from a popover closes alone.
  useKeydown(
    (event) => {
      if (event.key !== "Escape") return;
      // Only a real panel (the popover API's, `popover="manual"`) counts: a page may also draw a
      // picture of an open popover in the same class, and Escape must not stop at that.
      const panels = [...document.querySelectorAll<HTMLElement>(".fx-popover[popover]:not([data-leaving]):not([hidden])")];
      if (panels[panels.length - 1] !== ref.current) return;
      // preventDefault also keeps an enclosing modal <dialog> open.
      event.preventDefault();
      event.stopPropagation();
      state.setOpen(false);
      state.triggerRef.current?.focus();
    },
    { inModal: true, enabled: !leaving && !hidden },
  );

  useEffect(() => {
    const node = ref.current;
    if (!node || hidden) return;
    if (kind === "menu") {
      const list = items(node);
      const end = opening.get(state.contentId);
      opening.delete(state.contentId);
      if (end !== "none") {
        (end === "last" ? list[list.length - 1] : list[0])?.focus();
        if (!list.length) node.focus();
      }
    } else {
      node.querySelector<HTMLElement>("[data-autofocus]")?.focus();
    }
    // Focus goes home when the panel does, unless the user already put it
    // somewhere else (a press on another control closed us).
    const trigger = state.triggerRef.current;
    return () => {
      if (!document.activeElement || document.activeElement === document.body || node.contains(document.activeElement)) trigger?.focus();
    };
  }, [kind, state.contentId, state.triggerRef, hidden]);

  const keyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    onKeyDown?.(event);
    if (event.defaultPrevented) return;
    // A submenu's keys are its own: the menu it sits in would rove its own items with them.
    if (state.sub) {
      event.stopPropagation();
      // Back towards the row it came from: ArrowRight under rtl, where the submenu opens on the left.
      if (logicalKey(event.key, readingDirection(event.currentTarget)) === "ArrowLeft") {
        event.preventDefault();
        state.setOpen(false);
        state.triggerRef.current?.focus();
        return;
      }
      if (event.key === "Tab") return state.closeAll();
    }
    if (event.key === "Escape") {
      // preventDefault also keeps an enclosing modal <dialog> open.
      event.preventDefault();
      event.stopPropagation();
      state.setOpen(false);
      state.triggerRef.current?.focus();
      return;
    }
    if (kind !== "menu") return;
    if (event.key === "Tab") return state.setOpen(false);
    const list = items(ref.current);
    const current = list.indexOf(document.activeElement as HTMLElement);
    let next = rove(event.key, list.length, current);
    if (next !== null) search.current = { text: "", at: 0 };
    if (next === null && event.key.length === 1 && /\S/.test(event.key) && !event.metaKey && !event.ctrlKey && !event.altKey && !event.nativeEvent.isComposing) {
      const result = menuTypeahead(list.map(el => el.dataset.textValue ?? el.textContent ?? ""), current, event.key, search.current, Date.now());
      search.current = result;
      next = result.index;
    }
    if (next === null) return;
    event.preventDefault();
    list[next]?.focus();
  };

  return (
    <div
      ref={ref}
      id={state.contentId}
      popover="manual"
      role={kind === "menu" ? "menu" : "dialog"}
      tabIndex={-1}
      className={cx("fx-popover", kind === "menu" && "fx-menu", className)}
      onKeyDown={keyDown}
      {...props}
      data-leaving={leaving ? "" : undefined}
      hidden={hidden}
      inert={hidden || undefined}
      aria-hidden={leaving || hidden || undefined}
    >
      {children}
    </div>
  );
}

/** Positioned non-modal panel with outside-press dismissal and focus handling. */
export function PopoverContent(props: ContentProps) {
  return <Content kind="popover" {...props} />;
}

/** Positioned menu with arrow navigation, typeahead, dismissal and focus return. */
export function MenuContent(props: ContentProps) {
  return <Content kind="menu" {...props} />;
}

/** How long the pointer rests on a submenu's row before it opens, as React Aria waits:
 * a pointer passing down the menu does not flash every submenu on its way. */
const SUB_DELAY = 200;

/**
 * A menu inside a menu: a MenuSubTrigger row and its MenuSubContent. ArrowRight,
 * Enter or Space on the row opens it on its first item; ArrowLeft or Escape
 * closes it back to the row; Tab or choosing an item closes the whole menu.
 * The pointer opens it after resting on the row, and may cross to it on a
 * diagonal over other rows (the safe triangle, `pointer-grace.ts`); resting on
 * another row of the menu, or the keyboard moving there, closes it.
 */
export function MenuSub({ children, ...state }: {
  /** Controlled visibility of the submenu. */
  open?: boolean;
  /** Initial visibility when uncontrolled; defaults to closed. */
  defaultOpen?: boolean;
  /** Called with the requested submenu visibility. */
  onOpenChange?: (open: boolean) => void;
  /** A MenuSubTrigger and its MenuSubContent. */
  children: ReactNode;
}) {
  const parent = useFloat("MenuSub");
  const [open, setOpen] = useOpenState(state);
  const triggerRef = useRef<HTMLElement | null>(null);
  const contentId = useId();
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const grace = useRef<(() => void) | null>(null);
  const endGrace = () => {
    grace.current?.();
    grace.current = null;
  };
  // A submenu closes with its menu.
  useEffect(() => {
    if (!parent.open && open) setOpen(false);
  }, [parent.open, open, setOpen]);
  // The keyboard moving to another row of the menu closes it, as the pointer resting there does.
  useEffect(() => {
    const menu = document.getElementById(parent.contentId);
    if (!open || !menu) return;
    const moved = (event: globalThis.FocusEvent) => {
      const target = event.target as Node;
      if (target !== triggerRef.current && !document.getElementById(contentId)?.contains(target)) setOpen(false);
    };
    menu.addEventListener("focusin", moved);
    return () => menu.removeEventListener("focusin", moved);
  }, [open, parent.contentId, contentId, setOpen]);
  useEffect(() => () => {
    clearTimeout(timer.current);
    endGrace();
  }, []);
  /** Follow the pointer: `keep` says to go on watching (true), close (false) or stop, it has arrived. */
  const follow = (keep: (point: Point) => boolean | "arrived") => {
    endGrace();
    const move = (event: PointerEvent) => {
      const verdict = keep({ x: event.clientX, y: event.clientY });
      if (verdict === true) return;
      endGrace();
      if (!verdict) setOpen(false);
    };
    document.addEventListener("pointermove", move);
    grace.current = () => document.removeEventListener("pointermove", move);
  };
  const box = (id: string) => document.getElementById(id)?.getBoundingClientRect();
  const sub: SubIntent = {
    enterTrigger() {
      endGrace();
      clearTimeout(timer.current);
      if (open) return;
      timer.current = setTimeout(() => {
        opening.set(contentId, "none");
        setOpen(true);
      }, SUB_DELAY);
    },
    leaveTrigger(event) {
      clearTimeout(timer.current);
      const to = box(contentId);
      if (!open || !to) return;
      const from = { x: event.clientX, y: event.clientY };
      follow((point) => (inBox(point, to) ? "arrived" : inGrace(point, from, to)));
    },
    enterPanel: endGrace,
    leavePanel() {
      const panel = box(contentId);
      const row = triggerRef.current?.getBoundingClientRect();
      const menu = box(parent.contentId);
      // Back on its own row, or still on the panel: stay. Elsewhere on the menu: close.
      // Off both menus altogether: stay open until the pointer comes back to one.
      follow((point) => ((row && inBox(point, row)) || (panel && inBox(point, panel)) ? "arrived" : !(menu && inBox(point, menu))));
    },
  };
  const value: FloatState = { open, setOpen, triggerRef, contentId, choice: parent.choice, setChoice: parent.setChoice, resetChoice: parent.resetChoice, closeAll: parent.closeAll, sub };
  return <FloatContext.Provider value={value}>{children}</FloatContext.Provider>;
}

/** The row that opens a submenu: a menu item that says it has one, with a trailing chevron. */
export function MenuSubTrigger({ disabled, className, children, onClick, onKeyDown, onPointerEnter, onPointerLeave, ref, ...props }: Omit<ComponentProps<"button">, "onSelect">) {
  const state = useFloat("MenuSubTrigger");
  useImperativeHandle(ref, () => state.triggerRef.current as HTMLButtonElement);
  const show = (focus: "first" | "none") => {
    if (state.open) {
      if (focus === "first") items(document.getElementById(state.contentId))[0]?.focus();
      return;
    }
    opening.set(state.contentId, focus);
    state.setOpen(true);
  };
  return (
    <button
      {...props}
      ref={state.triggerRef as RefObject<HTMLButtonElement>}
      type="button"
      role="menuitem"
      tabIndex={-1}
      aria-haspopup="menu"
      aria-expanded={state.open}
      aria-controls={state.open ? state.contentId : undefined}
      aria-disabled={disabled || undefined}
      data-disabled={disabled ? "" : undefined}
      className={cx("fx-menu-item", "fx-menu-sub-trigger", className)}
      onClick={(event) => {
        onClick?.(event);
        if (disabled || event.defaultPrevented) return;
        // Enter and Space arrive as a click with no pointer detail: they move into the submenu.
        show(event.detail === 0 ? "first" : "none");
      }}
      onKeyDown={(event) => {
        onKeyDown?.(event);
        if (disabled || event.defaultPrevented) return;
        if (logicalKey(event.key, readingDirection(event.currentTarget)) === "ArrowRight" || event.key === " " || event.key === "Enter") {
          event.preventDefault();
          show("first");
        }
      }}
      onPointerEnter={(event) => {
        onPointerEnter?.(event);
        if (!disabled && event.pointerType !== "touch") state.sub?.enterTrigger();
      }}
      onPointerLeave={(event) => {
        onPointerLeave?.(event);
        state.sub?.leaveTrigger(event);
      }}
    >
      <span className="fx-menu-choice-label">{children}</span>
      <Icon name="chevron-right" />
    </button>
  );
}

/** The submenu's panel, beside its row and flipped to the other side when the viewport is short of room. */
export function MenuSubContent({ onPointerEnter, onPointerLeave, ...props }: Omit<ContentProps, "side">) {
  const { sub } = useFloat("MenuSubContent");
  return <Content kind="menu" side="right" align="start" sideOffset={8} {...props}
    onPointerEnter={(event) => { onPointerEnter?.(event); sub?.enterPanel(); }}
    onPointerLeave={(event) => { onPointerLeave?.(event); sub?.leavePanel(); }} />;
}

type ItemProps = Omit<ComponentProps<"button">, "onSelect"> & {
  /** Applies menu-item behaviour to the single child, such as a link. */
  asChild?: boolean;
  /** Runs on click or Enter/Space; call `event.preventDefault()` to keep the menu open. */
  onSelect?: (event: MouseEvent<HTMLElement>) => void;
  /** Destructive emphasis; omit for ordinary menu actions. */
  tone?: "danger";
};

/** Menu action or slotted link with disabled and destructive states. */
export function MenuItem({ asChild, onSelect, disabled, tone, className, onClick, onKeyDown, children, ...props }: ItemProps) {
  const { closeAll } = useFloat("MenuItem");
  const ours = {
    ...props,
    role: "menuitem",
    tabIndex: -1,
    "aria-disabled": disabled || undefined,
    "data-disabled": disabled ? "" : undefined,
    className: cx("fx-menu-item", tone === "danger" && "fx-menu-item-danger", className),
    onClick: (event: MouseEvent<HTMLElement>) => {
      if (disabled) return event.preventDefault();
      onClick?.(event as MouseEvent<HTMLButtonElement>);
      onSelect?.(event);
      if (!event.defaultPrevented || asChild) closeAll();
    },
    // A link does not activate on Space; a menu item must.
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
      onKeyDown?.(event as KeyboardEvent<HTMLButtonElement>);
      if (event.key === " " && !event.defaultPrevented) {
        event.preventDefault();
        event.currentTarget.click();
      }
    },
  };
  return slotOrButton(asChild, children, ours);
}

/**
 * A short label for a control, never the only place an action's name lives
 * (it is invisible on touch). Within 300ms of one hiding, the next shows at
 * once, so a pointer run along a toolbar reads each (Radix's
 * `skipDelayDuration`). Wrap a disabled button in a focusable span: a disabled
 * button receives no pointer events.
 *
 * Keyboard focus shows it at once, as React Aria does, so `aria-describedby`
 * is on the trigger when a screen reader reads it rather than 250ms later. The
 * pointer may leave the trigger for the hint and rest on it (WCAG 1.4.13): it
 * closes once the pointer leaves the hull of the two (`pointer-grace.ts`).
 */
let lastHidden = 0;

/** Short hover and focus hint with delayed opening and rapid handoff between nearby controls. */
export function Tooltip({
  content,
  side = "top",
  align = "center",
  delay = 250,
  children,
}: {
  /** Supplementary hint, never the only accessible name for an action. */
  content: ReactNode;
  /** Preferred trigger side; defaults to top and may flip to fit. */
  side?: Side;
  /** Alignment along the trigger edge; defaults to center. */
  align?: Align;
  /** Opening delay in milliseconds; defaults to 250 and is skipped soon after another tooltip closes. */
  delay?: number;
  /** Single trigger element receiving pointer, focus and description attributes. */
  children: ReactElement;
}) {
  const [open, setOpen] = useState(false);
  // Shown with no wait because the last one only just hid: then it skips the
  // entrance too, so a pointer run along a toolbar reads labels, not fades.
  const [instant, setInstant] = useState(false);
  const id = useId();
  const triggerRef = useRef<HTMLElement | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const grace = useRef<(() => void) | null>(null);
  const endGrace = () => {
    grace.current?.();
    grace.current = null;
  };
  const show = (now = false) => {
    clearTimeout(timer.current);
    endGrace();
    const skip = Date.now() - lastHidden < 300;
    if (now) {
      setInstant(skip);
      setOpen(true);
      return;
    }
    timer.current = setTimeout(() => {
      setInstant(skip);
      setOpen(true);
    }, skip ? 0 : delay);
  };
  const hide = () => {
    clearTimeout(timer.current);
    endGrace();
    setOpen((was) => {
      if (was) lastHidden = Date.now();
      return false;
    });
  };
  // Leaving the trigger while the hint shows: keep it while the pointer heads for it or
  // rests on it, whether or not the hint takes pointer events itself.
  const leave = () => {
    clearTimeout(timer.current);
    const panel = document.getElementById(id);
    const from = triggerRef.current?.getBoundingClientRect();
    if (!open || !panel || !from) return hide();
    // Shown for the keyboard, it stays until the focus leaves.
    if (triggerRef.current?.matches(":focus-visible, :has(:focus-visible)")) return;
    endGrace();
    const to = panel.getBoundingClientRect();
    const move = (event: PointerEvent) => {
      const point: Point = { x: event.clientX, y: event.clientY };
      if (!inGrace(point, from, to)) hide();
    };
    document.addEventListener("pointermove", move);
    grace.current = () => document.removeEventListener("pointermove", move);
  };
  useEffect(() => () => {
    clearTimeout(timer.current);
    endGrace();
  }, []);
  useKeydown((event) => event.key === "Escape" && hide(), { enabled: open, inModal: true });

  const trigger = slot(children, {
    ref: triggerRef,
    "aria-describedby": open ? id : undefined,
    onPointerEnter: () => show(),
    onPointerLeave: leave,
    // The focused element, not the trigger: a trigger can wrap the control that takes focus (ViewSwitcher's
    // group). Keyboard focus shows the hint at once, so its description is there when the control is read;
    // any other focus shows it after the usual delay, as it always did.
    onFocus: (event: FocusEvent<HTMLElement>) => show((event.target as HTMLElement).matches(":focus-visible")),
    onBlur: hide,
    onPointerDown: hide,
  });
  return (
    <>
      {trigger}
      {open ? <TooltipPanel id={id} anchor={triggerRef} side={side} align={align} instant={instant}>{content}</TooltipPanel> : null}
    </>
  );
}

function TooltipPanel({ id, anchor, side, align, instant, children }: { id: string; anchor: RefObject<HTMLElement | null>; side: Side; align: Align; instant: boolean; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useFloating(ref, anchor, { side, align, sideOffset: 6 });
  return (
    <div ref={ref} id={id} popover="manual" role="tooltip" className="fx-tooltip" data-instant={instant ? "" : undefined}>
      {children}
    </div>
  );
}

/** Menu choices use the same focus and dismissal owner as ordinary items.
 * Supply a distinct id when a menu contains several independent radio groups.
 * Values live on Menu, so uncontrolled choices survive closing the panel.
 */
const MenuRadioContext = createContext<{ value?: string; disabled?: boolean; select: (value: string) => void } | null>(null);
function useMenuFormReset(input: RefObject<HTMLInputElement | null>, reset: () => void) {
  useEffect(() => {
    const form = input.current?.form;
    if (form) return onFormReset(form, reset);
  }, [input, reset]);
}

export interface MenuRadioGroupProps extends Omit<ComponentProps<"div">, "defaultValue"> {
  /** Controlled value of the selected radio item. */
  value?: string;
  /** Initial uncontrolled selection, restored on form reset. */
  defaultValue?: string;
  /** Called with the newly selected item value. */
  onValueChange?: (value: string) => void;
  /** Name of the hidden form field containing the selected value. */
  name?: string;
  /** Id of the form receiving the hidden selection field. */
  form?: string;
  /** Disables every item and excludes the hidden field from form submission. */
  disabled?: boolean;
}
/** Single-choice menu group with controlled or persistent uncontrolled selection and optional form posting. */
export function MenuRadioGroup({ id, value, defaultValue, onValueChange, name, form, disabled, className, children, ...props }: MenuRadioGroupProps) {
  const { choice, setChoice, resetChoice } = useFloat("MenuRadioGroup");
  const key = `radio:${id ?? name ?? "default"}`;
  const initial = choice(key, defaultValue) as string | undefined;
  const current = value ?? initial;
  const input = useRef<HTMLInputElement>(null);
  useMenuFormReset(input, () => { if (value === undefined) resetChoice(key); });
  const select = (next: string) => {
    if (next === current) return;
    if (value === undefined) setChoice(key, next);
    onValueChange?.(next);
  };
  return <MenuRadioContext.Provider value={{ value: current, select, disabled }}>
    <div {...props} id={id} role="group" className={cx("fx-menu-radio-group", className)} aria-disabled={disabled || undefined}>{children}</div>
    {name && <input ref={input} type="hidden" name={name} form={form} disabled={disabled || current === undefined} value={current ?? ""} />}
  </MenuRadioContext.Provider>;
}

type ChoiceItemProps = Omit<ItemProps, "tone" | "value" | "role" | "aria-checked" | "asChild"> & {
  /** A stable value, also the identity of an uncontrolled checkbox in its menu. */
  value: string;
  /** Searchable name for a rich item, without its metadata. */
  textValue?: string;
};
function MenuChoice({ checked, change, role, onSelect, disabled, className, onClick, onKeyDown, children, textValue, ...props }:
  ChoiceItemProps & { checked: boolean; change: () => void; role: "menuitemradio" | "menuitemcheckbox" }) {
  const { closeAll } = useFloat("MenuChoice");
  const content = <><span className="fx-menu-choice-label">{children}</span><span className="fx-menu-choice-check" aria-hidden="true"><Icon name="check" /></span></>;
  const ours = {
    ...props,
    role,
    "aria-checked": checked,
    "aria-disabled": disabled || undefined,
    "data-disabled": disabled ? "" : undefined,
    "data-text-value": textValue,
    tabIndex: -1,
    className: cx("fx-menu-item", "fx-menu-choice", className),
    onClick: (event: MouseEvent<HTMLElement>) => {
      if (disabled) return event.preventDefault();
      onClick?.(event as MouseEvent<HTMLButtonElement>);
      if (event.defaultPrevented) return;
      change();
      onSelect?.(event);
      if (!event.defaultPrevented) closeAll();
    },
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
      onKeyDown?.(event as KeyboardEvent<HTMLButtonElement>);
      if (event.key === " " && !event.defaultPrevented) {
        event.preventDefault();
        event.currentTarget.click();
      }
    },
  };
  return slotOrButton(false, content, ours);
}

/** One exclusive choice within a MenuRadioGroup. */
export function MenuRadioItem(props: ChoiceItemProps) {
  const group = useContext(MenuRadioContext);
  if (!group) throw new Error("<MenuRadioItem> must be inside <MenuRadioGroup>");
  return <MenuChoice {...props} disabled={props.disabled || group.disabled} role="menuitemradio" checked={group.value === props.value} change={() => group.select(props.value)} />;
}
export interface MenuCheckboxItemProps extends ChoiceItemProps {
  /** Controlled checked state. */
  checked?: boolean;
  /** Initial uncontrolled checked state, restored on form reset; defaults to false. */
  defaultChecked?: boolean;
  /** Called with the next checked state after activation. */
  onCheckedChange?: (checked: boolean) => void;
}
/** Independent menu choice with controlled or persistent uncontrolled state and optional form posting. */
export function MenuCheckboxItem({ checked, defaultChecked = false, onCheckedChange, name, form, ...props }: MenuCheckboxItemProps) {
  const { choice, setChoice, resetChoice } = useFloat("MenuCheckboxItem");
  const key = `checkbox:${props.id ?? `${name ?? ""}:${props.value}`}`;
  const initial = choice(key, defaultChecked) as boolean;
  const current = checked ?? initial;
  const input = useRef<HTMLInputElement>(null);
  useMenuFormReset(input, () => { if (checked === undefined) resetChoice(key); });
  return <><MenuChoice {...props} form={form} role="menuitemcheckbox" checked={current} change={() => {
    if (checked === undefined) setChoice(key, !current);
    onCheckedChange?.(!current);
  }} />{name && <input ref={input} type="hidden" name={name} form={form} disabled={props.disabled || !current} value={props.value} />}</>;
}

/** Semantic divider between groups of menu actions. */
export function MenuSeparator({ className, ...props }: ComponentProps<"div">) {
  return <div {...props} role="separator" className={cx("fx-menu-separator", className)} />;
}
/** Non-interactive heading for a section of menu items. */
export function MenuLabel({ className, ...props }: ComponentProps<"div">) {
  return <div {...props} className={cx("fx-menu-label", className)} />;
}
export interface MenuButtonProps extends Omit<TriggerProps, "children" | "value" | "asChild"> {
  /** Operation name displayed before the current setting. */
  label: ReactNode;
  /** Current setting displayed after the operation name. */
  value?: ReactNode;
  /** Trigger size register; defaults to default. */
  size?: ControlSize;
}
/** The menu trigger names both the operation and its current setting. */
export function MenuButton({ label, value, size = "default", className, ...props }: MenuButtonProps) {
  return <MenuTrigger {...props} className={cx("fx-btn", "fx-menu-button", size !== "default" && `fx-btn-${size}`, className)}>
    <span className="fx-menu-button-label">{label}</span>
    {value != null && <span className="fx-menu-button-value">{value}</span>}
    <Icon name="chevron-down" />
  </MenuTrigger>;
}
