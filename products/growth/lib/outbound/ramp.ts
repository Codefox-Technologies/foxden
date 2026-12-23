/**
 * The cap on a day is `min(ceiling, start + step * weeks)`, where `weeks` is the whole weeks since it first sent,
 * less the weeks a self-pause put it back. No mailbox ever passes 100 a day (the providers' limits). Pure.
 */

export const MAILBOX_CEILING_MAX = 100;

export interface RampSettings {
  start: number;
  step: number;
  ceiling: number;
}

export interface RampMailbox {
  /** Null for the workspace's. */
  ceiling: number | null;
  /** `YYYY-MM-DD`, UTC; null for a mailbox that has not sent yet. */
  startedOn: string | null;
  /** Weeks its self-pauses put it back. */
  weeksBack: number;
}

const DAY_MS = 86_400_000;
/** A UTC day (`YYYY-MM-DD`) as a whole number of days since 1970: the day sums of this ramp and the domains' (`lib/mail/ramp.ts`). */
export const dayNumber = (day: string): number => Math.floor(Date.parse(`${day}T00:00:00Z`) / DAY_MS);

/** 0 when `day` is not after it. */
export const wholeWeeksBetween = (startedOn: string, day: string): number => Math.floor(Math.max(0, dayNumber(day) - dayNumber(startedOn)) / 7);

export const utcDay = (at: Date): string => at.toISOString().slice(0, 10);

/** Never below 0. */
export function rampWeeks(mailbox: Pick<RampMailbox, "startedOn" | "weeksBack">, day: string): number {
  if (!mailbox.startedOn) return 0;
  return Math.max(0, wholeWeeksBetween(mailbox.startedOn, day) - mailbox.weeksBack);
}

/** The mailbox's own, else the workspace's, never above 100. */
export const ceilingOf = (settings: RampSettings, mailbox: Pick<RampMailbox, "ceiling">): number => Math.min(mailbox.ceiling ?? settings.ceiling, MAILBOX_CEILING_MAX);

export function capFor(settings: RampSettings, mailbox: RampMailbox, day: string): number {
  const ceiling = ceilingOf(settings, mailbox);
  return Math.max(0, Math.min(ceiling, settings.start + settings.step * rampWeeks(mailbox, day)));
}

export function rampWords(settings: RampSettings, mailbox: RampMailbox, day: string): string {
  const cap = capFor(settings, mailbox, day);
  const ceiling = ceilingOf(settings, mailbox);
  if (cap >= ceiling || settings.step === 0) return `${cap} a day`;
  return `Week ${rampWeeks(mailbox, day) + 1}: ${cap} a day, rising by ${settings.step} a week to ${ceiling}`;
}
