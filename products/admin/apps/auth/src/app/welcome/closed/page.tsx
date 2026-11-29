import { SetupLinkClosed } from "@/components/setup-link-closed";

export const metadata = { title: "Set up", robots: { index: false, follow: false } };

/**
 * The setup link's refusal, at an address of its own: `GET /welcome?token=…` and
 * `POST /api/auth/setup` both send a refusal here, so a refused token is never
 * left in the address of a page (which would repeat it in its HTML).
 */
export default async function SetupLinkClosedPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  return <SetupLinkClosed expired={(await searchParams).expired === "1"} />;
}
