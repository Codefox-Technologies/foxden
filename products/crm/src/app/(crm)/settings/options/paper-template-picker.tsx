import { originFor } from "@codefox/shared/apps/registry.ts";
import { Select } from "@brand/react/controls";
import { ActionForm } from "@/components/action-form";
import { Field } from "@/components/ui";
import { db } from "@/db/client";
import { humanizeOption } from "@/modules/leads/constants";
import { PAPER_FACTS, PAPER_ROLES, fieldMapFor, templateFor } from "@/modules/paper/config";
import { activePaperKinds } from "@/modules/paper/kinds";
import { describePaperTemplate, usableTemplates } from "@/modules/paper/templates";
import { SaveRow } from "../components";
import { setPaperTemplateMapAction, setPaperTemplatePicksAction } from "./actions";

const ROLE_WORDS: Record<(typeof PAPER_ROLES)[number], string> = {
  counterparty: "The other company's signer",
  us: "Our signatory",
};

/**
 * The template each agreement kind is drawn from, picked by its title from the
 * ones Corsac lets this instance's key use, then who signs as each of a
 * template's roles and which box takes each fact, picked from the template's
 * own fields. It writes `paper_templates` and `paper_fields` as the text forms
 * do (the fresh-install test: setting this up meant reading ids
 * through MCP and typing them in).
 */
export async function PaperTemplatePicker({ templates, fields }: { templates: readonly string[]; fields: readonly string[] }) {
  const corsacOrigin = originFor("corsac", process.env);
  const [kinds, usable] = await Promise.all([activePaperKinds(db), usableTemplates()]);
  const byKey = new Map(kinds.map((k) => [k.key, k.label]));
  const offered = usable.ok ? usable.templates : [];
  const picked = [...byKey.keys()].map((key) => ({ key, label: byKey.get(key)!, id: templateFor(templates, null, key) ?? "" }));
  const chosen = [...new Set(picked.map((p) => p.id).filter(Boolean))];
  const described = await Promise.all(chosen.map(async (id) => ({ id, res: await describePaperTemplate(id) })));

  return (
    <div className="space-y-6">
      {!usable.ok ? <p className="text-xs text-danger-600" role="alert">{usable.error}</p> : null}
      {byKey.size === 0 ? (
        <p className="text-xs text-muted-foreground">No pipeline sends an agreement yet: add a kind with Edit list… on a deal&apos;s Agreements panel.</p>
      ) : (
        <ActionForm action={setPaperTemplatePicksAction} className="space-y-4">
          {picked.map((p) => (
            <Field key={p.key} label={p.label}>
              <Select key={p.id} name={`kind:${p.key}`} defaultValue={p.id} aria-label={`${p.label} template`}>
                <option value="">Not drawn</option>
                {offered.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.title}
                  </option>
                ))}
                {p.id && !offered.some((t) => t.id === p.id) ? <option value={p.id}>{p.id} (Corsac does not list it for this key)</option> : null}
              </Select>
            </Field>
          ))}
          <SaveRow
            note={
              <p>
                A template missing here is not shared with the organisation: open it in{" "}
                {corsacOrigin ? <a className="underline" href={corsacOrigin} target="_blank" rel="noopener noreferrer">Corsac</a> : "Corsac"} and
                pick Share with members. A template with one signer is theirs at once; one with two asks below which is ours.
              </p>
            }
          />
        </ActionForm>
      )}
      {described.map(({ id, res }) => {
        if (!res.ok) return <p key={id} className="text-xs text-danger-600">{res.error}</p>;
        const map = fieldMapFor(fields, id);
        const roleOf = (roleName: string) => PAPER_ROLES.find((r) => map.roles[r] === roleName) ?? "";
        const signsAsUs = res.template.roles.some((r) => roleOf(r.roleName) === "us");
        return (
          <ActionForm key={id} action={setPaperTemplateMapAction} className="space-y-4 border-t border-border pt-4">
            <input type="hidden" name="template" value={id} />
            <p className="text-sm font-semibold">{res.template.title}</p>
            {res.template.roles.map((r) => (
              <Field key={r.roleName} label={`Who signs as ${r.roleName}`}>
                <Select key={roleOf(r.roleName)} name={`role:${r.roleName}`} defaultValue={roleOf(r.roleName)}>
                  <option value="">Nobody from Fennec</option>
                  {PAPER_ROLES.map((role) => (
                    <option key={role} value={role}>
                      {ROLE_WORDS[role]}
                    </option>
                  ))}
                </Select>
              </Field>
            ))}
            <div className="grid gap-4 sm:grid-cols-2">
              {PAPER_FACTS.map((fact) => (
                <Field key={fact} label={humanizeOption(fact)}>
                  <Select key={map.facts[fact] ?? ""} name={`fact:${fact}`} defaultValue={map.facts[fact] ?? ""}>
                    <option value="">Left for the signer</option>
                    {res.template.fields.map((f) => (
                      <option key={f.id} value={f.id}>
                        {`${f.label || humanizeOption(f.type)}${f.roleName ? `, ${f.roleName}` : ""}, page ${f.page}`}
                      </option>
                    ))}
                  </Select>
                </Field>
              ))}
            </div>
            <SaveRow note={signsAsUs ? <p>Our side signs as the brand&apos;s signatory, set in Settings → Workspace.</p> : undefined} />
          </ActionForm>
        );
      })}
    </div>
  );
}
