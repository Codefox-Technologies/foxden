import { describe, expect, it } from "vitest";
import { describeCredentials, findCredentials, redactCredentials } from "../src/files/credentials.ts";

/**
 * A client document holding a live secret is marked confidential
 * on arrival. The attack each hit names is a secret reaching something a
 * client sees because nobody noticed it in a long upload; the non-hits are
 * what would make the flag useless if it fired (a setup guide's placeholders,
 * prose about passwords, hashes and digests).
 */

// Built from parts so this file is not itself a secret-scanner hit.
const ghp = `ghp_${"aB3dE5gH7jK9mN1pQ3sT5vW7yZ9bC1dE3fG5"}`;
const aws = `AKIA${"IOSFODNN7EXAMPL3"}`;
const slack = `xoxb-${"1234567890-0987654321-AbCdEfGhIjKlMnOp"}`;
const stripe = `sk_live_${"4eC39HqLyjWDarjtT1zdp7dc"}`;
const anthropic = `sk-ant-${"api03-Xy7Kq2Lm9Np4Rs6Tu8Vw0Yz1Ab3Cd5Ef"}`;
const openai = `sk-proj-${"Q9w8E7r6T5y4U3i2O1p0AsDfGhJkL"}`;
const google = `AIza${"SyD3fG5hJ7kL9zX1cV3bN5mQ7wE9rT1yU3i"}`;
const jwt = `eyJhbGciOiJIUzI1NiJ9.${"eyJzdWIiOiIxMjM0NTY3ODkwIn0"}.${"dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U"}`;

const kinds = (text: string) => findCredentials(text).map((h) => h.kind);

describe("findCredentials: hits", () => {
  it("finds a PEM private key by its header line, and an OpenSSH one", () => {
    const text = "Appendix C\n\n-----BEGIN RSA PRIVATE KEY-----\nMIIEow...\n-----END RSA PRIVATE KEY-----";
    expect(findCredentials(text)).toEqual([{ kind: "private-key", line: 3 }]);
    expect(kinds("-----BEGIN OPENSSH PRIVATE KEY-----")).toEqual(["private-key"]);
    expect(kinds("-----BEGIN PRIVATE KEY-----")).toEqual(["private-key"]);
    expect(kinds("-----BEGIN PGP PRIVATE KEY BLOCK-----")).toEqual(["private-key"]);
  });

  it("finds vendor tokens wherever they sit in a line", () => {
    expect(kinds(`the deploy token was ${ghp} until Friday`)).toEqual(["github-token"]);
    expect(kinds(`aws key ${aws} in the screenshot`)).toEqual(["aws-access-key-id"]);
    expect(kinds(`bot: ${slack}`)).toEqual(["slack-token"]);
    expect(kinds(`charge with ${stripe}`)).toEqual(["stripe-key"]);
    expect(kinds(`claude ${anthropic}`)).toEqual(["anthropic-key"]);
    expect(kinds(`gpt ${openai}`)).toEqual(["openai-key"]);
    expect(kinds(`maps ${google}`)).toEqual(["google-api-key"]);
    expect(kinds(`session ${jwt}`)).toEqual(["jwt"]);
    expect(kinds("Authorization: Bearer 9f8e7d6c5b4a3f2e1d0c9b8a7f6e5d4c")).toEqual(["bearer-token"]);
  });

  it("finds a connection string with a real password inline", () => {
    expect(kinds("DATABASE_URL is postgres://crm:s3cr3tPassw0rd@db.internal:5432/crm")).toEqual(["url-password"]);
  });

  it("finds password and key assignments in env files, YAML and JSON", () => {
    expect(findCredentials("host: db\npassword: Hunter2Hunter2!\nport: 5432")).toEqual([
      { kind: "password-assignment", line: 2 },
    ]);
    expect(kinds("DB_PASSWORD=x9f3Kq7Lm2")).toEqual(["password-assignment"]);
    expect(kinds('{"api_key": "a1b2c3d4e5f6g7h8"}')).toEqual(["secret-assignment"]);
    expect(kinds("client_secret = 7hG2kP9qL4mN")).toEqual(["secret-assignment"]);
    expect(kinds("export ACCESS_TOKEN=abc123def456ghi789")).toEqual(["secret-assignment"]);
    expect(kinds("SIGNING_KEY=Zq8Lw3Np6Rt9")).toEqual(["secret-assignment"]);
  });

  it("names each kind once per line, both kinds when a line has two, and counts lines from 1", () => {
    expect(findCredentials(`STRIPE_SECRET_KEY=${stripe}`)).toEqual([
      { kind: "stripe-key", line: 1 },
      { kind: "secret-assignment", line: 1 },
    ]);
    expect(findCredentials(`a\r\nb\r\n${ghp} ${ghp}`)).toEqual([{ kind: "github-token", line: 3 }]);
  });

  it("never returns the secret itself", () => {
    const out = JSON.stringify(findCredentials(`password: Hunter2Hunter2!\n${ghp}`));
    expect(out).not.toContain("Hunter2");
    expect(out).not.toContain(ghp);
  });
});

