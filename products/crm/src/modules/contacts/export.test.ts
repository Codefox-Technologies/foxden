import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { contactsToCsv, toCsv } from "./export";

describe("toCsv", () => {
  it("leaves plain fields unquoted", () => {
    expect(toCsv(["a", "b"], [["1", "2"]])).toBe("a,b\r\n1,2");
  });

  it("quotes and escapes fields with comma, quote or newline", () => {
    expect(toCsv(["h"], [['a,b']])).toBe('h\r\n"a,b"');
    expect(toCsv(["h"], [['say "hi"']])).toBe('h\r\n"say ""hi"""');
    expect(toCsv(["h"], [["line1\nline2"]])).toBe('h\r\n"line1\nline2"');
  });

  it("neutralizes fields a spreadsheet would evaluate as a formula", () => {
    expect(toCsv(["h"], [["=1+1"]])).toBe("h\r\n'=1+1");
    expect(toCsv(["h"], [["+cmd|calc"]])).toBe("h\r\n'+cmd|calc");
    expect(toCsv(["h"], [["-2+HYPERLINK(A1)"]])).toBe("h\r\n'-2+HYPERLINK(A1)");
    expect(toCsv(["h"], [["@SUM(A1)"]])).toBe("h\r\n'@SUM(A1)");
    expect(toCsv(["h"], [["\tlead"]])).toBe("h\r\n'\tlead");
    // The classic DDE payload: prefixed AND still quoted for its comma.
    expect(toCsv(["h"], [['=cmd|\' /c calc\'!A0,x']])).toBe('h\r\n"\'=cmd|\' /c calc\'!A0,x"');
    // A leading CR both trips the prefix and forces the quote.
    expect(toCsv(["h"], [["\rx"]])).toBe('h\r\n"\'\rx"');
  });

  it("leaves a formula character that is not leading alone", () => {
    expect(toCsv(["h"], [["a=b"]])).toBe("h\r\na=b");
  });

  it("leaves phone numbers alone — digits after the sign cannot execute", () => {
    expect(toCsv(["h"], [["+971501234567"]])).toBe("h\r\n+971501234567");
    expect(toCsv(["h"], [["+1 (555) 010-9999"]])).toBe("h\r\n+1 (555) 010-9999");
    expect(toCsv(["h"], [["-42"]])).toBe("h\r\n-42");
  });
});

describe("contactsToCsv", () => {
  // Created is an instant, written on the business clock: pinned to production's zone.
  beforeEach(() => vi.stubEnv("BUSINESS_TIMEZONE", "Asia/Dubai"));
  afterEach(() => vi.unstubAllEnvs());

  it("renders a header row and null-safe fields", () => {
    const csv = contactsToCsv([
      {
        firstName: "Amina",
        lastName: null,
        jobTitle: "CTO",
        email: "a@x.com",
        phone: null,
        directPhone: null,
        hqPhone: null,
        linkedinUrl: null,
        companyName: "Acme, Inc",
        source: "website",
        preferredLanguage: "en",
        createdAt: new Date("2026-07-27T00:00:00.000Z"),
      },
    ]);
    const [header, row] = csv.split("\r\n");
    expect(header).toBe(
      "First name,Last name,Job title,Email,Mobile,Direct phone,HQ phone,LinkedIn,Company,Source,Language,Created",
    );
    // "Acme, Inc" has a comma → quoted; empty last name / numbers / LinkedIn stay empty.
    expect(row).toBe('Amina,,CTO,a@x.com,,,,,"Acme, Inc",website,en,2026-07-27T04:00:00+04:00');
  });
});
