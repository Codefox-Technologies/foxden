import { describe, expect, it } from "vitest";
import { gravatarUrl, personAvatar } from "./avatar";

describe("personAvatar", () => {
  it("keeps a saved photo ahead of an email lookup", () => {
    expect(personAvatar("https://photos.test/person.jpg", "person@example.com", true)).toBe("https://photos.test/person.jpg");
  });
  it("sends nothing to Gravatar unless the instance allows it", () => {
    expect(personAvatar(null, "person@example.com")).toBeNull();
    expect(personAvatar(null, "person@example.com", false)).toBeNull();
    expect(personAvatar(null, "person@example.com", true)).toBe(gravatarUrl("person@example.com"));
  });
  it("normalizes the email and sends only its SHA256 hash", () => {
    const url = gravatarUrl(" MyEmailAddress@example.com ")!;
    expect(url).toBe(gravatarUrl("myemailaddress@example.com"));
    // Gravatar's documented example address and its SHA-256 hash.
    expect(url).toBe("https://0.gravatar.com/avatar/84059b07d4be67b806386c0aad8070a23f18836bbaae342275dc0a83414c32ee?s=128&d=404&r=g");
    expect(url).not.toContain("example.com");
  });
  it("does not look up absent or malformed emails", () => {
    for (const email of [null, undefined, "", " ", "not-an-email", "a@b", "a b@example.com"])
      expect(personAvatar(null, email, true)).toBeNull();
  });
});
