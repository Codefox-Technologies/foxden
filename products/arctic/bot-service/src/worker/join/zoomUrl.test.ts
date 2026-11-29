import { describe, expect, it } from "vitest";
import { normalizeZoomJoinUrl, zoomMeetingId } from "./zoomUrl.js";

describe("normalizeZoomJoinUrl", () => {
  it("rewrites a /j/ invite link onto the web client, keeping the passcode", () => {
    expect(normalizeZoomJoinUrl("https://us02web.zoom.us/j/89012345678?pwd=Xy9")).toBe(
      "https://us02web.zoom.us/wc/join/89012345678?pwd=Xy9",
    );
  });

  it("rewrites webinar (/w/) and host-start (/s/) links the same way", () => {
    expect(normalizeZoomJoinUrl("https://zoom.us/w/89012345678?tk=abc&pwd=Xy9")).toBe(
      "https://zoom.us/wc/join/89012345678?tk=abc&pwd=Xy9",
    );
    expect(normalizeZoomJoinUrl("https://zoom.us/s/89012345678")).toBe(
      "https://zoom.us/wc/join/89012345678",
    );
  });

  it("folds the older /wc/<id>/join spelling onto the current route", () => {
    expect(normalizeZoomJoinUrl("https://zoom.us/wc/89012345678/join?pwd=Xy9")).toBe(
      "https://zoom.us/wc/join/89012345678?pwd=Xy9",
    );
  });

  it("leaves an already-normalized web-client link alone", () => {
    const url = "https://zoom.us/wc/join/89012345678?pwd=Xy9";
    expect(normalizeZoomJoinUrl(url)).toBe(url);
  });

  it("unwraps the zoommtg:// deep link people paste out of invites", () => {
    expect(normalizeZoomJoinUrl("zoommtg://zoom.us/join?confno=89012345678&pwd=Xy9")).toBe(
      "https://zoom.us/wc/join/89012345678?pwd=Xy9",
    );
  });

  it("leaves personal-link rooms to Zoom's own redirect", () => {
    const url = "https://zoom.us/my/adalovelace";
    expect(normalizeZoomJoinUrl(url)).toBe(url);
  });

  it.each([
    "https://meet.google.com/abc-defg-hij",
    // Ends with "zoom.us" but is not a zoom.us host — a lookalike must never be
    // rewritten into something that looks like a trusted join link.
    "https://evilzoom.us/j/89012345678",
    "not a url at all",
    "https://zoom.us/j/12",
  ])("returns %j unchanged", (input) => {
    expect(normalizeZoomJoinUrl(input)).toBe(input);
  });
});

describe("zoomMeetingId", () => {
  it("reads the id out of every join shape", () => {
    expect(zoomMeetingId("https://zoom.us/j/89012345678?pwd=Xy9")).toBe("89012345678");
    expect(zoomMeetingId("https://zoom.us/wc/join/89012345678")).toBe("89012345678");
    expect(zoomMeetingId("https://zoom.us/wc/89012345678/join")).toBe("89012345678");
  });

  it("never leaks the passcode, and answers null when there is no id", () => {
    const id = zoomMeetingId("https://zoom.us/j/89012345678?pwd=secret");
    expect(id).not.toContain("secret");
    expect(zoomMeetingId("https://zoom.us/my/adalovelace")).toBeNull();
    expect(zoomMeetingId("https://meet.google.com/abc-defg-hij")).toBeNull();
  });
});

describe("normalizeZoomJoinUrl — the host's own web-client tab", () => {
  it("joins as a guest from the /wc/<id>/start link copied out of the host's address bar", () => {
    expect(
      normalizeZoomJoinUrl("https://app.zoom.us/wc/83007976978/start?ref_from=launch&fromPWA=1&pwd=Xy9"),
    ).toBe("https://app.zoom.us/wc/join/83007976978?ref_from=launch&fromPWA=1&pwd=Xy9");
    expect(zoomMeetingId("https://app.zoom.us/wc/83007976978/start?pwd=Xy9")).toBe("83007976978");
  });

  it("folds the bare /wc/<id> path onto the join route too", () => {
    expect(normalizeZoomJoinUrl("https://app.zoom.us/wc/83007976978?pwd=Xy9")).toBe(
      "https://app.zoom.us/wc/join/83007976978?pwd=Xy9",
    );
  });
});
