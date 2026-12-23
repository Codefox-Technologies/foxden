/** The words of the sign-in screen: LocaleProvider's messages.signIn. A
 * function receives what it must place in the sentence, so a translation can
 * reorder or pluralise it. */
export interface SignInMessages {
  /** The screen's heading when it is given none. */
  title: string;
  /** Between the single-sign-on entries and the password form. */
  or: string;
  email: string;
  password: string;
  /** The form's one button; the suites' end-to-end tests find it by this name. */
  submit: string;
  /** The button while the sign-in is on its way. */
  submitting: string;
  /** Under a field left empty that is neither an address nor a password. */
  required: string;
  /** Under the address left empty. */
  emailMissing: string;
  /** Under an address the browser cannot read as one. */
  emailInvalid: string;
  /** Under the password left empty. */
  passwordMissing: string;
  /** Under a value shorter than the field's floor (a new password's). */
  tooShort: (min: number) => string;
  /** Under the repeated password left empty. */
  repeatMissing: string;
  /** Under the repeated password when it is not the same as the first. */
  passwordMismatch: string;
}

export const SIGN_IN_MESSAGES: SignInMessages = {
  title: 'Sign in',
  or: 'or',
  email: 'Email',
  password: 'Password',
  submit: 'Sign in',
  submitting: 'Signing in…',
  required: 'Fill in this field.',
  emailMissing: 'Enter your email address.',
  emailInvalid: 'Enter an email address, like name@example.com.',
  passwordMissing: 'Enter your password.',
  tooShort: min => `Use at least ${min} characters.`,
  repeatMissing: 'Type the password again.',
  passwordMismatch: "The two passwords don't match. Type the same password in both.",
};

/**
 * The sign-in screen's words for `?error=`: one sentence per refusal in the suite's vocabulary (the issuer's, plus
 * the password door's `invalid` / `too_many` and first boot's `setup_required`). None echoes anything a provider
 * or the form sent: that goes to the log, so an attacker cannot choose what the page says. An unrecognised code
 * reads as the generic failure ({@link signInError}).
 * `account_disabled` gets its own sentence: it is reachable only after Admin has authenticated the person, so it
 * tells a stranger nothing. The password door never sends it: a switched-off account there reads `invalid`, like
 * any wrong guess.
 */
export type SignInErrorCode =
  | 'invalid'
  | 'too_many'
  | 'not_configured'
  | 'cancelled'
  | 'refused'
  | 'account_disabled'
  | 'failed'
  | 'setup_required'
  | 'agent_cannot_sign_in';

const SIGN_IN_FALLBACK = 'Sign-in failed. Check your details and try again.';

export function signInErrorCopy(
  product: string,
  opts: { passwordReset?: boolean } = {},
): Record<SignInErrorCode, string> & { rate_limited: string } {
  const tooMany = 'Too many sign-in attempts. Wait fifteen minutes, then try again.';
  return {
    invalid: opts.passwordReset
      ? "That email and password don't match an account here. Check them and try again, or reset your password."
      : "That email and password don't match an account here. Check them and try again.",
    too_many: tooMany,
    // An older spelling of the same refusal, for a link somebody kept.
    rate_limited: tooMany,
    not_configured: 'That way of signing in is not set up on this instance.',
    cancelled: 'Sign-in was cancelled.',
    refused: `Your account doesn't have access to ${product}. Ask a manager to grant it, then try again.`,
    account_disabled: `Your ${product} account is switched off. Ask a manager to turn it back on.`,
    failed: 'Sign-in failed. Try again, or sign in with your password.',
    setup_required: `${product} isn't set up yet, and only its first manager can sign in until they have. Open /setup to see who that is.`,
    agent_cannot_sign_in:
      'That address belongs to an agent. An agent never signs in: it works through an API key a manager mints for it.',
  };
}

/** The sentence for `?error=<code>`, the generic failure for a code it does not know, or null for none. */
export function signInError(
  code: string | undefined | null,
  product: string,
  opts: { passwordReset?: boolean } = {},
): string | null {
  if (!code) return null;
  const copy: Record<string, string> = signInErrorCopy(product, opts);
  return Object.hasOwn(copy, code) ? copy[code]! : SIGN_IN_FALLBACK;
}

/**
 * A refusal that is about the person's access, not their typing. Connected to Admin, the page says it without the
 * sign-in doors (a form could only repeat it) and leads to the person's profile in Admin, where one press asks an
 * Owner for this app (`app`, its registry id). `adminHome` is Admin's home address, null while the product runs
 * alone, and then the page keeps its doors.
 */
const NO_ACCESS_CODES: readonly string[] = ['refused', 'no_grant', 'access_revoked'];

const NO_ACCESS_COPY = {
  title: 'No access',
  // Connected to Admin, a product's own managers cannot let anybody in: an Owner does, in Admin.
  message: "You don't have access to this app yet. An Owner can give it to you.",
  ask: 'Ask for access',
} as const;

export interface NoAccessEntry {
  title: string;
  message: string;
  label: string;
  href: string;
}

export function noAccessEntry(code: string | undefined | null, adminHome: string | null | undefined, app: string): NoAccessEntry | null {
  if (!code || !adminHome || !NO_ACCESS_CODES.includes(code)) return null;
  return { title: NO_ACCESS_COPY.title, message: NO_ACCESS_COPY.message, label: NO_ACCESS_COPY.ask, href: `${adminHome.replace(/\/+$/, '')}/profile?ask=${encodeURIComponent(app)}` };
}

/** The refusals the password form itself sends back (the page keeps the address and focuses them). */
export const PASSWORD_REFUSALS: readonly string[] = ['invalid', 'too_many', 'rate_limited'];

/**
 * The line above a sign-in page's doors: what a sign-out just did, or that Codefox Admin is not answering. `all`
 * is set only by Admin, after it signed the browser out of every product; `1` is this product's own session alone,
 * so the page never claims a sign-out that did not happen. Null when there is nothing to say.
 */
export function signInNotice(signedOut: string | string[] | undefined, adminDown: boolean): string | null {
  if (adminDown) return "Foxden Admin isn't answering right now. Sign in with your password, or try again in a minute.";
  const word = Array.isArray(signedOut) ? signedOut[0] : signedOut;
  if (word === "all") return "You're signed out of every Foxden app in this browser.";
  if (word) return "You're signed out.";
  return null;
}
