import { describe, expect, it } from "vitest";
import { readDecisionsFile, rawDataReason, securityFindings, signedAgreement, titleFor, topicsFor } from "./content-rules";
import { clearlyAhead, indexCompanies, matchName, mentions, dominant } from "./match";
import { fileNameVerdict, folderVerdict, projectManifestIn } from "./rules";

describe("company matching", () => {
  const index = indexCompanies(
    [
      { id: "cmp_rp", name: "Fairview Promotions (Pty) Ltd" },
      { id: "cmp_apex", name: "Apex Rigging Technologies" },
      { id: "cmp_ibm", name: "International Business Machines", aliases: ["Big Blue"] },
      { id: "cmp_acme", name: "Acme Corporation Holdings", website: "https://www.acmecorp.co.za/about" },
      { id: "cmp_house", name: "Codefox" },
    ],
    ["Codefox"],
  );

  it("matches a folder named for the company, with or without its spaces and legal suffix", () => {
    expect(matchName(index, "fairviewpromotions").company?.id).toBe("cmp_rp");
    expect(matchName(index, "Fairview-Promotions").company?.id).toBe("cmp_rp");
  });

  it("lists, and never chooses, a company whose name, first words or first word are only part of the name", () => {
    for (const [name, isFile] of [["fairview-promotions-audit-2026-09-23", false], ["apexrigging", false], ["apex-codefox-deck.pdf", true]] as const) {
      const m = matchName(index, name, isFile);
      expect(m.company).toBeNull();
      expect(m.candidates[0]?.id).toBe(name.startsWith("fairview") ? "cmp_rp" : "cmp_apex");
    }
  });

  it("matches a curated alias", () => {
    const m = matchName(index, "big-blue");
    expect(m.company?.id).toBe("cmp_ibm");
    expect(m.company?.how).toContain("alias");
  });

  it("matches the company's website domain", () => {
    expect(matchName(index, "acmecorp").company).toMatchObject({ id: "cmp_acme", score: 1 });
    expect(matchName(index, "acmecorp.co.za").company?.id).toBe("cmp_acme");
  });

  it("chooses nobody when two companies are equally close, and lists both", () => {
    const two = indexCompanies([
      { id: "cmp_a", name: "Apex Foods" },
      { id: "cmp_b", name: "Apex Rigging" },
    ]);
    const m = matchName(two, "apex");
    expect(m.company).toBeNull();
    expect(m.candidates.map((c) => c.id).sort()).toEqual(["cmp_a", "cmp_b"]);
  });

  it("matches nothing for a name no company carries", () => {
    expect(matchName(index, "heads")).toEqual({ company: null, candidates: [], house: null, brand: null });
  });

  it("never makes the instance's own brand a client: its files are house material", () => {
    const m = matchName(index, "codefox-deck.pdf", true);
    expect(m.company).toBeNull();
    expect(m.house).toBe("Codefox");
    expect(index.companies.some((c) => c.record.id === "cmp_house")).toBe(false);
  });

  it("does not match on a leading word that says nothing", () => {
    const tfg = indexCompanies([{ id: "cmp_tfg", name: "The Foschini Group" }]);
    expect(matchName(tfg, "the-plan.md", true).company).toBeNull();
  });

  describe("matches a whole name or a domain, never part of one", () => {
    it("never takes a company for a folder that only shares its first word, and lists it instead", () => {
      const one = indexCompanies([{ id: "cmp_hum", name: "Harbour Union Outfitters" }]);
      const m = matchName(one, "harbour-town-logistics");
      expect(m.company).toBeNull();
      expect(m.candidates.map((c) => c.id)).toEqual(["cmp_hum"]);
      expect(matchName(one, "harbour-deck.pdf", true).company).toBeNull();
    });

    it("never takes a company for a folder that only shares its first words", () => {
      const one = indexCompanies([{ id: "cmp_htt", name: "Harbour Town Tourism" }]);
      expect(matchName(one, "harbour-town-logistics").company).toBeNull();
      expect(matchName(one, "Harbour Town").company).toBeNull();
    });

    it("never takes a shorter company for a longer name that contains it", () => {
      const one = indexCompanies([{ id: "cmp_mr", name: "Meridian Retirement" }]);
      const m = matchName(one, "Meridian Retirement Fund Administrators");
      expect(m.company).toBeNull();
      expect(m.candidates.map((c) => c.id)).toEqual(["cmp_mr"]);
    });

    it("takes the exact name over a company whose name it contains", () => {
      const both = indexCompanies([
        { id: "cmp_mr", name: "Meridian Retirement" },
        { id: "cmp_mrfa", name: "Meridian Retirement Fund Administrators" },
      ]);
      expect(matchName(both, "Meridian Retirement Fund Administrators").company).toMatchObject({ id: "cmp_mrfa", score: 1 });
      expect(matchName(both, "meridian-retirement").company).toMatchObject({ id: "cmp_mr", score: 1 });
    });

    it("never takes a company for a name that holds its website's label among other words", () => {
      const one = indexCompanies([{ id: "cmp_cp", name: "Coastal Paints", website: "https://harbour.example" }]);
      expect(matchName(one, "harbour-town-logistics").company).toBeNull();
      expect(matchName(one, "harbour").company).toMatchObject({ id: "cmp_cp", score: 1 });
    });

    it("counts a lead of exactly CLEAR_LEAD as clear, whatever floating point makes of it", () => {
      const at = (score: number) => ({ id: `cmp_${score}`, name: "A company", score, how: "" });
      expect(clearlyAhead(at(1), at(0.9))).toBe(true);
      expect(clearlyAhead(at(0.85), at(0.75))).toBe(true);
      expect(clearlyAhead(at(1), at(0.95))).toBe(false);
      expect(clearlyAhead(at(0.7), undefined)).toBe(false);
    });

    it("never matches on a website that sits on a host many companies share", () => {
      const shared = indexCompanies([
        { id: "cmp_1", name: "Harbour Paints", website: "https://sites.google.com/view/harbour" },
        { id: "cmp_2", name: "Coastal Paints", website: "coastal.wixsite.com/home" },
        { id: "cmp_3", name: "Inland Paints", website: "https://inland.github.io" },
        { id: "cmp_4", name: "Upland Paints", website: "https://www.facebook.com/uplandpaints" },
        { id: "cmp_5", name: "Lowland Paints", website: "gmail.com" },
      ]);
      for (const name of ["google", "sites.google.com", "wixsite", "github", "facebook", "facebook.com", "gmail", "gmail.com"]) {
        expect(matchName(shared, name).company, name).toBeNull();
      }
      expect(mentions(shared, "See sites.google.com and www.facebook.com, or write to x@gmail.com.").size).toBe(0);
      expect(matchName(shared, "Harbour Paints").company?.id).toBe("cmp_1");
    });

    it("still matches the whole name with its legal form, its case, spacing and punctuation aside", () => {
      expect(matchName(index, "Fairview Promotions (Pty) Ltd").company).toMatchObject({ id: "cmp_rp", score: 1 });
      expect(matchName(index, "FAIRVIEW_PROMOTIONS, Ltd.").company).toMatchObject({ id: "cmp_rp", score: 1 });
    });
  });

  it("never counts a name that runs on into a longer one, and still counts it before its legal form or a new line", () => {
    const two = indexCompanies([
      { id: "cmp_mr", name: "Meridian Retirement" },
      { id: "cmp_ah", name: "Acme Holdings" },
    ]);
    expect(mentions(two, "Meridian Retirement Fund Administrators wrote. Meridian Retirement Fund Administrators again.").get("cmp_mr")).toBeUndefined();
    expect(mentions(two, "Meridian Retirement wrote, and so did Meridian Retirement. Fund matters came next.").get("cmp_mr")).toBe(2);
    expect(mentions(two, "Acme Holdings Ltd signed; Acme Holdings (Pty) Ltd paid.\n# Acme Holdings\nThe deck.").get("cmp_ah")).toBe(3);
  });

  it("counts mentions in text by name and by website host, and finds the one that dominates", () => {
    const counts = mentions(index, "Fairview Promotions asked us. Fairview Promotions again, and fairview promotions once more. Mail j@acmecorp.co.za.");
    expect(counts.get("cmp_rp")).toBe(3);
    expect(counts.get("cmp_acme")).toBe(1);
    expect(dominant(counts, index)?.id).toBe("cmp_rp");
  });
});

