import type { MetadataRoute } from "next";

// Fennec is an internal, auth-gated tool — it should never be indexed by a
// search engine (SEO) nor scraped for AI training / answer engines (GEO). The
// wildcard rule already blocks every compliant crawler; the named AI agents
// make the intent explicit and cover bots that only match their own token.
const AI_CRAWLERS = [
  "GPTBot",
  "OAI-SearchBot",
  "ChatGPT-User",
  "ClaudeBot",
  "Claude-Web",
  "anthropic-ai",
  "Google-Extended",
  "PerplexityBot",
  "CCBot",
  "Amazonbot",
  "Bytespider",
  "meta-externalagent",
  "cohere-ai",
];

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      { userAgent: "*", disallow: "/" },
      ...AI_CRAWLERS.map((userAgent) => ({ userAgent, disallow: "/" })),
    ],
  };
}
