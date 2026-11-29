import { ImageResponse } from "next/og";
import { denHead, shareCardImage } from "@/packages/brand/react/ShareCard";
import { SHARE_CARD_SIZE } from "@/packages/brand/react/suite-head";

// The card every Culpeo Agent link unfurls into (packages/brand/react/ShareCard.tsx), drawn once at build.
export const alt = "Culpeo Agent";
export const size = SHARE_CARD_SIZE;
export const contentType = "image/png";

export default function Image() {
  return shareCardImage(ImageResponse, { id: "communications", name: "Culpeo Agent", line: "Your team’s conversations, together.", canon: "v9", mark: denHead("culpeo", "v9") });
}
