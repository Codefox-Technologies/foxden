import { Children, cloneElement, isValidElement, type ComponentProps, type ReactElement, type ReactNode } from "react";
import { cx } from "./cx";
import { Icon } from "./icons";
import { slot } from "./slot";
import { VisuallyHidden } from "./Spinner";
import { NAVIGATION_MESSAGES, type NavigationMessages } from "./messages/navigation";

export interface LinkProps extends ComponentProps<"a"> {
  /** Opens in a new tab with safe rel values, an external arrow and a spoken new-tab hint. */
  external?: boolean;
  /** Adds the standalone link treatment and direction arrow. */
  standalone?: boolean;
  /** Applies link behaviour to a single child anchor or router link, preserving its handlers and ref. */
  asChild?: boolean;
  /** This family's words, for a render on the server, where LocaleProvider cannot reach; anything not named stays English. */
  words?: Partial<NavigationMessages>;
}

/** An Icon passed with the words takes the arrow's alignment and a gap on the side that faces them. */
function placeIcons(children: ReactNode): ReactNode {
  const items = Children.toArray(children);
  if (!items.some(item => isValidElement(item) && item.type === Icon)) return children;
  return items.map((item, i) => isValidElement<{ className?: string }>(item) && item.type === Icon
    ? cloneElement(item, { className: cx(item.props.className, i === 0 && items.length > 1 ? "fx-link-icon-lead" : "fx-link-icon-trail") })
    : item);
}

/** Inline text by default; standalone and external links carry a direction mark.
 * asChild accepts a router link and preserves its handlers, classes and ref.
 */
export function Link({ external, standalone, asChild, words, className, children, rel, target, ...props }: LinkProps) {
  const child = isValidElement<ComponentProps<"a">>(children) ? children : null;
  const newTab = external || target === "_blank" || (asChild && child?.props.target === "_blank");
  const content = <>{placeIcons(asChild ? child?.props.children : children)}{(standalone || external) && <Icon className="fx-link-arrow" name={external ? "arrow-up-right" : "arrow-right"} />}{newTab && <VisuallyHidden>{words?.opensInNewTab ?? NAVIGATION_MESSAGES.opensInNewTab}</VisuallyHidden>}</>;
  const attributes = { ...props, className: cx("fx-link", standalone && "fx-link-standalone", className), target: external ? "_blank" : target, rel: newTab ? [...new Set([...(rel ?? child?.props.rel ?? "").split(/\s+/).filter(Boolean), "noreferrer", "noopener"])].join(" ") : rel };
  if (asChild) {
    if (!child) return null;
    // Enforce the external contract after slot merges the child's own props.
    const element = slot(cloneElement(child, { children: content }), attributes);
    return element && newTab ? cloneElement(element as ReactElement<ComponentProps<"a">>, { target: "_blank", rel: attributes.rel }) : element;
  }
  return <a {...attributes}>{content}</a>;
}
