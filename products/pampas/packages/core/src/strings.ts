import type { Field } from "./schema";
import { LIMITS } from "./limits";

export interface Strings {
  next: string; back: string; submit: string; submitting: string; start: string; continue: string; required: string; optional: string;
  saving: string; saved: string; offline: string; saveError: string; progress: string; focusProgress: string; enterHint: string;
  thankYou: string; closed: string; unavailable: string; retry: string; yes: string; no: string;
  other: string; otherPlaceholder: string;
  passwordTitle: string; passwordLabel: string; passwordSubmit: string;
  uploadAdd: string; uploadUploading: string; uploadFailed: string; uploadRetry: string; uploadRemove: string;
  signatureDraw: string; signatureClear: string; signatureDone: string; signatureHint: string; signaturePreview: string; signatureTooMany: string;
  signatureModeLabel: string; signatureTabType: string; signatureTabDraw: string; signatureTabUpload: string;
  signatureTypeLabel: string; signatureTypePlaceholder: string; signatureFontLabel: string;
  signatureUploadPrompt: string; signatureUploadBrowse: string; signatureUploadReading: string;
  signatureUploadHint: string; signatureUploadPreviewAlt: string;
  signatureUploadErrors: Record<string, string>;
  signaturePhoneLink: string; signaturePhoneTitle: string; signaturePhoneNote: string; signaturePhoneCancel: string;
  signaturePhoneArrivedTitle: string; signaturePhoneArrivedNote: string; signaturePhoneDiscard: string; signaturePhoneUse: string;
  signaturePhonePreviewAlt: string; signaturePhoneFailed: string; signaturePhoneUnavailable: string;
  signatureSigned: string; signatureSignedAlt: string;
  addressLine1: string; addressLine2: string; addressCity: string; addressRegion: string; addressPostal: string; addressCountry: string;
  rankingMoveUp: string; rankingMoveDown: string; rankingMoved: string;
  rightsLinkLabel: string; rightsKeepPrivate: string;
  otpTitle: string; otpHint: string; otpRequest: string; otpResend: string; otpCodeLabel: string; otpVerify: string; otpSent: string; otpIncorrectAttempts: string;
  otpCodeShort: string; otpResent: string; otpNotResent: string; otpResendIn: string;
  resumeSave: string; resumeEmailLabel: string; resumeSend: string; resumeSent: string; resumeAlready: string; resumeNoMail: string;
  editAnswers: string; editSaved: string; newRightsLink: string; newRightsLinkHint: string;
  linkUsedTitle: string; recipientSubmitted: string;
  assistFix: string; assistBusy: string; assistUndo: string; assistFailed: string; emailSuggest: string;
  phoneCountry: string; focusProgressPercent: string; uploadPending: string; uploadExpired: string; signatureExpired: string;
  errors: Record<string, string>;
}
export const DEFAULT_STRINGS: Strings = {
  next: "Next", back: "Back", submit: "Submit", submitting: "Submitting…", start: "Start", continue: "Continue", required: "Required", optional: "Optional",
  saving: "Saving…", saved: "Saved", offline: "Offline. Saved on this device", saveError: "Couldn't save. Retrying",
  progress: "Page {page} of {total}", focusProgress: "Question {current} of {total}", enterHint: "press Enter",
  thankYou: "Thank you", closed: "This form is closed.", unavailable: "This form isn't reachable right now.", retry: "Try again", yes: "Yes", no: "No",
  other: "Other", otherPlaceholder: "Please specify",
  passwordTitle: "This form is password-protected.", passwordLabel: "Password", passwordSubmit: "Continue",
  uploadAdd: "Add file", uploadUploading: "Uploading…", uploadFailed: "Upload failed.", uploadRetry: "Retry", uploadRemove: "Remove",
  signatureDraw: "Draw your signature", signatureClear: "Clear", signatureDone: "Done",
  signatureHint: "A drawn acknowledgement, not a legally sealed e-signature. Use Corsac Sign for that.",
  signaturePreview: "Signatures can't be saved in preview.",
  signatureTooMany: "A signature is already being saved. Try again in a moment.",
  signatureModeLabel: "How you would like to sign", signatureTabType: "Type", signatureTabDraw: "Draw", signatureTabUpload: "Upload",
  signatureTypeLabel: "Your signature", signatureTypePlaceholder: "Your name", signatureFontLabel: "Signature style",
  signatureUploadPrompt: "Drop a photo of your signature", signatureUploadBrowse: "or click to browse",
  signatureUploadReading: "Reading…",
  signatureUploadHint: "Sign on plain paper and photograph it straight on. The paper is removed for you.",
  signatureUploadPreviewAlt: "Your uploaded signature",
  signatureUploadErrors: {
    "wrong-type": "That file is not an image. Use a PNG, JPEG, or WebP.",
    "too-large": "That image is over 25 MB. Try a smaller photo.",
    unreadable: "That image could not be opened. Try a different file.",
    "no-ink": "No signature found. Photograph a signature on plain paper, filling the frame.",
    "too-dark": "That photo is too dark to separate the ink. Try again in better light.",
    "too-detailed": "That image is too detailed to store. Crop it closer to the signature.",
  },
  signaturePhoneLink: "Sign on my phone instead", signaturePhoneTitle: "Scan with your phone",
  signaturePhoneNote: "Draw on your phone, then come back here to accept it. The code works once and expires in ten minutes.",
  signaturePhoneCancel: "Cancel",
  signaturePhoneArrivedTitle: "A signature arrived from your phone",
  signaturePhoneArrivedNote: "Check it before you accept. Anything drawn on a phone that scanned your code arrives here, so accept it only if it is yours.",
  signaturePhoneDiscard: "Discard", signaturePhoneUse: "Use this signature",
  signaturePhonePreviewAlt: "The signature drawn on your phone",
  signaturePhoneFailed: "Couldn't reach your phone. Try again.",
  signaturePhoneUnavailable: "Signing on a phone needs this form to be served over HTTPS.",
  signatureSigned: "Saved with your answers. Clear to sign again.", signatureSignedAlt: "Your saved signature",
  addressLine1: "Address line 1", addressLine2: "Address line 2", addressCity: "City",
  addressRegion: "Region", addressPostal: "Postal code", addressCountry: "Country",
  rankingMoveUp: "Move {label} up", rankingMoveDown: "Move {label} down",
  rankingMoved: "{label} moved to position {position} of {total}",
  rightsLinkLabel: "View, download or delete your answers",
  rightsKeepPrivate: "Keep this link private: anyone with it can view or delete your answers.",
  otpTitle: "Confirm it's you", otpHint: "We'll email a six-digit code to {email}.", otpRequest: "Email me a code",
  otpResend: "Send a new code", otpCodeLabel: "Six-digit code", otpVerify: "Continue", otpSent: "Code sent.",
  otpIncorrectAttempts: "Incorrect code. {attempts} left.",
  otpCodeShort: "Enter all six digits of the code.", otpResent: "New code sent. Check your inbox.",
  otpNotResent: "We sent a code less than a minute ago. Use that one, or ask again shortly.",
  otpResendIn: "Send a new code in {seconds}s",
  resumeSave: "Save and continue later", resumeEmailLabel: "Your email address", resumeSend: "Email me a resume link",
  resumeSent: "Check your inbox: the link continues this exact response.", resumeAlready: "This response was already submitted.",
  resumeNoMail: "This form can't send email, so nothing was sent. Keep this link to continue this exact response:",
  editAnswers: "Edit your answers", editSaved: "Your changes are saved. This page has a new private link, and the old one no longer works.", newRightsLink: "Your new private link", newRightsLinkHint: "Save it now: it is the only way back to these answers, and it is not emailed to you.",
  linkUsedTitle: "This link has been used", recipientSubmitted: "You've already submitted this form.",
  assistFix: "Fix spelling & grammar", assistBusy: "Fixing…", assistUndo: "Undo edit", assistFailed: "Couldn't fix that. Try again.",
  emailSuggest: "Did you mean {suggestion}?",
  phoneCountry: "Country calling code",
  focusProgressPercent: "{percent}% done",
  uploadPending: "A file hasn't finished uploading. Wait for it, retry it, or remove it.",
  uploadExpired: "A file you added earlier has been deleted, because it is only kept for a few days before you submit. Add it again.",
  signatureExpired: "Your earlier signature has been deleted, because it is only kept for a few days before you submit. Sign again.",
  errors: {
    required_missing: "This field is required.", hidden_field_answered: "This field isn't part of the form right now.", type_mismatch: "That doesn't look right.",
    too_short: "Too short.", too_long: "Too long.", pattern: "Doesn't match the expected format.", out_of_range: "Out of range.", date_range: "Date is outside the allowed range.",
    too_few: "Choose more options.", too_many: "Choose fewer options.", invalid_email: "Enter a valid email address.", invalid_url: "Enter a valid web address.", invalid_phone: "Enter a full phone number, including the area code.",
    invalid_option: "Choose one of the options.", unknown_field: "Unexpected answer.", version_withdrawn: "This version of the form was withdrawn, so it no longer takes answers. Reload to see the form as it is now.", version_changed: "This form was updated. Please reload; your answers are kept.",
    form_closed: "This form is closed.", rate_limited: "Too many requests. Wait a moment and try again.", origin_not_allowed: "This page isn't allowed to use the form.",
    draft_not_found: "We couldn't find your draft.", answers_too_large: "Your answers are too large to submit.",
    already_submitted: "This form has already been submitted.", invalid_body: "That request wasn't understood.",
    mail_off: "This form can't send email, so nothing was sent. Ask whoever sent you the form.",
    unknown_page: "That page couldn't be found.", http_error: "Something went wrong. Please try again.",
    bad_content_type: "That request's content type isn't supported.", invalid_json: "That request wasn't understood.",
    payload_too_large: "That request is too large.",
    password_required: "Enter the password to open this form.", password_incorrect: "That password isn't right.",
    not_password_protected: "This form doesn't need a password.", form_not_found: "This form doesn't exist or isn't published.",
    upload_too_large: "This file is too large.", upload_type_mismatch: "This file type isn't accepted here.",
    upload_quota: "This form can't accept more files right now.", upload_field_invalid: "Files aren't accepted for this question.",
    uploads_closed: "This form's file uploads have closed. You can still submit without new files.",
    upload_expired: "This upload timed out. Try again.", upload_incomplete: "This upload didn't finish. Try again.",
    upload_completed: "This upload is already complete.", upload_not_found: "We couldn't find this upload.",
    upload_part_out_of_order: "This upload arrived out of order. Try again.", upload_part_size: "This upload part has the wrong size. Try again.",
    upload_too_early: "This upload isn't ready yet. Try again.",
    handoff_unavailable: "Signing on a phone needs this form to be served over HTTPS.",
    handoff_not_found: "That code isn't valid. It may have expired or been used.",
    handoff_not_captured: "Nothing has arrived from your phone yet.",
    captcha_required: "Please complete the verification, then submit again.",
    rights_not_found: "This link isn't valid.", response_deleted: "These answers have been deleted.",
    response_not_found: "We couldn't find this response.",
    file_not_found: "This file is no longer available.",
    recipient_not_found: "This link isn't valid.", link_used: "This link has already been used.", recipient_expired: "This link has expired.",
    recipient_withdrawn: "This invitation was withdrawn.",
    otp_required: "Confirm your email to continue.",
    respondent_session_expired: "Your session expired. Confirm your email to continue. Your answers are safe.",
    otp_incorrect: "That code isn't right.", otp_expired: "That code has expired. Request a new one.",
    otp_locked: "Too many attempts. Try again in a few minutes.", otp_limit: "Code limit reached. Try again tomorrow.",
    editing_disabled: "Editing is closed for this response.", resume_limit: "Resume-link limit reached for now.",
    email_invalid: "That doesn't look like an email address.", email_disposable: "Disposable email addresses can't receive resume links.",
    email_limited: "Email is paused on this server. Try again later.",
    // Rule-stating variants, picked by errorMessage() when the field carries the rule.
    required_choice: "Choose an option.", required_matrix: "Answer at least one row of the table.", required_file: "Add a file.", required_address: "Enter an address.",
    not_a_number: "Enter a number, like 12 or 1.5.", invalid_date: "Enter a full date.",
    out_of_range_between: "Enter a number from {min} to {max}.", out_of_range_min: "Enter a number of {min} or more.", out_of_range_max: "Enter a number of {max} or less.",
    too_short_min: "Use at least {min} characters.", too_long_max: "Use {max} characters or fewer.",
    too_few_min: "Choose at least {min}.", too_many_max: "Choose up to {max}.", too_many_files: "Add up to {max} files.",
    date_range_between: "Choose a date from {min} to {max}.", date_range_min: "Choose a date on or after {min}.", date_range_max: "Choose a date on or before {max}.",
    ai_unavailable: "AI help isn't available right now.", assist_unsupported_field: "AI help isn't available for this field.",
  },
};

