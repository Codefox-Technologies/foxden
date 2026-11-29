import { ImageResponse } from "next/og";
import { iconResponse } from "@/packages/brand/react/ShareCard";
import { ICON_FILES } from "@/packages/brand/react/suite-head";
import { VULPES_MARK } from "@/lib/brand/head";

// The tab, home-screen and manifest icons (packages/brand/react/suite-head.ts), drawn at build.
export const dynamic = "force-static";
export const generateStaticParams = () => Object.keys(ICON_FILES).map((file) => ({ file }));

export async function GET(_: Request, { params }: { params: Promise<{ file: string }> }) {
  return iconResponse(ImageResponse, (await params).file, VULPES_MARK);
}
