// Every request names this deployment in its user-agent through `env()`, which
// validates the whole schema and caches it on the first fetch.
process.env.DATABASE_URL ??= "postgres://u:p@localhost:5432/test";
process.env.APP_SECRET ??= "test-secret-at-least-32-characters-long";
process.env.APP_ORIGIN = "https://crm.acme.example";

import { describe, expect, it } from "vitest";
import { domainOfUrl, isNeutral, parseCss, parseHead, scrapeBrandKit } from "./scrape";

const HTML = `<!doctype html><html><head>
<meta charset="utf-8">
<title>Acme — Widgets</title>
<link rel="icon" href="/favicon-32.png" sizes="32x32">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<link rel="manifest" href="/site.webmanifest">
<link rel="stylesheet" href="/assets/main.css">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Space+Grotesk:wght@500;700&family=IBM+Plex+Sans">
<meta name="theme-color" content="#0F4761">
<meta property="og:site_name" content="Acme">
<meta property="og:description" content="Widgets for every workflow.">
<meta property="og:image" content="https://acme.com/og/cover.png">
</head><body>
<header><img src="/img/acme-logo.svg" alt="Acme logo" class="site-logo"></header>
<img src="/img/hero.jpg" alt="team photo">
</body></html>`;

const CSS = `:root{--color-primary:#e63946;--surface:#ffffff;--ink:#111827;}
.btn{background:#e63946;color:#fff}
.btn:hover{background:#d62839}
a{color:#e63946}
body{font-family:"Inter", -apple-system, sans-serif; color:#111827; background:#ffffff}
h1{font-family:'Space Grotesk', sans-serif}
.card{border-color:#e5e7eb}`;

describe("parseHead", () => {
  const head = parseHead(HTML);

  it("finds icons, manifest, og tags and the theme color", () => {
    expect(head.favicon).toBe("/favicon-32.png");
    expect(head.appleIcon).toBe("/apple-touch-icon.png");
    expect(head.manifest).toBe("/site.webmanifest");
    expect(head.ogImage).toBe("https://acme.com/og/cover.png");
    expect(head.themeColor).toBe("#0F4761");
    expect(head.siteName).toBe("Acme");
    expect(head.description).toBe("Widgets for every workflow.");
  });

  it("collects stylesheets and Google Font families", () => {
    expect(head.stylesheets).toContain("/assets/main.css");
    expect(head.googleFontFamilies).toEqual(["Space Grotesk", "IBM Plex Sans"]);
  });

  it("degrades to empty on hostile/empty html", () => {
    const empty = parseHead("<p>nothing here");
    expect(empty.stylesheets).toEqual([]);
  });

  it("skips a malformed google-fonts family token instead of throwing", () => {
    // A bad %-escape in the attacker-controlled href makes decodeURIComponent
    // throw; parseHead must swallow that (never-throws contract) and keep the
    // valid family, not dead-letter the whole brand-kit job.
    const out = parseHead(
      '<link rel="stylesheet" href="https://fonts.googleapis.com/css?family=%zz|Roboto">',
    );
    expect(out.googleFontFamilies).toEqual(["Roboto"]);
  });
});

describe("parseCss", () => {
  it("builds a frequency palette and picks the brand token as primary", () => {
    const out = parseCss([CSS]);
    expect(out.palette[0]).toBe("#e63946"); // most used
    expect(out.primary).toBe("#e63946"); // via --color-primary token
    expect(out.palette).toContain("#111827");
  });

  it("prefers a declared theme-color over the stylesheet guess", () => {
    const out = parseCss([CSS], "#0F4761");
    expect(out.primary).toBe("#0f4761");
  });

  it("extracts real font families, skipping generics and var()", () => {
    const out = parseCss([CSS]);
    expect(out.fonts).toEqual(["Inter", "Space Grotesk"]);
  });

  it("never picks a neutral as primary when no token/theme exists", () => {
    const out = parseCss([".a{color:#ffffff}.b{color:#fefefe}.c{color:#00b894}"]);
    expect(out.primary).toBe("#00b894");
  });

  it("rejects a NEUTRAL primary token (shadcn-style --primary ink) for the first accent", () => {
    const out = parseCss([":root{--color-primary:#050505}.a{color:#050505}.b{background:#e9843a}"]);
    expect(out.primary).toBe("#e9843a");
  });

  it("honors a declared primary even with no first-party CSS (no shared-regex lastIndex drift)", () => {
    // A prior call primes the module-level hex regex; a follow-up call with empty
    // cssTexts (site's CSS all external/blocked, primary from theme-color) must
    // still pick the declared primary. The old global-flag .test() started from a
    // stale lastIndex here and silently dropped it.
    parseCss([CSS], "#0F4761");
    const out = parseCss([], "#0F4761");
    expect(out.primary).toBe("#0f4761");
  });
});

describe("helpers", () => {
  it("isNeutral flags whites/blacks/greys, keeps saturated colors", () => {
    expect(isNeutral("#ffffff")).toBe(true);
    expect(isNeutral("#0a0a0a")).toBe(true);
    expect(isNeutral("#e5e7eb")).toBe(true);
    expect(isNeutral("#e63946")).toBe(false);
    expect(isNeutral("#0f4761")).toBe(false);
  });

  it("domainOfUrl normalizes to a bare registrable host", () => {
    expect(domainOfUrl("https://www.acme.com/about")).toBe("acme.com");
    expect(domainOfUrl("acme.com")).toBe("acme.com");
    expect(domainOfUrl("not a url at all::")).toBeUndefined();
  });
});

