/**
 * Each assistant's real mark, a static copy in this app's `public/logos/clients/`
 * (the same arrangement as the product marks in `app-mark.tsx`). Third-party
 * trademarks, used to identify the client a person is connecting; their colours
 * are the brands' own, not chassis tokens, which is also why no contrast gate
 * reads them. Copied from:
 *
 * - claude.svg, anthropic.svg, cursor.svg, windsurf.svg, cline.svg, deepseek.svg
 *   — Simple Icons (cdn.simpleicons.org)
 * - gemini.svg — Simple Icons' spark at Gemini's current blue (#4796E3)
 * - vscode.svg — Wikimedia Commons, "Visual Studio Code 1.35 icon"
 * - openai.svg — Wikimedia Commons, "OpenAI logo 2025 (symbol)" (Codex)
 * - hermes.svg — Nous Research's wing (web-assets.nousresearch.com), recoloured
 *   from its white-on-dark fill to ink for the light tile
 * - antigravity.svg — a placeholder drawn here, not Google's mark: replace with the official file
 * - openclaw.svg — docs.openclaw.ai/assets/openclaw.svg
 *
 * `brand` is the client's ground for its action button, and `onBrand` the label
 * colour on it, chosen per brand so the pair clears 4.5:1 (white on the dark
 * marks, a deep tone of the brand on the light ones).
 */

export type ClientId =
  | "claude"
  | "cursor"
  | "vscode"
  | "hermes"
  | "openai"
  | "openclaw"
  | "windsurf"
  | "cline"
  | "antigravity"
  | "deepseek";

const CLIENTS: Record<ClientId, { logo: string; brand: string; onBrand: string }> = {
  claude: { logo: "/logos/clients/claude.svg", brand: "#D97757", onBrand: "#2A1508" },
  cursor: { logo: "/logos/clients/cursor.svg", brand: "#0A0A0A", onBrand: "#FFFFFF" },
  vscode: { logo: "/logos/clients/vscode.svg", brand: "#007ACC", onBrand: "#FFFFFF" },
  hermes: { logo: "/logos/clients/hermes.svg", brand: "#1011B4", onBrand: "#FFFFFF" },
  openai: { logo: "/logos/clients/openai.svg", brand: "#0D0D0D", onBrand: "#FFFFFF" },
  openclaw: { logo: "/logos/clients/openclaw.svg", brand: "#991B1B", onBrand: "#FFFFFF" },
  windsurf: { logo: "/logos/clients/windsurf.svg", brand: "#0B100F", onBrand: "#FFFFFF" },
  cline: { logo: "/logos/clients/cline.svg", brand: "#18181B", onBrand: "#FFFFFF" },
  antigravity: { logo: "/logos/clients/antigravity.svg", brand: "#4285F4", onBrand: "#0B1F44" },
  deepseek: { logo: "/logos/clients/deepseek.svg", brand: "#5786FE", onBrand: "#0D1B3E" },
};

/** A client's brand ground, for its action button. */
export function clientBrand(id: ClientId): string {
  return CLIENTS[id].brand;
}

/** The label colour that clears 4.5:1 on the brand ground. */
export function clientOnBrand(id: ClientId): string {
  return CLIENTS[id].onBrand;
}

/** The client's mark on the same neutral tile AppMark gives a product (the marks are full-colour
 *  art; a brand-washed ground behind them would double up on colour). Decorative: its row names it. */
export function ClientMark({ id, className = "" }: { id: ClientId; className?: string }) {
  return (
    <span className={`client-tile ${className}`.trim()}>
      <img src={CLIENTS[id].logo} alt="" draggable={false} />
    </span>
  );
}
