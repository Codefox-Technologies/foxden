import type { Metadata } from "next";
import { PhoneSign } from "@/packages/brand/react/PhoneSign";
import styles from "./phone.module.css";
import { genericOgMetadata } from "@/lib/og/metadata";

// A respondent's phone, on someone else's form: no Pampas in the tab (white label).
export const metadata: Metadata = genericOgMetadata("Add your signature");
export const dynamic = "force-dynamic";

/**
 * The phone leg of a signature handoff. Renders nothing about the form — not
 * its name, not its questions. A scanned QR is a capability to hand back one
 * image, and a page that showed the form would turn a photograph of
 * somebody's screen into a disclosure of what they are answering.
 */
export default async function HandoffPage({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  return (
    <PhoneSign
      code={code}
      resolveUrl="/api/public/h/resolve"
      deliverUrl="/api/public/h/deliver"
      classes={styles}
    />
  );
}