describe("findCredentials: non-hits", () => {
  it("passes prose about passwords and tokens", () => {
    for (const line of [
      "Reset your password: click the link we send you.",
      "The password: is sent separately, by phone.",
      "The new password = something memorable",
      "Tokens: 1500 per request",
      "token: 1500",
      "Our secret: understanding the field agents",
      "Use a strong password and rotate API keys every 90 days.",
    ]) {
      expect(findCredentials(line), line).toEqual([]);
    }
  });

  it("passes a setup guide's placeholders and references to where a secret lives", () => {
    for (const line of [
      "password:",
      "password: changeme",
      "password: ********",
      "password: <your password>",
      "DB_PASSWORD=${DB_PASSWORD}",
      "api_key: {{ vault.api_key }}",
      "token = process.env.API_TOKEN",
      "secret: $SESSION_SECRET",
      "DATABASE_URL=postgres://user:password@localhost:5432/app",
      "https://user:pass@example.com",
      "ghp_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx",
      "sk-proj-xxxxxxxxxxxxxxxxxxxxxxxxxxxx",
    ]) {
      expect(findCredentials(line), line).toEqual([]);
    }
  });

  it("passes hashes, digests, ids and ordinary URLs", () => {
    for (const line of [
      "commit 3f786850e387550fdab836ed7e6dc881de23001b",
      "image sha256:9b2a2c1f3a4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9e0f",
      "contact cnt_01HZX3K9QY7V2B5N8M4P6R0T1W",
      "https://example.com:8080/path@section",
      "re_engagement_campaign_summary_2026",
      "publishable pk_live_4eC39HqLyjWDarjtT1zdp7dc",
      "primary_key: id",
      "MONKEY=banana_split_2026",
    ]) {
      expect(findCredentials(line), line).toEqual([]);
    }
  });

  it("reads a 140,000-character document with nothing in it quickly", () => {
    const text = "The field agents sign customers door to door. ".repeat(3_000);
    const started = Date.now();
    expect(findCredentials(text)).toEqual([]);
    expect(Date.now() - started).toBeLessThan(2_000);
  });
});

describe("findCredentials: time", () => {
  const units = ["a.", "a-", "a+", "sk-", "sk-a", "ghp_", "eyJ", "eyJa.", "xoxb-", "SG.", "re_", "password", "password=", "a:", "a:/", "a://b:", "a://b:c", "x@", " pwd", "_key=", '"token":', "-----BEGIN ", "AKIA", "npm_", "authorization: bearer ", "a.b-", "pass: ", "shpat_", "hf_", "dop_v1_", "password is ", "| password |", "a,", "\t"];
  // In CPU time, not by the clock: on a busy machine the scan waits for a core and does no more work (a
  // loaded machine: up to 1.2 s by the clock, at most 77 ms of CPU). The quadratic URL pattern takes 1.7 s of CPU.
  it("reads a 200,000-character line built to backtrack in linear time, whatever it repeats", () => {
    for (const unit of units) {
      const text = unit.repeat(Math.ceil(200_000 / unit.length));
      const before = process.cpuUsage();
      findCredentials(text);
      redactCredentials(text);
      const spent = process.cpuUsage(before);
      expect((spent.user + spent.system) / 1000, JSON.stringify(unit)).toBeLessThan(400);
    }
  }, 60_000);

  it("still finds a credential at the far end of a very long line", () => {
    const text = `${"lorem ipsum ".repeat(20_000)}password: Tr0ub4dor&3xq`;
    expect(kinds(text)).toEqual(["password-assignment"]);
  });
});

