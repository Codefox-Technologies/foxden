/**
 * Codefox Admin → Usage, shown beside words saying Admin refused an AI call or
 * that AI's limits live there. The href comes from the server
 * (`adminUsageUrl()` in lib/ai/client.ts, built from the suite origin helper),
 * so this never names a host of its own; no href, no link.
 */
export function AdminUsageLink({ href, className }: { href?: string | null; className?: string }) {
  if (!href) return null;
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className={className ?? "font-medium text-accent-ink underline underline-offset-2"}
    >
      Open Foxden Admin → Usage
    </a>
  );
}
