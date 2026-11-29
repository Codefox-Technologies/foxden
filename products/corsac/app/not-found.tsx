import type { Metadata } from "next";
import Link from "next/link";
import { BrandScreen } from "@/components/brand/BrandScreen";

export const metadata: Metadata = { title: "Not found" };

/**
 * Any address that names nothing: a mistyped or cut-off signing or verify link,
 * a document the viewer may not open (the page says not-found rather than
 * confirm it exists), or an old bookmark. On the same standing card as the
 * other entry screens, so a signer who lands here still knows where they are.
 */
export default function NotFound() {
  return (
    <BrandScreen>
      <h1 className="fx-screen-title">Nothing is at this address</h1>
      <p className="fx-screen-body">
        The link may be mistyped or cut short, or what it pointed to was removed or is not shared
        with you. If it came in an email, open it from the email again, or ask the sender for a new
        one.
      </p>
      <p className="fx-screen-foot">
        <Link href="/">Go to Corsac Sign</Link>
      </p>
    </BrandScreen>
  );
}
