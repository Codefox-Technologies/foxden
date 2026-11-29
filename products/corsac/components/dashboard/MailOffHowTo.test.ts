import { describe, expect, it } from "vitest";
import MailOffHowTo from "./MailOffHowTo";

// The element tree as text: what the notice says and where it links, without a renderer.
const words = (adminHref: string | null) => JSON.stringify(MailOffHowTo({ adminHref }));

describe("MailOffHowTo", () => {
  it("links to Admin's email setup while Admin is connected, and names no command", () => {
    const text = words("https://admin.example.test/server/connections#email");
    expect(text).toContain('"href":"https://admin.example.test/server/connections#email"');
    expect(text).toContain("Set up email in Foxden Admin");
    expect(text).not.toContain("foxden email");
  });

  it("names the command on a Corsac running alone, which has no page for it", () => {
    expect(words(null)).toContain("foxden email");
  });
});