export function formatString(template: string, vars: Record<string, string | number>): string {
  return template.replace(/\{([A-Za-z0-9_]+)\}/g, (token, name: string) =>
    Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name]) : token,
  );
}

export const STRINGS_TABLES: Record<string, Strings> = { en: DEFAULT_STRINGS };

export function resolveStrings(locale: string): Strings {
  return STRINGS_TABLES[locale] ?? STRINGS_TABLES[locale.split("-")[0]] ?? STRINGS_TABLES.en;
}

const CHOICE_ANSWERS = new Set<Field["type"]>(["select", "multi_select", "yes_no", "rating", "opinion_scale", "picture_choice", "matrix", "ranking"]);

function fmtNumber(n: number, locale: string): string {
  try { return new Intl.NumberFormat(locale).format(n); } catch { return String(n); }
}
function fmtDate(iso: string, locale: string): string {
  try { return new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: "UTC" }).format(new Date(`${iso}T00:00:00Z`)); } catch { return iso; }
}

/**
 * A host table missing a variant falls back to the plain code's copy, so overriding `errors.out_of_range` alone
 * still takes effect.
 */
export function errorMessage(f: Field, code: string, s: Strings, locale = "en"): string {
  if (f.validation.message) return f.validation.message;
  const v = f.validation;
  const pick = (key: string, vars: Record<string, string | number> = {}) => s.errors[key] ? formatString(s.errors[key], vars) : null;
  const between = (base: string, min: string | undefined, max: string | undefined) =>
    min !== undefined && max !== undefined ? pick(`${base}_between`, { min, max })
      : min !== undefined ? pick(`${base}_min`, { min })
        : max !== undefined ? pick(`${base}_max`, { max }) : null;
  const num = (n: number | undefined) => n === undefined ? undefined : fmtNumber(n, locale);
  const date = (d: string | undefined) => d === undefined ? undefined : fmtDate(d, locale);
  let specific: string | null = null;
  switch (code) {
    case "required_missing":
      specific = f.type === "matrix" ? pick("required_matrix") : CHOICE_ANSWERS.has(f.type) ? pick("required_choice") : f.type === "file_upload" ? pick("required_file") : f.type === "address" ? pick("required_address") : null;
      break;
    case "type_mismatch":
      specific = f.type === "number" ? pick("not_a_number") : f.type === "date" ? pick("invalid_date") : null;
      break;
    case "out_of_range":
      specific = between("out_of_range", num(f.scale?.min ?? v.min), num(f.scale?.max ?? v.max));
      break;
    case "date_range":
      specific = between("date_range", date(v.minDate), date(v.maxDate));
      break;
    case "too_short":
      if (v.minLength !== undefined) specific = pick("too_short_min", { min: v.minLength });
      break;
    case "too_long": {
      const max = f.type === "long_text" ? Math.min(v.maxLength ?? LIMITS.longTextChars, LIMITS.longTextChars) : (v.maxLength ?? LIMITS.defaultMaxLength);
      specific = pick("too_long_max", { max: fmtNumber(max, locale) });
      break;
    }
    case "too_few":
      if (v.minSelections !== undefined) specific = pick("too_few_min", { min: v.minSelections });
      break;
    case "too_many":
      if (f.type === "file_upload" && v.maxFiles !== undefined) specific = pick("too_many_files", { max: v.maxFiles });
      else if (v.maxSelections !== undefined) specific = pick("too_many_max", { max: v.maxSelections });
      break;
  }
  return specific ?? s.errors[code] ?? s.errors.http_error ?? code;
}
