import type { ComponentProps, ReactNode } from "react";
import { cx } from "./cx";
import { buttonClass } from "./controls";
import type { ControlSize } from "./vocabulary";

/** A phone keypad's twelve keys, in the order a phone draws them. */
export const KEYPAD_KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "*", "0", "#"] as const;
export type KeypadKey = (typeof KEYPAD_KEYS)[number];
/** The letters printed under a phone's digits (E.161), for a keypad that dials words or reads a vanity number. */
export const KEYPAD_LETTERS: Partial<Record<KeypadKey, string>> = { 2: "ABC", 3: "DEF", 4: "GHI", 5: "JKL", 6: "MNO", 7: "PQRS", 8: "TUV", 9: "WXYZ", 0: "+" };

export interface KeypadProps extends Omit<ComponentProps<"div">, "children" | "onKeyDown"> {
  /** Called with the key pressed. The keypad holds no value: the caller sends a tone, appends to a field or both. */
  onKey: (key: KeypadKey) => void;
  /** The group's accessible name; defaults to Keypad. */
  label?: string;
  /** Each key's accessible name, such as "Send digit 4"; defaults to the key itself. */
  keyLabel?: (key: KeypadKey) => string;
  /** Prints the E.161 letters under the digits; defaults to false. */
  letters?: boolean;
  /** Key size register; defaults to touch, the size a keypad is pressed at. */
  size?: ControlSize;
  /** Turns every key off, such as while a call is still connecting. */
  disabled?: boolean;
  /** A readout under the keys, such as the digits sent so far, spanning the whole grid. */
  readout?: ReactNode;
}

/** A twelve-key phone keypad of the suite's buttons: tones on a call, a dial-in code, a number typed by touch. */
export function Keypad({ onKey, label = "Keypad", keyLabel, letters = false, size = "touch", disabled, readout, className, ...props }: KeypadProps) {
  return <div role="group" aria-label={label} {...props} className={cx("fx-keypad", className)} data-size={size}>
    {KEYPAD_KEYS.map(key => <button key={key} type="button" className={buttonClass({ size, className: "fx-keypad-key" })} disabled={disabled}
      aria-label={keyLabel?.(key)} onClick={() => onKey(key)}>
      <span className="fx-keypad-digit">{key}</span>
      {letters && <span className="fx-keypad-letters" aria-hidden="true">{KEYPAD_LETTERS[key] ?? ""}</span>}
    </button>)}
    {readout != null && <div className="fx-keypad-readout">{readout}</div>}
  </div>;
}
