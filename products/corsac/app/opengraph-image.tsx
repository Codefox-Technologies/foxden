import { ImageResponse } from "next/og";
import { denHead, shareCardImage } from "@/packages/brand/react/ShareCard";
import { SHARE_CARD_SIZE } from "@/packages/brand/react/suite-head";

// The card every Corsac Sign link unfurls into (packages/brand/react/ShareCard.tsx), drawn once at build.
export const alt = "Corsac Sign";
export const size = SHARE_CARD_SIZE;
export const contentType = "image/png";

export default function Image() {
  return shareCardImage(ImageResponse, { id: "corsac", name: "Corsac Sign", line: "Self-hosted e-signatures, sealed and verifiable", canon: "v9", mark: denHead("corsac", "v9") });
}
