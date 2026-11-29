import { describe, expect, it } from "vitest";
import {
  clockTime,
  formatDate,
  formatDateTime,
  formatRelativeTime,
} from "../src/format/index.ts";

const NOW = new Date(2026, 8, 10, 14, 5, 0); // Thu 14:05 local
const at = (seconds: number) => new Date(NOW.getTime() + seconds * 1000);

describe("formatRelativeTime", () => {
  it("reads both directions, with 'just now' under a minute", () => {
    expect(formatRelativeTime(at(-20), { now: NOW })).toBe("just now");
    expect(formatRelativeTime(at(20), { now: NOW })).toBe("now");
    expect(formatRelativeTime(at(-5 * 60), { now: NOW })).toBe("5 minutes ago");
    expect(formatRelativeTime(at(3 * 3600), { now: NOW })).toBe("in 3 hours");
    expect(formatRelativeTime(at(-86_400), { now: NOW })).toBe("yesterday");
    expect(formatRelativeTime(at(3 * 86_400), { now: NOW })).toBe("in 3 days");
    expect(formatRelativeTime(at(-60 * 86_400), { now: NOW })).toBe("2 months ago");
    expect(formatRelativeTime(at(-800 * 86_400), { now: NOW })).toBe("2 years ago");
  });

  it("speaks the locale, and prints a dash for nothing", () => {
    expect(formatRelativeTime(at(-2 * 3600), { now: NOW, locale: "fr" })).toBe("il y a 2 heures");
    expect(formatRelativeTime(at(-5), { now: NOW, locale: "fr" })).toBe("maintenant");
    expect(formatRelativeTime(null)).toBe("—");
    expect(formatRelativeTime("not a date")).toBe("—");
  });
});

describe("dates", () => {
  const d = new Date(Date.UTC(2026, 8, 10, 14, 5));
  it("uses the house format: en-GB, day first, 24-hour", () => {
    expect(formatDate(d, { timeZone: "UTC" })).toMatch(/^10 Sept? 2026$/);
    expect(formatDateTime(d, { timeZone: "UTC" })).toMatch(/^10 Sept? 2026, 14:05$/);
    expect(clockTime(d, { timeZone: "UTC" })).toBe("14:05");
    expect(formatDate(null)).toBe("—");
  });

  it("names the zone of a time when asked, and never of a bare date", () => {
    expect(formatDateTime(d, { timeZone: "UTC", zone: true })).toMatch(/^10 Sept? 2026, 14:05 UTC$/);
    expect(formatDateTime(d, { timeZone: "Europe/Paris", zone: true })).toMatch(/^10 Sept? 2026, 16:05 Europe\/Paris$/);
    expect(clockTime(d, { timeZone: "UTC", zone: true })).toBe("14:05 UTC");
    expect(formatDate(d, { timeZone: "UTC", zone: true })).toMatch(/^10 Sept? 2026$/);
    expect(formatDateTime(null, { zone: true })).toBe("—");
  });

  it("renders in the zone it is given", () => {
    expect(clockTime(d, { timeZone: "Europe/Paris" })).toBe("16:05");
  });
});

