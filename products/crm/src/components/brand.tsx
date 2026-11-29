import { cn } from "@/lib/utils";

/**
 * The Partner Portal's lockup — the name of the company running this instance,
 * set as text. Everything else Fennec draws of itself (the mark, the FENNEC ·
 * CRM lockup, the "by Codefox" byline, the CODEFOX anchor wordmark) is the
 * suite's, from `@brand/react/Lockup`.
 *
 * Deliberately NOT `CodefoxWordmark`. That asset is an outlined drawing of OUR
 * name, and the portal belongs to the client: the partner reading it was
 * invited by them, has a commercial relationship with them, and has never heard
 * of us. A client has no SVG of their own here and will not have one until
 * somebody builds a logo upload, so their name is set in the UI face rather
 * than drawn — which is the half that needs no asset, no storage and no
 * feature. The fennec mark stays where it belongs, on the CRM the client's own
 * staff bought.
 *
 * `name` is optional because the portal's error boundary is a client component:
 * Next instantiates it itself, so nothing can hand it a value read from the
 * database. Naming the room there is honest, where naming the vendor was not.
 */
export function PortalWordmark({ name, className }: { name?: string | null; className?: string }) {
  return (
    <span className={cn("block truncate text-base font-semibold tracking-[-0.02em]", className)}>
      {name || "Partner portal"}
    </span>
  );
}
