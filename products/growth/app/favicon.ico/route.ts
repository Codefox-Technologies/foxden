import { ImageResponse } from "next/og";
import { iconResponse } from "@/packages/brand/react/ShareCard";
import { GROWTH_MARK } from "@/lib/brand/mark";

// A browser, a feed reader or a link preview asks for /favicon.ico even though every page names its icons.
export const dynamic = "force-static";

export function GET() {
  return iconResponse(ImageResponse, "icon-192.png", GROWTH_MARK);
}
