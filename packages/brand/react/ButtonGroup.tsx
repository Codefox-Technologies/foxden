import type { ComponentProps, ReactNode } from "react";
import { cx } from "./cx";
import { Button, buttonClass, type ButtonProps } from "./controls";
import type { ControlSize } from "./vocabulary";
import { Menu, MenuButton, MenuContent } from "./Popover";
import { NAVIGATION_MESSAGES, type NavigationMessages } from "./messages/navigation";

/** Attached actions, with one shared edge. Children are Button or buttonClass links.
 * The group stays together when its containing action row wraps.
 */
export interface ButtonGroupProps extends ComponentProps<"div"> {
  /** Accessible name for the related actions. */
  label: string;
  /** Shared height and spacing register for every child button. */
  size?: ControlSize;
}
/** Attaches related buttons with shared edges and keeps them together when a row wraps. */
export function ButtonGroup({ label, size = "default", className, children, ...props }: ButtonGroupProps) {
  return <div {...props} role="group" aria-label={label} data-size={size} className={cx("fx-button-group", className)}>{children}</div>;
}

export interface SplitButtonProps extends Omit<ButtonProps, "children" | "variant"> {
  /** Visible label and accessible name of the main action. */
  label: string;
  /** Alternative actions rendered as MenuItem children. */
  menu: ReactNode;
  /** Visual treatment shared by both halves. */
  variant?: "primary" | "secondary" | "ghost";
  /** Accessible menu name; defaults to "More {label} options" with a lower-case label. */
  menuLabel?: string;
  /** Disables only the main action; defaults to false. */
  actionDisabled?: boolean;
  /** Disables only the alternatives menu; defaults to false. */
  menuDisabled?: boolean;
  /** Menu state options forwarded to Menu; the alternatives align to the end. */
  menuProps?: Omit<ComponentProps<typeof Menu>, "children">;
  /** This family's words, for a render on the server, where LocaleProvider cannot reach; anything not named stays English. */
  words?: Partial<NavigationMessages>;
}
/** Pairs a main action with an alternatives menu; native props, `leading` (a glyph before the label) and ref target the main button. */
export function SplitButton({ label, menu, words, menuLabel = (words?.moreOptions ?? NAVIGATION_MESSAGES.moreOptions)(label), variant = "primary", size = "default", disabled, actionDisabled, menuDisabled, loading, menuProps, className, ...props }: SplitButtonProps) {
  return <ButtonGroup label={label} size={size} className={cx("fx-split-button", className)} data-variant={variant} data-disabled={disabled || (actionDisabled && menuDisabled) || undefined} aria-busy={loading || undefined}>
    <Button type="button" {...props} variant={variant} size={size} disabled={disabled || actionDisabled} aria-disabled={disabled || actionDisabled || loading || props["aria-disabled"]} loading={loading}>{label}</Button>
    <Menu {...menuProps}>
      <MenuButton label={<span className="fx-controls-sr">{menuLabel}</span>} aria-label={menuLabel} title={menuLabel} size={size} disabled={disabled || menuDisabled || loading} aria-disabled={disabled || menuDisabled || loading || undefined} className={buttonClass({ variant, className: "fx-split-trigger" })} />
      <MenuContent aria-label={menuLabel} align="end">{menu}</MenuContent>
    </Menu>
  </ButtonGroup>;
}