describe("scrapeBrandKit SSRF guard", () => {
  // The website URL is partly agent-controlled (refresh_company_brand_kit /
  // capture_company_from_linkedin). scrapeBrandKit must refuse a private,
  // loopback, link-local or cloud-metadata destination BEFORE any fetch — these
  // are IP literals, so hostIsSafe rejects them without a DNS lookup or network.
  it.each([
    "http://169.254.169.254/latest/meta-data/", // AWS/GCP link-local metadata
    "http://127.0.0.1/",
    "https://10.0.0.1/",
    "http://192.168.1.1/",
    "http://[::1]/",
  ])("rejects %s as an unsafe host", async (url) => {
    const res = await scrapeBrandKit(url);
    expect(res).toEqual({ ok: false, reason: "unsafe_host" });
  });

  it("rejects a non-http(s) scheme", async () => {
    // domainOfUrl parses the URL but the host is empty for file: → bad website url.
    const res = await scrapeBrandKit("file:///etc/passwd");
    expect(res.ok).toBe(false);
  });

  // The pre-check only ever saw the FIRST url, so a public page that 302s to
  // cloud metadata used to be fetched: undici followed the Location itself, and
  // the hardened dispatcher is not a backstop because Node skips a custom lookup
  // when the redirect target is already an IP literal. Redirects are followed by
  // hand now, so the observable is the one that matters — the second hop is
  // never requested.
  it("re-checks each redirect hop, so a 302 to cloud metadata is never fetched", async () => {
    const seen: string[] = [];
    const original = globalThis.fetch;
    globalThis.fetch = (async (input: unknown) => {
      seen.push(String(input));
      return new Response(null, {
        status: 302,
        headers: { location: "http://169.254.169.254/latest/meta-data/" },
      });
    }) as typeof fetch;
    try {
      // A public IP literal, so hostIsSafe admits it with no DNS lookup — the
      // test stays offline while still reaching the fetch.
      const res = await scrapeBrandKit("http://93.184.216.34/");
      expect(res).toEqual({ ok: false, reason: "unreachable" });
      // One request, to the page we were asked for. The metadata address was
      // rejected by hostIsSafe before any request was made to it.
      expect(seen).toEqual(["http://93.184.216.34/"]);
    } finally {
      globalThis.fetch = original;
    }
  });

  // The other half of the same change: apex domains redirect. codefox.ai 307s to
  // www, hubspot.com 301s to www, and `companies.website` is stored bare — so
  // refusing every 3xx would have returned an empty brand kit for most real
  // sites. Following a validated hop is the normal path, not the edge case.
  it("follows a redirect to a public host and scrapes the destination", async () => {
    const seen: string[] = [];
    const original = globalThis.fetch;
    globalThis.fetch = (async (input: unknown) => {
      const url = String(input);
      seen.push(url);
      if (url === "http://93.184.216.34/") {
        return new Response(null, { status: 301, headers: { location: "http://93.184.216.35/" } });
      }
      return new Response('<html><head><title>Moved Co</title></head><body></body></html>', {
        status: 200,
        headers: { "content-type": "text/html" },
      });
    }) as typeof fetch;
    try {
      const res = await scrapeBrandKit("http://93.184.216.34/");
      expect(res.ok).toBe(true);
      expect(seen.slice(0, 2)).toEqual(["http://93.184.216.34/", "http://93.184.216.35/"]);
    } finally {
      globalThis.fetch = original;
    }
  });

  it("gives up rather than chasing a redirect chain forever", async () => {
    let calls = 0;
    const original = globalThis.fetch;
    globalThis.fetch = (async () => {
      calls++;
      // Always somewhere else, always public.
      return new Response(null, { status: 302, headers: { location: `http://93.184.216.${calls}/` } });
    }) as typeof fetch;
    try {
      const res = await scrapeBrandKit("http://93.184.216.34/");
      expect(res).toEqual({ ok: false, reason: "unreachable" });
      // The initial request plus MAX_REDIRECTS hops, and then it stops.
      expect(calls).toBe(4);
    } finally {
      globalThis.fetch = original;
    }
  });
});

describe("scrapeBrandKit user-agent", () => {
  // It said crm.codefox.ai from every instance, so a site owner asking who was
  // fetching their page was pointed at the vendor instead of the deployment.
  it("names this deployment as the crawler's contact", async () => {
    const agents: string[] = [];
    const original = globalThis.fetch;
    globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
      agents.push(String((init?.headers as Record<string, string>)["user-agent"]));
      return new Response("<html><head><title>Acme</title></head></html>", {
        status: 200,
        headers: { "content-type": "text/html" },
      });
    }) as typeof fetch;
    try {
      await scrapeBrandKit("http://93.184.216.34/");
      // The page, then its icon: every request says who is asking.
      expect([...new Set(agents)]).toEqual(["FennecBrandKit/1.0 (+https://crm.acme.example)"]);
    } finally {
      globalThis.fetch = original;
    }
  });
});
