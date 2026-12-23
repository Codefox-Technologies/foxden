import Link from "next/link";
import { GitMerge } from "lucide-react";
import { ActionForm } from "@/components/action-form";
import { Popup } from "@/components/popup";
import { db } from "@/db/client";
import { listDuplicateCompanies } from "@/modules/companies/service";
import { renameLead } from "@/modules/leads/noun";
import { getSettings } from "@/modules/settings/registry";
import { ConfirmSubmit } from "../settings/confirm-submit";
import { mergeCompaniesAction } from "./matching-actions";

const SHOWN = 25;

function count(n: number, noun: string): string {
  return n === 0 ? "" : `${n} ${noun}${n === 1 ? "" : "s"}`;
}

/** Names that match once case, punctuation and endings such as Ltd are set aside. Merged by a manager. */
export async function DuplicateCompanies() {
  const [duplicates, settings] = await Promise.all([listDuplicateCompanies(db), getSettings(db)]);
  if (duplicates.length === 0) return null;
  return (
    <Popup
      size="default"
      icon={<GitMerge className="size-4" aria-hidden />}
      label={`Duplicates (${duplicates.length})`}
      title="Merge duplicate companies"
      description="Pick the one to keep. Everything on the others moves onto it, and their names are kept as its other names."
      dialogSize="lg"
    >
      <ul className="space-y-3">
        {duplicates.slice(0, SHOWN).map((group) => (
          <li key={group.normalizedName}>
            <ActionForm action={mergeCompaniesAction} className="rounded-xl border border-border px-4 py-3">
              <p className="font-mono text-xs text-muted-foreground">{group.normalizedName}</p>
              <ul className="mt-3 space-y-2">
                {group.members.map((m, i) => {
                  const attached =
                    m.contacts + m.leads + m.deals + m.partners + m.partnerLeads + m.sites;
                  return (
                    <li key={m.id} className="flex flex-wrap items-center gap-3 text-sm">
                      <label className="flex items-center gap-2">
                        <input
                          type="radio"
                          name="keepId"
                          value={m.id}
                          defaultChecked={i === 0}
                          required
                        />
                        <span className="text-xs font-semibold text-muted-foreground">Keep</span>
                      </label>
                      <input type="hidden" name="mergeId" value={m.id} />
                      <Link
                        href={`/companies/${m.id}`}
                        className="font-medium hover:text-accent-700"
                      >
                        {m.name}
                      </Link>
                      <span className="text-xs text-muted-foreground">
                        {attached === 0
                          ? "nothing attached"
                          : [
                              count(m.contacts, "contact"),
                              // The counted string, never the noun: count() adds a bare "s".
                              renameLead(count(m.leads, "lead"), settings.leadNoun),
                              count(m.deals, "deal"),
                              count(m.partners + m.partnerLeads, "partner record"),
                              count(m.sites, "site"),
                            ]
                              .filter(Boolean)
                              .join(" · ")}
                      </span>
                    </li>
                  );
                })}
              </ul>
              <div className="mt-3 flex justify-end border-t border-border/60 pt-3">
                <ConfirmSubmit
                  confirm={{
                    // The kept one is among the members, so the ones folded in are one fewer.
                    title: group.members.length === 2 ? "Merge the other company into the one you keep?" : `Merge the other ${group.members.length - 1} companies into the one you keep?`,
                    message: "Everything on the others moves onto it, and their names are kept as aliases. This cannot be undone.",
                    confirmLabel: "Merge",
                  }}
                >
                  Merge into the kept company
                </ConfirmSubmit>
              </div>
            </ActionForm>
          </li>
        ))}
      </ul>
      {duplicates.length > SHOWN ? <p className="mt-3 text-xs text-muted-foreground">{`Showing the first ${SHOWN} of ${duplicates.length} groups.`}</p> : null}
    </Popup>
  );
}
