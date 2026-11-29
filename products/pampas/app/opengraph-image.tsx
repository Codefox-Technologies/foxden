import { ImageResponse } from "next/og";
import { denHead, shareCardImage } from "@/packages/brand/react/ShareCard";
import { SHARE_CARD_SIZE } from "@/packages/brand/react/suite-head";

// The card every Pampas Forms link unfurls into (packages/brand/react/ShareCard.tsx), drawn once at build.
export const alt = "Pampas Forms";
export const size = SHARE_CARD_SIZE;
export const contentType = "image/png";

export default function Image() {
  return shareCardImage(ImageResponse, { id: "pampas", name: "Pampas Forms", line: "Forms you build, send and collect on your own server.", canon: "v9", mark: denHead("pampas", "v9") });
}
