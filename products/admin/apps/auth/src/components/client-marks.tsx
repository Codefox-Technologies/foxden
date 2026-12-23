/**
 * Third-party trademarks in `public/logos/clients/`, used to identify a client, in the brands' own colours.
 * antigravity.svg is a placeholder drawn here, not Google's mark: replace it with the official file.
 * `onBrand` is the label colour on `brand`, chosen so the pair clears 4.5:1.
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

export function clientBrand(id: ClientId): string {
  return CLIENTS[id].brand;
}

export function ClientMark({ id, className = "" }: { id: ClientId; className?: string }) {
  return (
    <span className={`client-tile ${className}`.trim()}>
      <img src={CLIENTS[id].logo} alt="" draggable={false} />
    </span>
  );
}
