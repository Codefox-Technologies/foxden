import { BOOKING_REF_MAX, BOOKING_REF_SHAPE } from "@codefox/shared/contracts/growth-arctic.ts";
import { describe, expect, it, vi } from "vitest";
import { bookingRef, readBookingRef } from "@/lib/outbound/arctic";
import { bookingRefOf, emailBookUrl, readBookingSource, readBookToken, withRef } from "./links";

vi.hoisted(() => {
  Object.assign(process.env, { DATABASE_URL: "postgres://growth_app:x@127.0.0.1:5432/growth", APP_SECRET: "booking-links-secret-0123456789abcdef", BASE_URL: "https://growth.example.test" });
});

const EMAIL = { campaignId: "cmp_0123456789abcdef", contactId: "con_0123456789abcdef", memberId: "usr_0123456789abcdef" };

describe("booking links", () => {
  it("an email's address reads back to its campaign, reader and member, and a changed character fails it", () => {
    const url = emailBookUrl(EMAIL, "http://growth.example.test/");
    expect(url.startsWith("https://growth.example.test/book/cmp_0123456789abcdef.con_0123456789abcdef.usr_0123456789abcdef.")).toBe(true);
    const token = url.slice(url.indexOf("/book/") + 6);
    expect(readBookToken(token)).toEqual({ from: "email", ...EMAIL });
    expect(readBookToken(token.replace("usr_0123456789abcdef", "usr_fedcba9876543210"))).toBeNull();
    expect(readBookToken(token.replace("con_0123456789abcdef", "con_fedcba9876543210"))).toBeNull();
    expect(readBookToken(`${token.slice(0, -1)}${token.endsWith("A") ? "B" : "A"}`)).toBeNull();
  });

  it("a page's address names its page and block, and anything else is not a booking link", () => {
    expect(readBookToken("pag_0123456789abcdef.book0001")).toEqual({ from: "page", pageId: "pag_0123456789abcdef", blockId: "book0001" });
    for (const bad of ["", "preview", "-", "cmp_0123456789abcdef.book0001", "pag_0123456789abcdef.BOOK", "pag_0123456789abcdef", "a.b.c", "pag_0123456789abcdef.book0001.extra"]) expect([bad, readBookToken(bad)]).toEqual([bad, null]);
  });

  it("a reference fits what Arctic keeps, names where the booking came from, and is read only when this server signed it", () => {
    const fromEmail = bookingRefOf({ campaignId: EMAIL.campaignId, contactId: EMAIL.contactId });
    const fromPage = bookingRefOf({ pageId: "pag_0123456789abcdef" });
    for (const ref of [fromEmail, fromPage]) {
      expect(BOOKING_REF_SHAPE.test(ref)).toBe(true);
      expect(ref.length).toBeLessThanOrEqual(BOOKING_REF_MAX);
    }
    expect(readBookingSource(fromEmail)).toEqual({ campaignId: EMAIL.campaignId, contactId: EMAIL.contactId });
    expect(readBookingSource(fromPage)).toEqual({ pageId: "pag_0123456789abcdef" });
    expect(readBookingSource(`${fromEmail.slice(0, -1)}${fromEmail.endsWith("A") ? "B" : "A"}`)).toBeNull();
    expect(readBookingSource(fromEmail.replace("con_0123456789abcdef", "con_fedcba9876543210"))).toBeNull();
    for (const bad of [null, undefined, "", "a.b", "cmp_0123456789abcdef.0.x"]) expect(readBookingSource(bad)).toBeNull();
    expect(readBookingSource(bookingRef("enr_0123456789abcdef"))).toBeNull();
    expect(readBookingRef(fromEmail)).toBeNull();
    expect(readBookingRef(fromPage)).toBeNull();
  });

  it("puts the reference on the member's booking page, in place of any it carried, keeping the rest of the address", () => {
    const url = new URL(withRef("https://meet.larkmoor.example/b/tom-intro?utm=x&ref=old", { pageId: "pag_0123456789abcdef" }));
    expect(url.origin + url.pathname).toBe("https://meet.larkmoor.example/b/tom-intro");
    expect(url.searchParams.get("utm")).toBe("x");
    expect(url.searchParams.getAll("ref")).toEqual([bookingRefOf({ pageId: "pag_0123456789abcdef" })]);
  });
});
