/**
 * 0080: the call-handling settings an admin sets on Settings → Queue that apply to the whole tenant, with their bounds and
 * the defaults a fresh install starts with (each the value Cape used before it was a setting). Pure, so the admin page,
 * the API's validation and the engine read one definition; the database's CHECKs hold the same bounds.
 *
 *  - **Voicemail length**: the longest message a caller can leave. 600 s is the voicemail plan's own bound
 *    (`lib/engine/plan/voicemail.ts`); 30 s is the shortest message anyone could leave a number and a reason in.
 *  - **Wrap-up**: how long after a call an agent stays in wrap-up, unless she records it sooner. While she is in it she
 *    still staffs the line (MW-2), is busy to transfers and to the power dialler, shows as "Wrap-up" on Team, and
 *    Reports counts the time as her wrap. Past it Cape treats her as free again.
 */
export const VOICEMAIL_LENGTH_LIMITS = { min: 30, max: 600, default: 120 } as const;
export const WRAPUP_LIMITS = { min: 30, max: 1800, default: 300 } as const;
