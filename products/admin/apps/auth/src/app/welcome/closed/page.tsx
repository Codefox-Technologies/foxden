import { SetupLinkClosed } from "@/components/setup-link-closed";

export const metadata = { title: "Set up", robots: { index: false, follow: false } };

/**
 * The setup link's refusals land here, so a refused token is never left in a page's address, which would
 * repeat it in its HTML.
 */
export default async function SetupLinkClosedPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  return <SetupLinkClosed expired={(await searchParams).expired === "1"} />;
}
