import { notFound } from "next/navigation";

export const dynamic = "force-dynamic";

/**
 * A rewrite cannot carry its status to the wire, so the share's door rewrites here and this page answers not
 * found. It reads nothing of the link.
 */
export default function ShareGonePage(): never {
  notFound();
}
