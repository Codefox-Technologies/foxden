import { describe, expect, it } from "vitest";
import { checkMailboxDomain } from "./verify-mailbox";

const mx = (...hosts: string[]) => async () => hosts.map((exchange) => ({ exchange }));

describe("checkMailboxDomain", () => {
  it("takes a domain whose mail goes to Mailgun, however it was typed", async () => {
    expect(await checkMailboxDomain(" support@In.Company.com. ", mx("mxa.eu.mailgun.org", "mxb.eu.mailgun.org"))).toEqual({ domain: "in.company.com" });
  });

  it("refuses the domain people already read their mail on, and says what to use", async () => {
    const { refused } = await checkMailboxDomain("company.com", mx("aspmx.l.google.com."));
    expect(refused).toBe("Mail for company.com already goes to aspmx.l.google.com. Use a name under it that is used for nothing else, such as in.company.com, or point its mail records at Mailgun first.");
    expect((await checkMailboxDomain("company.com", mx("mx.notmailgun.org.example"))).refused).toBeDefined();
  });

  it("saves one with no records yet, and says so", async () => {
    const found = await checkMailboxDomain("in.company.com", async () => { throw new Error("ENOTFOUND"); });
    expect(found.refused).toBeUndefined();
    expect(found.note).toContain("No mail records were found for in.company.com yet");
  });

  it("refuses what is not a domain", async () => {
    for (const typed of ["", "company", "http://x", "a b.com"]) expect((await checkMailboxDomain(typed, mx())).refused, typed).toContain("does not look like a domain");
  });
});
