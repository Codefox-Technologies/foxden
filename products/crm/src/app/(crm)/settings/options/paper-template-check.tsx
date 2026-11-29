import { CheckCircle2, CircleAlert } from "lucide-react";
import { db } from "@/db/client";
import { activePaperKinds } from "@/modules/paper/kinds";
import { checkKeyHolder, checkPaperTemplates } from "@/modules/paper/templates";

/**
 * Whose Corsac key this instance holds, then each template it draws paper
 * from, asked of Corsac with that key: its title when the key can see it, else
 * why not. A template the key cannot reach fails every draft of that kind
 * and a person's key reaches only that person's templates; here an
 * admin sees both before a deal does. Every active kind of every pipeline,
 * as the daily check asks (`activePaperKinds`).
 */
export async function PaperTemplateCheck({ configured }: { configured: readonly string[] }) {
  const [rows, key] = await Promise.all([activePaperKinds(db).then((kinds) => checkPaperTemplates(configured, kinds)), checkKeyHolder()]);
  return (
    <div className="space-y-2">
      <p className="flex items-start gap-2 text-sm">
        {key.warning ? (
          <CircleAlert className="mt-0.5 size-4 shrink-0 text-danger-600" aria-hidden />
        ) : (
          <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-success-700" aria-hidden />
        )}
        <span>
          <span className="font-medium">Corsac key</span>{" "}
          {key.holder ? (
            <span className="text-xs text-muted-foreground">
              {key.holder.name} ({key.holder.email}), {key.holder.kind === "agent" ? "an agent" : "a person"}
            </span>
          ) : null}
          {key.warning ? (
            <span className="block text-xs text-danger-600" role="alert">{key.warning}</span>
          ) : null}
        </span>
      </p>
      {rows.length > 0 ? <TemplateRows rows={rows} /> : null}
    </div>
  );
}

function TemplateRows({ rows }: { rows: Awaited<ReturnType<typeof checkPaperTemplates>> }) {
  return (
    <ul className="space-y-2" aria-label="Templates, as Corsac sees them">
      {rows.map((row) => (
        <li key={row.templateId} className="flex items-start gap-2 text-sm">
          {row.error ? (
            <CircleAlert className="mt-0.5 size-4 shrink-0 text-danger-600" aria-hidden />
          ) : (
            <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-success-700" aria-hidden />
          )}
          <span>
            <span className="font-medium">{row.usedFor.join(", ")}</span>{" "}
            <span className="font-mono text-xs text-muted-foreground">{row.templateId}</span>
            {row.error ? (
              <span className="block text-xs text-danger-600" role="alert">{row.error}</span>
            ) : (
              <span className="block text-xs text-muted-foreground">“{row.title}”, readable with this instance&apos;s key.</span>
            )}
          </span>
        </li>
      ))}
    </ul>
  );
}
