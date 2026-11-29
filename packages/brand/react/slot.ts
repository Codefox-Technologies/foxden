import {
  cloneElement,
  createElement,
  isValidElement,
  type ReactElement,
  type ReactNode,
  type Ref,
} from "react";

/**
 * `asChild`: put our props on the caller's element. Handlers run theirs, then
 * ours; classes join; both refs get the node (React 19 passes `ref` as a prop).
 *
 * No hooks here: a server component imports this (through `Link`), and a module
 * that imports `useState` is refused in one even when the hook is never called.
 * The open-state hook the overlays share is `open-state.ts`.
 */
type Props = Record<string, unknown> & { ref?: Ref<HTMLElement> };

const LAZY = Symbol.for("react.lazy");

/**
 * The element an `asChild` caller passed, whichever way it arrived. A server component's child reaches a client
 * component as the element itself when its row of the stream is already in, and as a lazy reference to that row when
 * it is not (a long page hits this, a short one never does). The reference is not an element: `cloneElement` makes an
 * element with no type from it, and `isValidElement` turns it away. Reading it the way React does gives the element,
 * or suspends this render until its row lands.
 */
export function settled<T extends ReactNode>(child: T): T {
  const lazy = child as unknown as { $$typeof?: symbol; _payload?: unknown; _init?: (payload: unknown) => unknown } | null;
  return lazy !== null && typeof lazy === "object" && lazy.$$typeof === LAZY && typeof lazy._init === "function" ? (lazy._init(lazy._payload) as T) : child;
}

export function slot(given: ReactNode, ours: Props): ReactElement | null {
  const child = settled(given);
  if (!isValidElement<Props>(child)) return null;
  const theirs = child.props;
  const merged: Props = { ...ours, ...theirs };
  for (const key of Object.keys(ours)) {
    const a = theirs[key];
    const b = ours[key];
    if (/^on[A-Z]/.test(key) && typeof a === "function" && typeof b === "function") {
      merged[key] = (event: unknown) => {
        (a as (e: unknown) => void)(event);
        (b as (e: unknown) => void)(event);
      };
    } else if (key === "className" && a && b) {
      merged[key] = `${b as string} ${a as string}`;
    } else if (key === "ref" && a && b) {
      merged[key] = (node: HTMLElement | null) => {
        for (const r of [a, b] as Ref<HTMLElement>[]) {
          if (typeof r === "function") r(node);
          else if (r) (r as { current: HTMLElement | null }).current = node;
        }
      };
    }
  }
  return cloneElement(child, merged);
}

/** The caller's element when `asChild`, otherwise a plain `type="button"`. */
export function slotOrButton(asChild: boolean | undefined, children: ReactNode, ours: Props): ReactElement | null {
  return asChild ? slot(children, ours) : createElement("button", { type: "button", ...ours }, children);
}
