import { describe, expect, it } from "vitest";
import { meetingUrlInText } from "./calendar-shared";

describe("meetingUrlInText", () => {
  it("finds a Teams link in invite text and drops trailing punctuation", () => {
    const link = "https://teams.microsoft.com/l/meetup-join/19%3ameeting_abc%40thread.v2/0";
    expect(meetingUrlInText(`Join here: ${link}).`)).toBe(link);
  });

  it("returns null when the text holds no meeting link", () => {
    expect(meetingUrlInText("Agenda: https://example.com/doc.")).toBeNull();
    expect(meetingUrlInText(undefined)).toBeNull();
  });

  it("skips a link-shaped run longer than a meeting link without spending time on it", () => {
    const hostile = "https://teams.microsoft.com/" + ")".repeat(100_000) + "a";
    const started = performance.now();
    expect(meetingUrlInText(hostile)).toBeNull();
    expect(performance.now() - started).toBeLessThan(100);
  });

  it("still finds a real link after an over-long run", () => {
    const link = "https://zoom.us/j/1234567890";
    const hostile = "https://zoom.us/" + ")".repeat(50_000) + "a";
    expect(meetingUrlInText(`${hostile} ${link}`)).toBe(link);
  });
});
