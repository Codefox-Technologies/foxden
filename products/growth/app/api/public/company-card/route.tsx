import { ImageResponse } from "next/og";
import { readerCompany } from "@/lib/campaigns/reader";
import { getDb } from "@/lib/db/client";
import { COMPANY_CARD_SIZE, CompanyCard } from "@/lib/public/company-card";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  const image = new ImageResponse(<CompanyCard company={await readerCompany(getDb())} />, COMPANY_CARD_SIZE);
  image.headers.set("cache-control", "public, max-age=3600");
  return image;
}
