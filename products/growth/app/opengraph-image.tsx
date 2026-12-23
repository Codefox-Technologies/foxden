import { ImageResponse } from "next/og";
import { shareCardImage } from "@/packages/brand/react/ShareCard";
import { SHARE_CARD_SIZE } from "@/packages/brand/react/suite-head";
import { HEAD } from "@/lib/brand/head";
import { GROWTH_MARK } from "@/lib/brand/mark";

export const alt = HEAD.fullName;
export const size = SHARE_CARD_SIZE;
export const contentType = "image/png";

export default function Image() {
  return shareCardImage(ImageResponse, { id: "growth", canon: "v9", name: HEAD.fullName, line: HEAD.description, mark: GROWTH_MARK });
}