describe("names refused or skipped before a file is opened", () => {
  it.each([".env", ".env.production", "prod.env", "id_rsa", "id_ed25519.pub", "server.pem", "signing.key", "client.p12", ".npmrc", "credentials.json", "client_secret_123.apps.json", "Logins and passwords.xlsx", "aws-credentials.txt"])(
    "refuses %s as a credential by its name",
    (name) => expect(fileNameVerdict(name)).toMatchObject({ action: "refuse", rule: "credential-name" }),
  );

  it("refuses an environment template as configuration, not as a credential", () => {
    expect(fileNameVerdict(".env.example")).toMatchObject({ action: "refuse", rule: "source-code" });
  });

  it("does not take a password reset notice, design tokens or code about passwords for credentials", () => {
    expect(fileNameVerdict("portal-password-notice.md")).toBeNull();
    expect(fileNameVerdict("tokens.json")).toBeNull();
    expect(fileNameVerdict("hash-password.ts")).toMatchObject({ rule: "source-code" });
  });

  it.each([
    ["app.tsx", "refuse", "source-code"],
    ["redesign.patch", "refuse", "source-code"],
    ["start-demo.sh", "refuse", "source-code"],
    ["customers.sql", "refuse", "raw-data"],
    ["events.ndjson", "refuse", "raw-data"],
    ["call.mp4", "skip", "video"],
    ["call.m4a", "skip", "audio"],
    ["bundle.zip", "skip", "archive"],
    ["Sora.ttf", "skip", "font"],
    ["install.log", "skip", "log"],
    [".DS_Store", "skip", "system-file"],
    ["~$proposal.docx", "skip", "system-file"],
    [".handoff.md", "skip", "hidden"],
    ["v1.sha256", "skip", "checksums"],
    ["hub-1440.png.txt", "skip", "derived-text"],
    ["Passport scan.pdf", "refuse", "personal"],
  ])("%s is %s (%s)", (name, action, rule) => expect(fileNameVerdict(name)).toMatchObject({ action, rule }));

  it("leaves documents and images to be read", () => {
    for (const name of ["proposal.pdf", "notes.md", "logo.png", "brief.docx", "deck.pptx"]) expect(fileNameVerdict(name)).toBeNull();
  });

  it("skips version control, build output and hidden folders by name, and spots a code project by its manifest", () => {
    expect(folderVerdict(".git")).toMatchObject({ action: "skip", rule: "vcs" });
    expect(folderVerdict("node_modules")).toMatchObject({ action: "skip", rule: "build-output" });
    expect(folderVerdict(".superpowers")).toMatchObject({ action: "skip", rule: "hidden" });
    expect(folderVerdict("sales")).toBeNull();
    expect(projectManifestIn(["README.md", "package.json"])).toBe("package.json");
    expect(projectManifestIn(["App.sln"])).toBe("App.sln");
    expect(projectManifestIn(["README.md", "notes.md"])).toBeNull();
  });
});

