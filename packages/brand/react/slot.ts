import {
  cloneElement,
  createElement,
  isValidElement,
  type ReactElement,
  type ReactNode,
  type Ref,
} from "react";

/**
 * `asChild`: put our props on the caller's element. Handlers run theirs, then ours; classes join; both refs get
 * the node. No hooks here: a server component imports this, and a module that imports `useState` is refused in one
 * even when the hook is never called.
 */
type Props = Record<string, unknown> & { ref?: Ref<HTMLElement> };

const LAZY = Symbol.for("react.lazy");

/**
 * The element an `asChild` caller passed, whichever way it arrived. A server component's child reaches a client
 * component as a lazy reference when its row of the stream is not in yet (a long page hits this, a short one never
 * does), and `cloneElement` makes an element with no type from it. Reading it the way React does gives the
 * element, or suspends this render until its row lands. The row can itself be another reference, so it is read
 * until it is no longer one.
 */
export function settled<T extends ReactNode>(child: T): T {
  let node: unknown = child;
  for (;;) {
    const lazy = node as { $$typeof?: symbol; _payload?: unknown; _init?: (payload: unknown) => unknown } | null;
    if (lazy === null || typeof lazy !== "object" || lazy.$$typeof !== LAZY || typeof lazy._init !== "function") return node as T;
    node = lazy._init(lazy._payload);
  }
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
