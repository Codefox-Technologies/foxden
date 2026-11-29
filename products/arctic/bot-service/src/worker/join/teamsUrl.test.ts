import { describe, expect, it } from "vitest";
import { normalizeTeamsJoinUrl } from "./teamsUrl.js";

describe("normalizeTeamsJoinUrl", () => {
  it("rewrites a classic work/school link into the direct v2 join route", () => {
    expect(
      normalizeTeamsJoinUrl(
        "https://teams.microsoft.com/l/meetup-join/19%3ameeting_abc%40thread.v2/0" +
          "?context=%7B%22Tid%22%3A%22tenant%22%2C%22Oid%22%3A%22organizer%22%7D",
      ),
    ).toBe(
      "https://teams.microsoft.com/v2/?meetingjoin=true#/l/meetup-join/" +
        "19%3ameeting_abc%40thread.v2/0?context=%7B%22Tid%22%3A%22tenant%22%2C%22Oid%22%3A%22organizer%22%7D&anon=true",
    );
  });

  it("keeps classic-link query parameters beyond context", () => {
    expect(
      normalizeTeamsJoinUrl(
        "https://teams.microsoft.com/l/meetup-join/19:meeting_abc@thread.v2/0?context=ctx&foo=bar",
      ),
    ).toBe(
      "https://teams.microsoft.com/v2/?meetingjoin=true#/l/meetup-join/19:meeting_abc@thread.v2/0?context=ctx&foo=bar&anon=true",
    );
  });

  it("rewrites a work/school meeting-id link", () => {
    expect(
      normalizeTeamsJoinUrl("https://teams.microsoft.com/meet/1234567890123?p=secret"),
    ).toBe(
      "https://teams.microsoft.com/v2/?meetingjoin=true#/meet/1234567890123?p=secret&anon=true",
    );
  });

  it("adds the anonymous flag to a consumer link without changing its host", () => {
    expect(
      normalizeTeamsJoinUrl("https://teams.live.com/meet/1234567890123?p=secret"),
    ).toBe("https://teams.live.com/meet/1234567890123?p=secret&anon=true");
  });

  it("does not duplicate an existing anonymous flag", () => {
    expect(
      normalizeTeamsJoinUrl("https://teams.live.com/meet/1234567890123?p=secret&anon=true"),
    ).toBe("https://teams.live.com/meet/1234567890123?p=secret&anon=true");
  });

  it("forces an existing anonymous flag on", () => {
    expect(
      normalizeTeamsJoinUrl("https://teams.live.com/meet/1234567890123?p=secret&anon=false"),
    ).toBe("https://teams.live.com/meet/1234567890123?p=secret&anon=true");
  });

  it("collapses duplicate anonymous flags to one true value", () => {
    expect(
      normalizeTeamsJoinUrl(
        "https://teams.live.com/meet/1234567890123?anon=false&p=secret&anon=false",
      ),
    ).toBe("https://teams.live.com/meet/1234567890123?p=secret&anon=true");
  });

  it("unwraps launcher routes before normalizing", () => {
    const embedded =
      "/_#/meet/1234567890123?p=secret";
    const wrapped =
      "https://teams.microsoft.com/dl/launcher/launcher.html?url=" +
      encodeURIComponent(embedded) +
      "&type=meetup-join";

    expect(normalizeTeamsJoinUrl(wrapped)).toBe(
      "https://teams.microsoft.com/v2/?meetingjoin=true#/meet/1234567890123?p=secret&anon=true",
    );
  });

  it("unwraps a classic launcher route", () => {
    const embedded =
      "/_#/l/meetup-join/19%3Ameeting_abc%40thread.v2/0?context=%7B%22Tid%22%3A%22tenant%22%7D";
    const wrapped =
      "https://teams.microsoft.com/dl/launcher/launcher.html?url=" +
      encodeURIComponent(embedded);

    expect(normalizeTeamsJoinUrl(wrapped)).toBe(
      "https://teams.microsoft.com/v2/?meetingjoin=true#/l/meetup-join/" +
        "19%3Ameeting_abc%40thread.v2/0?context=%7B%22Tid%22%3A%22tenant%22%7D&anon=true",
    );
  });

  it("decodes work/school light-meeting coordinates", () => {
    const coords = Buffer.from(
      JSON.stringify({
        conversationId: "19:meeting_abc@thread.v2",
        tenantId: "tenant",
        organizerId: "organizer",
        messageId: "0",
      }),
    ).toString("base64");

    expect(
      normalizeTeamsJoinUrl(
        `https://teams.microsoft.com/light-meetings/launch?coords=${encodeURIComponent(coords)}`,
      ),
    ).toBe(
      "https://teams.microsoft.com/v2/?meetingjoin=true#/l/meetup-join/" +
        "19:meeting_abc@thread.v2/0?context=%7B%22Tid%22%3A%22tenant%22%2C%22Oid%22%3A%22organizer%22%7D&anon=true",
    );
  });

  it("decodes consumer light-meeting coordinates", () => {
    const coords = Buffer.from(
      JSON.stringify({ meetingCode: "1234567890123", passcode: "secret" }),
    ).toString("base64url");

    expect(
      normalizeTeamsJoinUrl(
        `https://teams.live.com/light-meetings/launch?coords=${coords}`,
      ),
    ).toBe("https://teams.live.com/meet/1234567890123?p=secret&anon=true");
  });

  it("preserves the bot-identification token fragment", () => {
    expect(
      normalizeTeamsJoinUrl(
        "https://teams.microsoft.com/meet/1234567890123?p=secret#token=opaque-token",
      ),
    ).toBe(
      "https://teams.microsoft.com/v2/?meetingjoin=true#/meet/1234567890123?p=secret&anon=true&token=opaque-token",
    );
  });

  it("keeps a consumer bot-identification token as the URL fragment", () => {
    expect(
      normalizeTeamsJoinUrl(
        "https://teams.live.com/meet/1234567890123?p=secret#token=opaque-token",
      ),
    ).toBe(
      "https://teams.live.com/meet/1234567890123?p=secret&anon=true#token=opaque-token",
    );
  });

  it("will not unwrap a Teams launcher to a non-Teams origin", () => {
    const wrapped =
      "https://teams.microsoft.com/dl/launcher/launcher.html?url=" +
      encodeURIComponent("https://example.com/meet/123");
    expect(normalizeTeamsJoinUrl(wrapped)).toBe(wrapped);
  });

  it("will not unwrap a protocol-relative launcher target off Teams", () => {
    const wrapped =
      "https://teams.microsoft.com/dl/launcher/launcher.html?url=" +
      encodeURIComponent("//example.com/meet/123");
    expect(normalizeTeamsJoinUrl(wrapped)).toBe(wrapped);
  });

  it("preserves the launcher fallback when its embedded Teams route is unknown", () => {
    const wrapped =
      "https://teams.microsoft.com/dl/launcher/launcher.html?url=" +
      encodeURIComponent("/_#/some/future/join/shape?x=1");
    expect(normalizeTeamsJoinUrl(wrapped)).toBe(wrapped);
  });

  it("leaves an already-normalized v2 route untouched", () => {
    const url =
      "https://teams.microsoft.com/v2/?meetingjoin=true#/meet/1234567890123?p=secret&anon=true";
    expect(normalizeTeamsJoinUrl(url)).toBe(url);
  });

  it("passes unknown Teams shapes and non-URLs through unchanged", () => {
    const unknown = "https://teams.microsoft.com/some/new/join/shape?x=1";
    expect(normalizeTeamsJoinUrl(unknown)).toBe(unknown);
    expect(normalizeTeamsJoinUrl("not a URL")).toBe("not a URL");
  });

  it("passes malformed classic and non-numeric short routes through unchanged", () => {
    const malformedClassic =
      "https://teams.microsoft.com/l/meetup-join/19:meeting_abc@thread.v2/not-a-timestamp?context=ctx";
    const malformedShort = "https://teams.microsoft.com/meet/not-a-meeting-id?p=secret";
    expect(normalizeTeamsJoinUrl(malformedClassic)).toBe(malformedClassic);
    expect(normalizeTeamsJoinUrl(malformedShort)).toBe(malformedShort);
  });
});

describe("normalizeTeamsJoinUrl for a signed-in join", () => {
  it("opens the same v2 route without the anonymous flag", () => {
    expect(
      normalizeTeamsJoinUrl(
        "https://teams.microsoft.com/l/meetup-join/19:meeting_abc@thread.v2/0?context=ctx",
        { anonymous: false },
      ),
    ).toBe("https://teams.microsoft.com/v2/?meetingjoin=true#/l/meetup-join/19:meeting_abc@thread.v2/0?context=ctx");
  });

  it("strips an anonymous flag the link already carried", () => {
    expect(
      normalizeTeamsJoinUrl("https://teams.microsoft.com/meet/1234567890123?anon=true&p=secret", {
        anonymous: false,
      }),
    ).toBe("https://teams.microsoft.com/v2/?meetingjoin=true#/meet/1234567890123?p=secret");
  });

  it("leaves no dangling question mark when nothing else was in the query", () => {
    expect(
      normalizeTeamsJoinUrl("https://teams.microsoft.com/meet/1234567890123", { anonymous: false }),
    ).toBe("https://teams.microsoft.com/v2/?meetingjoin=true#/meet/1234567890123");
  });
});
