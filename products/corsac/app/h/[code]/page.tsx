import type { Metadata } from "next";
import { PhoneSign } from "@/packages/brand/react/PhoneSign";
import styles from "./phone.module.css";

export const metadata: Metadata = { title: "Sign" };
export const dynamic = "force-dynamic";

/**
 * Shows nothing about the document: not its title, parties or pages. Otherwise a photograph of somebody's
 * screen would disclose what they are signing.
 */
export default async function HandoffPage({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  return (
    <PhoneSign code={code} resolveUrl="/api/h/resolve" deliverUrl="/api/h/deliver" classes={styles} />
  );
}
