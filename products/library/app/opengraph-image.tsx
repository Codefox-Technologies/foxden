import { ImageResponse } from "next/og";
import { shareCardImage } from "@/packages/brand/react/ShareCard";
import { SHARE_CARD_SIZE } from "@/packages/brand/react/suite-head";
import { VULPES_MARK, HEAD } from "@/lib/brand/head";

// The one card every Library link unfurls into. A page that is public on purpose changes its title,
// never this image: the image is the same for a private page and a room (lib/brand/head.ts).
export const alt = HEAD.name;
export const size = SHARE_CARD_SIZE;
export const contentType = "image/png";

export default function Image() {
  return shareCardImage(ImageResponse, { id: "library", canon: "v9", name: HEAD.name, line: HEAD.description, mark: VULPES_MARK });
}