describe("what a file's text says", () => {
  it("marks security findings about a live system confidential, and names the terms, not the lines", () => {
    const audit = "## Finding 3\nSeverity: High\nSQL injection in the login form lets an attacker exploit the orders table. XSS on the profile page.";
    const v = securityFindings(audit);
    expect(v.confidential).toBe(true);
    expect(v.reason).toContain("SQL injection");
    expect(v.reason).not.toContain("orders table");
  });

  it("does not mark a pitch that mentions vulnerabilities", () => {
    expect(securityFindings("We find vulnerabilities before anyone can exploit them.").confidential).toBe(false);
  });

  it("marks a CVE on its own", () => {
    expect(securityFindings("They run a version affected by CVE-2024-3094.").confidential).toBe(true);
  });

  it("tells a signed NDA from a draft one", () => {
    expect(signedAgreement("2026-09-16-mutual-nda-signed.pdf", "")).toMatchObject({ nda: true, signed: true });
    expect(signedAgreement("nda.pdf", "Mutual non-disclosure agreement\nDocusign Envelope ID: 1234-ABCD")).toMatchObject({ nda: true, signed: true });
    expect(signedAgreement("nda-draft.docx", "Mutual non-disclosure agreement\nSignature: ________")).toMatchObject({ nda: true, signed: false });
    expect(signedAgreement("msa.pdf", "Master services agreement, signed by both")).toMatchObject({ nda: false });
  });

  it("calls record-shaped or large structured data a raw dump, and leaves a small file alone", () => {
    const rows = Array.from({ length: 25 }, (_, i) => ({ id: i, title: `finding ${i}` }));
    expect(rawDataReason("json", 2000, "", rows)).toContain("25 records");
    expect(rawDataReason("json", 2000, "", { results: rows })).toContain("25 records");
    expect(rawDataReason("json", 2 * 1024 * 1024, "", {})).toContain("over");
    expect(rawDataReason("json", 200, "", { pages: 3 })).toBeNull();
    expect(rawDataReason("csv", 900, "a,b\n1,2\n", undefined)).toBeNull();
  });

  it("reads both decisions shapes, and nothing else as decisions", () => {
    expect(readDecisionsFile({ decisions: [{ topics: ["price"], decision: "US$5,000 fixed", decidedBy: "Sam Lee", date: "2026-10-21" }] })).toEqual([
      { topics: ["price"], decision: "US$5,000 fixed", decidedBy: "Sam Lee", date: "2026-10-21", reason: null, source: null, scope: null },
    ]);
    expect(readDecisionsFile({ rulings: [{ topic: "pricing", ruling: "Never quote hourly", by: "Sam Lee", date: "2026-10-20" }] })).toEqual([
      { topics: ["pricing"], decision: "Never quote hourly", decidedBy: "Sam Lee", date: "2026-10-20", reason: null, source: null, scope: null },
    ]);
    expect(readDecisionsFile({ pages: [1, 2] })).toBeNull();
    expect(readDecisionsFile([{ decision: "x" }])).toBeNull();
  });

  // The topics as the client record ships them, one relabelled the way an instance might.
  const TOPICS = [
    { value: "price", label: "Commercials" },
    { value: "payment_terms", label: "Payment terms" },
    { value: "duration", label: "Duration" },
    { value: "team", label: "Team" },
    { value: "scope", label: "Scope" },
    { value: "terms", label: "Terms" },
    { value: "messaging", label: "Messaging" },
    { value: "technical", label: "Technical" },
    { value: "other", label: "Other" },
  ];
  const read = (topics: string[], decision: string) => ({ topics, decision, decidedBy: "x", date: null, reason: null, source: null, scope: null });

  it("puts a named topic on the instance's list by its key, then its label, then an obvious synonym, else other", () => {
    expect(topicsFor(read(["price"], "US$5,000"), TOPICS)).toEqual({ topics: ["price"], guessed: false, mapping: [{ from: "price", to: "price", how: "its key" }] });
    expect(topicsFor(read(["Commercials"], "US$5,000"), TOPICS).mapping).toEqual([{ from: "Commercials", to: "price", how: "its label" }]);
    expect(topicsFor(read(["Payment Terms"], "Half up front"), TOPICS).mapping).toEqual([{ from: "Payment Terms", to: "payment_terms", how: "its key" }]);
    expect(topicsFor(read(["hosting"], "South African servers"), TOPICS)).toMatchObject({ topics: ["technical"], guessed: true });
    expect(topicsFor(read(["never say"], "Never mention the POC"), TOPICS).mapping).toEqual([{ from: "never say", to: "messaging", how: "a synonym" }]);
    expect(topicsFor(read(["pricing", "timeline"], "Fixed, one month"), TOPICS).topics).toEqual(["price", "duration"]);
    expect(topicsFor(read(["mood"], "Keep it warm"), TOPICS)).toEqual({ topics: ["other"], guessed: true, mapping: [{ from: "mood", to: "other", how: "no topic here matches it" }] });
  });

  it("guesses an instance's own topic from a decision that says its name (23 Oct)", () => {
    const own = [...TOPICS, { value: "warranty", label: "Warranty" }, { value: "site_visits", label: "Site visits" }];
    expect(topicsFor(read([], "A two-year warranty on parts"), own)).toMatchObject({ topics: ["terms", "warranty"], guessed: true });
    expect(topicsFor(read([], "Two site visits a month"), own).topics).toEqual(["site_visits"]);
    // "Other" is the fallback, never guessed from the word.
    expect(topicsFor(read([], "Something other"), own).topics).toEqual(["other"]);
  });

  it("maps the same file onto an instance still on the topics seeded before 21 Oct 2026", () => {
    const older = ["price", "hosting", "never_say", "positioning", "other"].map((value) => ({ value }));
    expect(topicsFor(read(["hosting"], "x"), older).topics).toEqual(["hosting"]);
    expect(topicsFor(read(["never say"], "x"), older).topics).toEqual(["never_say"]);
    expect(topicsFor(read(["tone"], "x"), older).topics).toEqual(["positioning"]);
  });

  it("reads a decision that names no topic for its words, else files it as other", () => {
    expect(topicsFor(read([], "Never mention the old vendor"), TOPICS)).toMatchObject({ topics: ["messaging"], guessed: true });
    expect(topicsFor(read([], "Fixed fee of US$5,000"), TOPICS).topics).toEqual(["price"]);
    expect(topicsFor(read([], "Bastian leads the call"), TOPICS).mapping).toEqual([{ from: "(none named)", to: "other", how: "nothing named or said a topic" }]);
  });

  // #1787 named AED, ZAR and R in code; an amount is read in the instance's own currencies.
  it("reads an amount as price only in the instance's currencies", () => {
    const topics = (text: string, currencies: string[]) => topicsFor(read([], text), TOPICS, currencies).topics;
    expect(topics("AED 40,000 up front", ["USD", "AED"])).toEqual(["price"]);
    expect(topics("R45 000 a month", ["ZAR"])).toEqual(["price"]);
    expect(topics("$12k in total", ["USD"])).toEqual(["price"]);
    expect(topics("AED 40,000 up front", ["USD"])).toEqual(["other"]);
    expect(topics("R45 000 a month", [])).toEqual(["other"]);
    // A letter of a word is not a symbol: "for 5" is no amount in rand.
    expect(topics("Kept for 5 people", ["ZAR"])).toEqual(["other"]);
  });

  it("reads the old name of the global scope in a decisions file", () => {
    expect(readDecisionsFile({ decisions: [{ decision: "x", decidedBy: "y", scope: "house" }] })![0]!.scope).toBe("global");
  });

  it("titles a file by its front matter, an H1 that opens it, else its name in words", () => {
    expect(titleFor("call.md", "---\ntitle: \"Acme x Us\"\nsubtitle: Initial call summary\n---\n\n## Context\n")).toBe("Acme x Us: Initial call summary");
    expect(titleFor("notes.md", "# Scoping call\n\nText")).toBe("Scoping call");
    expect(titleFor("notes.md", "Intro line\n\n## Context\n")).toBe("Notes");
    expect(titleFor("2026-09-23-technical-audit.pdf", null)).toBe("Technical audit, 23 September 2026");
  });
});
