import { describe, expect, it } from "vitest";
import { composeEmail } from "../src/email/compose.ts";
import { unsubscribeHeaders } from "../src/email/envelope.ts";
import { lintEmail, MAX_HTML_BYTES } from "../src/email/lint.ts";
import { productEmailBrand } from "../src/email/shell.ts";

const brand = productEmailBrand("pampas", { name: "Acme" });
const good = { subject: "A reminder to respond", ...composeEmail({ brand, title: "Feedback", body: ["Acme is still waiting for your response."], action: { url: "https://forms.example/f/1", label: "Open the form" } }) };
const rules = (mail: Parameters<typeof lintEmail>[0]) => lintEmail(mail).map((issue) => issue.rule);
const withBody = (bodyHtml: string) => ({ ...good, html: good.html.replace("</h1>", `</h1>${bodyHtml}`) });

describe("lintEmail", () => {
  it("passes a plain product mail", () => {
    expect(lintEmail(good)).toEqual([]);
  });

  it("a subject that is missing, shouts, repeats its punctuation or poses as a reply", () => {
    expect(rules({ ...good, subject: " " })).toEqual(["subject.empty"]);
    expect(rules({ ...good, subject: "OPEN THIS NOW PLEASE" })).toEqual(["subject.shout"]);
    expect(rules({ ...good, subject: "Did you see this??" })).toEqual(["subject.punctuation"]);
    expect(rules({ ...good, subject: "You're invited!" })).toEqual(["subject.punctuation"]);
    expect(rules({ ...good, subject: "RE: your account" })).toEqual(["subject.fake-reply"]);
    expect(rules({ ...good, subject: "a\nBcc: x@y.example" })).toEqual(["subject.control"]);
    // A code or an acronym in a subject is not shouting.
    expect(rules({ ...good, subject: "Your NDA is ready to sign" })).toEqual([]);
  });

  it("a mail with no text part", () => {
    expect(rules({ ...good, text: "" })).toEqual(["text.missing"]);
  });

  it("the shape of a phishing mail: words that show one address over a link to another", () => {
    expect(rules(withBody('<a href="https://evil.example/login">https://bank.example/login</a>'))).toEqual(["html.link-mismatch"]);
    expect(rules(withBody('<a href="https://evil.example/login">bank.example/login</a>'))).toEqual(["html.link-mismatch"]);
    expect(rules(withBody('<a href="https://evil.example/login">www.bank.example</a>'))).toEqual(["html.link-mismatch"]);
    // A file's name is not an address, whatever its extension.
    expect(rules(withBody('<a href="https://ok.example/files/1">report.pdf</a>'))).toEqual([]);
    expect(rules(withBody('<a href="https://ok.example/a?b=1&amp;c=2">https://ok.example/a?b=1&amp;c=2</a>'))).toEqual([]);
  });

  it("links a filter distrusts: by IP address, through a shortener, not https, or labelled 'click here'", () => {
    expect(rules(withBody('<a href="https://203.0.113.7/x">Open</a>'))).toEqual(["html.link"]);
    expect(rules(withBody('<a href="https://bit.ly/abc">Open</a>'))).toEqual(["html.link"]);
    expect(rules(withBody('<a href="http://plain.example/x">Open</a>'))).toEqual(["html.link"]);
    expect(rules(withBody('<a href="/relative">Open</a>'))).toEqual(["html.link"]);
    expect(rules(withBody('<a href="https://ok.example/x">Here</a>'))).toEqual(["html.link-text"]);
    expect(rules(withBody('<a href="mailto:a@b.example">a@b.example</a> <a href="tel:+1555">+1 555</a>'))).toEqual([]);
  });

  it("active content, and text hidden from the reader", () => {
    expect(rules(withBody("<script>1</script>"))).toEqual(["html.active"]);
    expect(rules(withBody('<form action="https://x.example"></form>'))).toEqual(["html.active"]);
    expect(rules(withBody('<p onclick="x()">a</p>'))).toEqual(["html.active"]);
    expect(rules(withBody('<span style="display:none">a</span><span style="font-size:0">b</span>'))).toEqual(["html.hidden"]);
    expect(rules(withBody("a&#8203;b"))).toEqual(["html.hidden"]);
    // One hidden element is the inbox preview line.
    expect(rules(withBody('<div style="display:none;max-height:0">Preview</div>'))).toEqual([]);
  });

  it("images a client drops or a reader cannot hear", () => {
    expect(rules(withBody('<img src="https://x.example/a.png">'))).toEqual(["html.image-alt"]);
    expect(rules(withBody('<img alt="" src="data:image/png;base64,AAAA">'))).toEqual(["html.image-src"]);
    expect(rules(withBody('<img alt="" src="/brand/mark.png">'))).toEqual(["html.image-src"]);
  });

  it("a body Gmail would clip, footer and all", () => {
    expect(rules(withBody(`<p>${"word ".repeat(MAX_HTML_BYTES / 5)}</p>`))).toEqual(["html.size"]);
  });

  it("words the filters score, and the house's em dash", () => {
    expect(rules({ ...good, text: `${good.text}\nAct now, it is risk-free.` })).toEqual(["copy.scored-phrase", "copy.scored-phrase"]);
    expect(rules({ ...good, subject: "Done — all signed" })).toEqual(["style.em-dash"]);
  });

  it("mail a person can turn off says how, in a header", () => {
    expect(rules({ ...good, optOut: true })).toEqual(["headers.unsubscribe"]);
    expect(rules({ ...good, optOut: true, headers: unsubscribeHeaders("https://forms.example/stop?t=1", { oneClick: true }) })).toEqual([]);
    expect(rules({ ...good, headers: { "List-Unsubscribe": "https://forms.example/stop" } })).toEqual(["headers.unsubscribe"]);
    expect(rules({ ...good, headers: { "List-Unsubscribe": "<mailto:stop@forms.example>", "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" } })).toEqual(["headers.one-click"]);
  });
});
