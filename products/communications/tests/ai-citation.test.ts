import { describe, expect, it } from "vitest";
import { quoteMatchesChunk } from "@/lib/ai/validation";

const chunk = "Password Query\nStudents must visit the ICT help desk.\n\nVacation operating hours: All library branches:\nMonday to Friday 08:00 to 16:30.\nWeekends: closed.";

describe("citation quote matching", () => {
  it("matches an exact substring, as before", () => {
    expect(quoteMatchesChunk("Students must visit the ICT help desk.", chunk)).toBe(true);
  });
  it("matches a condensed quote when at least 80% of its words appear in the chunk", () => {
    // 5 of 6 words occur ("all" does not): 83% coverage passes.
    expect(quoteMatchesChunk("Registration opens for all returning students", "Registration for returning students opens in February.")).toBe(true);
  });
  it("rejects a quote below 80% word coverage", () => {
    expect(quoteMatchesChunk("Registration opens at the campus gym in March", "Registration for returning students opens in February.")).toBe(false);
    expect(quoteMatchesChunk("Completely unrelated words about something else", chunk)).toBe(false);
  });
  it("rejects a condensed quote whose numbers are not the chunk's", () => {
    const hours = "Main library: Monday to Friday 08:00 to 16:30. Saturday 09:00 to 13:00. Sunday closed.";
    expect(quoteMatchesChunk("Main library Monday to Friday 08:00 to 20:00", hours)).toBe(false);
    expect(quoteMatchesChunk("Main library Saturday 09:00 to 17:00", hours)).toBe(false);
    expect(quoteMatchesChunk("Main library Saturday from 9 to 13", hours)).toBe(false);
    // An honest condensation keeps its numbers and still passes.
    expect(quoteMatchesChunk("Main library Monday Friday 08:00 16:30, Saturday 09:00 13:00", hours)).toBe(true);
  });
  it("rejects a non-substring quote of fewer than three content words, however close", () => {
    expect(quoteMatchesChunk("Pasword Querry", chunk)).toBe(false);
    expect(quoteMatchesChunk("ICT help desk", chunk)).toBe(true); // still an exact substring
  });
  it("rejects blank quotes", () => {
    expect(quoteMatchesChunk("", chunk)).toBe(false);
    expect(quoteMatchesChunk("   ", chunk)).toBe(false);
    expect(quoteMatchesChunk(`"""`, chunk)).toBe(false);
  });
});
