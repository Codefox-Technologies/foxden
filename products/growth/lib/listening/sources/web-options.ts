export const WEB_OPTIONS = {
  perplexity: {
    name: "Perplexity",
    terms: "https://www.perplexity.ai/en-GB/hub/legal/perplexity-api-terms-of-service-search",
    setup: "Create a Search API key. To use an existing standing query, enter its Search monitor ID beside the exact watch term. Other terms use individual searches. The provider can retain queries. Leave private terms out.",
    cost: "US$5 per 1,000 individual searches. A successful scheduled search costs US$0.001 at the provider. Checked 21 December 2026.",
  },
  brave: {
    name: "Brave Search",
    terms: "https://api-dashboard.search.brave.com/documentation/resources/terms-of-service",
    setup: "Get a Web Search API key on a plan that explicitly permits storing results. Standard search access alone is insufficient.",
    cost: "Custom agreement for storage. Confirm your price with Brave. Checked 21 December 2026.",
  },
};
