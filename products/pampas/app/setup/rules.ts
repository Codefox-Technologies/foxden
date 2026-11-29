/**
 * The password first boot's field rules, once, for the form (on blur and on
 * submit) and for `POST /api/auth/setup` (which sends a refusal back as
 * `?error=<code>`). No server imports: the form is a client component, so the
 * password limits arrive as an argument (`MIN_PASSWORD_LENGTH` and
 * `MAX_PASSWORD_LENGTH` from `@codefox/shared/auth/password`, the policy
 * `bootstrapAdmin` enforces).
 */
export type SetupField = "name" | "email" | "password" | "confirm";
export type SetupValues = { name: string; email: string; password: string; confirm?: string | null };
export type PasswordLimits = { min: number; max: number };

// ponytail: shape check only; a typo'd domain still passes, the admin's first sign-in finds it.
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const FIELD_OF = {
  name_missing: "name",
  email_missing: "email",
  email_invalid: "email",
  password_missing: "password",
  password_short: "password",
  password_long: "password",
  confirm_missing: "confirm",
  password_mismatch: "confirm",
} as const satisfies Record<string, SetupField>;

export type SetupErrorCode = keyof typeof FIELD_OF;

/** The first thing wrong with one field, or null. `confirm` is checked only when the form sent one. */
export function setupFieldError(field: SetupField, v: SetupValues, limits: PasswordLimits): SetupErrorCode | null {
  switch (field) {
    case "name":
      return v.name.trim() ? null : "name_missing";
    case "email": {
      const email = v.email.trim();
      if (!email) return "email_missing";
      return EMAIL.test(email) ? null : "email_invalid";
    }
    case "password":
      if (!v.password) return "password_missing";
      if (v.password.length < limits.min) return "password_short";
      return v.password.length > limits.max ? "password_long" : null;
    case "confirm":
      if (v.confirm == null) return null;
      if (!v.confirm) return "confirm_missing";
      return v.confirm === v.password ? null : "password_mismatch";
  }
}

export const SETUP_FIELDS: readonly SetupField[] = ["name", "email", "password", "confirm"];

/** Every field's first error, in the order the form draws them. */
export function setupErrors(v: SetupValues, limits: PasswordLimits): Partial<Record<SetupField, SetupErrorCode>> {
  const out: Partial<Record<SetupField, SetupErrorCode>> = {};
  for (const field of SETUP_FIELDS) {
    const code = setupFieldError(field, v, limits);
    if (code) out[field] = code;
  }
  return out;
}

export function isSetupErrorCode(code: unknown): code is SetupErrorCode {
  return typeof code === "string" && Object.hasOwn(FIELD_OF, code);
}

export function fieldOf(code: SetupErrorCode): SetupField {
  return FIELD_OF[code];
}

/** What the person reads under the field. */
export function setupErrorMessage(code: SetupErrorCode, limits: PasswordLimits): string {
  switch (code) {
    case "name_missing": return "Enter your name.";
    case "email_missing": return "Enter your email address.";
    case "email_invalid": return "That doesn't look like an email address. Check for the @ and the domain.";
    case "password_missing": return "Choose a password.";
    case "password_short": return `Use at least ${limits.min} characters.`;
    case "password_long": return `Use at most ${limits.max} characters.`;
    case "confirm_missing": return "Type the password again.";
    case "password_mismatch": return "The two passwords don't match.";
  }
}
