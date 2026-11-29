import type { Metadata } from "next";
import { PhoneSign } from "@/packages/brand/react/PhoneSign";
import styles from "./phone.module.css";

export const metadata: Metadata = { title: "Sign" };
export const dynamic = "force-dynamic";

/**
 * The phone leg of a signing handoff.
 *
 * Renders nothing about the document — not its title, not its parties, not its
 * pages. A scanned QR is a capability to hand back one image, and a page that
 * showed the agreement would turn a photograph of somebody's screen into a
 * disclosure of what they are signing.
 */
export default async function HandoffPage({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  return (
    <PhoneSign code={code} resolveUrl="/api/h/resolve" deliverUrl="/api/h/deliver" classes={styles} />
  );
}
