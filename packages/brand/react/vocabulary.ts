/**
 * The library's one vocabulary:
 * the words every component spells a size and a status with, so the library
 * reads as one system. A value follows the same rule without needing a type:
 * `value`, `defaultValue` and `onValueChange`, whatever the value's shape.
 *
 * Types and plain data only, so a server component, a headless module and
 * Node's tests can all import it. No component spells the registers, a status
 * or a value its own way.
 */

/** A control's size, in the chassis' four registers: `touch` (44px targets), `default`, `sm` and `xs`. */
export type ControlSize = "touch" | "default" | "sm" | "xs";

/** What state a thing is in (canon 7.3): each draws its soft ground and its text, beside a word and an icon. */
export type StatusTone = "info" | "success" | "warning" | "danger";
