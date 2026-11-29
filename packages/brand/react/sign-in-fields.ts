import type { SignInMessages } from './messages/signIn.ts';

/** The part of a control's `ValidityState` a sign-in field speaks to. */
export type ScreenValidity = Pick<ValidityState, 'valid' | 'valueMissing' | 'typeMismatch' | 'patternMismatch' | 'tooShort' | 'customError'>;

/** What the sentence depends on besides the validity: the control's type and floor, and the field's own words. */
export interface ScreenFieldFacts {
  /** The input's `type`: an address and a password each have their own empty-field sentence. */
  type: string;
  /** The input's `minLength`, for the too-short sentence. */
  minLength?: number;
  /** The empty-field sentence when the field is neither an address nor a password ("Enter your name."). */
  missing?: string;
  /** The field repeats another (a password typed twice): its empty sentence asks for it again. */
  repeats?: boolean;
  /** The control's own `validationMessage`: a custom validity (a repeated password) or a constraint not named above. */
  message?: string;
}

/**
 * The sentence under a sign-in screen's field, or null when it is fine (den gate
 * G7: what is wrong and what to do, in the screen's words rather than the
 * browser's "Please fill out this field"). Pure, so the rule is tested without a
 * browser; `ScreenField` feeds it the input's own validity.
 */
export function screenFieldProblem(validity: ScreenValidity, field: ScreenFieldFacts, m: SignInMessages): string | null {
  if (validity.valid) return null;
  if (validity.valueMissing) {
    if (field.missing) return field.missing;
    if (field.repeats) return m.repeatMissing;
    return field.type === 'email' ? m.emailMissing : field.type === 'password' ? m.passwordMissing : m.required;
  }
  if ((validity.typeMismatch || validity.patternMismatch) && field.type === 'email') return m.emailInvalid;
  if (validity.tooShort && field.minLength) return m.tooShort(field.minLength);
  return field.message || m.required;
}
