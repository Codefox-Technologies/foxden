import { ImageResponse } from "next/og";
import { denHead, shareCardImage } from "@brand/react/ShareCard";
import { SHARE_CARD_SIZE } from "@brand/react/suite-head";

export const alt = "Fennec";
export const size = SHARE_CARD_SIZE;
export const contentType = "image/png";

export default function Image() {
  return shareCardImage(ImageResponse, { id: "fennec", name: "Fennec", line: "Fennec relationship OS for your team", canon: "v9", mark: denHead("fennec", "v9") });
}
