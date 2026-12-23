/**
 * Pure, so the admin page, the API's validation and the engine read one definition; the database's CHECKs hold the
 * same bounds. 600 s is the voicemail plan's own bound. In wrap-up an agent still staffs the line but is busy to
 * transfers and to the power dialler; past it Cape treats her as free.
 */
export const VOICEMAIL_LENGTH_LIMITS = { min: 30, max: 600, default: 120 } as const;
export const WRAPUP_LIMITS = { min: 30, max: 1800, default: 300 } as const;