// The handover shapes the risk review found missed: a table with no colon,
// prose, short labels, spreadsheet columns, and bare vendor tokens.
describe("findCredentials: handover shapes", () => {
  const shopify = `shpat_${"4f1c2b9e8d7a6c5b4a3f2e1d0c9b8a7f"}`;
  const hf = `hf_${"AbCdEfGhIjKlMnOpQrStUvWxYz0123456789"}`;
  const digitalocean = `dop_v1_${"4f1c2b9e8d7a6c5b4a3f2e1d0c9b8a7f".repeat(2)}`;
  it.each([
    ["a two-column table with no colon", "Username   admin@client.com\nPassword   Tr0ub4dor&3xq", "password-assignment", 2],
    ["a tab-separated pair", "Password\tTr0ub4dor&3xq", "password-assignment", 1],
    ["prose", "The staging password is Tr0ub4dor&3xq for now.", "password-assignment", 1],
    ["pass:", "pass: Tr0ub4dor&3xq", "password-assignment", 1],
    ["a short real password", "password: Xy7!kq9", "password-assignment", 1],
    ["another language", "Passwort: Tr0ub4dor&3xq", "password-assignment", 1],
    ["a login and its password", "Staging login: admin@client.com / Tr0ub4dor&3xq", "password-assignment", 1],
    ["a CSV column headed password", "service,username,password\nShop admin,ops@client.com,Tr0ub4dor&3xq", "password-column", 2],
    ["a Markdown table column headed secret", "| app | secret |\n|---|---|\n| billing | 9fK2xLq7Pz4m |", "password-column", 3],
    ["a passphrase in a CSV column headed password", "service,username,password\nWiFi,guest,correct horse battery staple", "password-column", 2],
    ["a two-column table labelled Pass", "| User | admin |\n| Pass | Tr0ub4dor&3xq |", "password-assignment", 2],
    ["a bare Shopify token", `Admin API token ${shopify}`, "shopify-token", 1],
    ["a bare Hugging Face token", hf, "huggingface-token", 1],
    ["a bare DigitalOcean token", digitalocean, "digitalocean-token", 1],
    ["an AWS secret access key, labelled with no colon", "AWS Secret Access Key wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY", "aws-secret-key", 1],
  ])("finds %s", (_what, text, kind, line) => {
    expect(findCredentials(text)).toContainEqual({ kind, line });
  });

  it.each([
    "Password   (ask the office manager)",
    "The password is sent by text message.",
    "bypass: lane 3",
    "PW: none",
    "Login: see the vault / ask IT",
    "service,username,password\nShop admin,ops@client.com,*****",
    "| step | secret |\n|---|---|\n| 1 | none |",
    "shpat_ is the prefix Shopify gives admin tokens",
    "If they say no, we pass\non the pilot, keep the relationship warm and come back in Q2 with Sigma-style proof.",
    // The same wrap with a secret word last: a header with words before the secret word takes no cell with a space.
    "If they ask for it, we send the token\nby email, and they keep it somewhere safe.",
    // A test report's verdicts: "pass" is a word for a result, a ticket or a decision before it is a password.
    "| Test | Pass | Notes |\n|---|---|---|\n| Checkout | Passed | Regression-free |",
    "| Pass | Regression suite green on staging |",
  ])("passes %j", (text) => {
    expect(findCredentials(text)).toEqual([]);
  });
});

describe("redactCredentials", () => {
  it("replaces each value with a marker and keeps everything around it", () => {
    const { text, hits } = redactCredentials("host: db\npassword: Hunter2Hunter2!\nport: 5432");
    expect(text).toBe("host: db\npassword: [credential removed]\nport: 5432");
    expect(hits).toEqual([{ kind: "password-assignment", line: 2 }]);
  });

  it("removes a private key's body and keeps its two fence lines", () => {
    const pem = "-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA0Zp7nX4cQ2v9\nLm8sK1tYb3RfWqJ6uH5gD2eC0aB9\n-----END RSA PRIVATE KEY-----";
    const { text } = redactCredentials(`Appendix\n${pem}\nThanks`);
    expect(text).toBe("Appendix\n-----BEGIN RSA PRIVATE KEY-----\n[credential removed]\n-----END RSA PRIVATE KEY-----\nThanks");
  });

  it("removes vendor tokens, URL passwords and table cells, and only them", () => {
    const { text } = redactCredentials(
      `token ${ghp} here\npostgres://crm:s3cr3tPassw0rd@db:5432/crm\nservice,password\nshop,Tr0ub4dor&3xq`,
    );
    expect(text).toBe("token [credential removed] here\npostgres://crm:[credential removed]@db:5432/crm\nservice,password\nshop,[credential removed]");
    expect(text).not.toContain("s3cr3t");
  });

  it("leaves text with nothing in it exactly as it was", () => {
    const plain = "The field agents sign customers door to door.\r\nTwice a week.";
    expect(redactCredentials(plain)).toEqual({ text: plain, hits: [] });
  });
});

describe("describeCredentials", () => {
  it("groups lines by kind, naming no value", () => {
    expect(
      describeCredentials([
        { kind: "private-key", line: 3 },
        { kind: "github-token", line: 9 },
        { kind: "github-token", line: 12 },
      ]),
    ).toBe("private-key (line 3); github-token (lines 9, 12)");
    expect(describeCredentials([])).toBe("");
  });
});
