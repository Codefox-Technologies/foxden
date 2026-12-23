import { cn } from "@/lib/utils";

/**
 * The name of the company running this instance, set as text. Deliberately NOT `CodefoxWordmark`: the
 * portal belongs to the client, and the partner has never heard of us. `name` is optional because the
 * error boundary has no database.
 */
export function PortalWordmark({ name, className }: { name?: string | null; className?: string }) {
  return (
    <span className={cn("block truncate text-base font-semibold tracking-[-0.02em]", className)}>
      {name || "Partner portal"}
    </span>
  );
}
