/**
 * Settings, Fennec (design §14), a manager's: whether Fennec is connected (`fennecPeer()`: its origin, never
 * the secret), the space type linked to Fennec companies (0043) in its own words, who manages the spaces Fennec's
 * events make, what has come across, and a space for each company Fennec named before a type was linked. Whether
 * Fennec keeps its client documents here is Fennec's own setting, so this section only says where it is.
 */
import Link from "next/link";
import { requirePageUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { fennecConnection, type FennecConnectionView } from "@/lib/integrations/fennec/settings";
import { Chip } from "@/packages/brand/react/controls";
import { FennecManagerForm, MakeCompanySpacesForm } from "./FennecForms";
import { StateChip } from "@/components/StateChip";
import { Facts } from "@/packages/brand/react/Frame";
import { SettingsCard } from "./SettingsCard";

/**
 * `pairing` false while Foxden Admin is connected: whether the pair is set is a fact about the server, which Admin's
 * setup page shows for every product, so the line that says it is not drawn. The rest is Library's own.
 */
export async function FennecConnection({ pairing = true }: { pairing?: boolean }) {
  const user = await requirePageUser();
  if (user.role !== "admin") return null;
  return <FennecConnectionPanel view={await fennecConnection(getDb(), viewerOf(user))} pairing={pairing} />;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function FennecConnectionPanel({ view, pairing = true }: { view: FennecConnectionView; pairing?: boolean }) {
  const type = view.companyType;
  const facts = [
    { label: "Spaces", value: type ? `${plural(view.linkedSpaces, `space in ${type.plural} is`, `spaces in ${type.plural} are`)} linked to a Fennec company.` : <>No space type is linked to Fennec companies yet. Link one in <Link className="fx-link" href="/settings/space-types">Space types</Link>.</> },
    { label: "Documents", value: `${plural(view.documentsMoved, "document has", "documents have")} moved in from Fennec. Whether Fennec keeps its documents here is chosen in Fennec, under Settings, Documents.` },
  ];
  return (
    <SettingsCard
      id="settings-fennec"
      title="Fennec"
      subtitle={type ? `Each company in Fennec has its own space in ${type.plural}, made for it when Fennec first names it.` : "Each company in Fennec can have its own space here."}
      aside={!pairing ? undefined : view.origin ? <StateChip state="success">Connected</StateChip> : <Chip tone="quiet">Not connected</Chip>}
    >
      <div className="lib-stack lib-setting-body">
        {pairing && !view.origin && <p className="lib-lede">Fennec is not connected to Vulpes yet, so no company is given a space. Whoever looks after the server connects the two. What is chosen below is kept for then.</p>}
        <Facts items={facts} />
        {type && view.companiesWithoutSpace > 0 && <MakeCompanySpacesForm count={view.companiesWithoutSpace} plural={type.plural} />}
        <FennecManagerForm people={view.people} chosenId={view.chosenId} fallbackName={view.chosenId ? null : (view.manager?.name ?? null)} plural={type?.plural ?? null} />
        {view.twoSpacesMatch.length > 0 && (
          // A company whose names match two spaces made by hand: nothing was made or linked, and a person picks.
          <div className="lib-stack lib-tight lib-setting-body" role="note" aria-labelledby="fennec-two-match">
            <h3 id="fennec-two-match" className="lib-group-label">Companies named like more than one space</h3>
            <p className="fx-hint">More than one space here is named like each of these, so none was linked. Open the right space&apos;s settings and link it to its company under Type.</p>
            <ul className="lib-people">
              {view.twoSpacesMatch.map((c) => (
                <li key={c.companyId} className="lib-person-row">
                  <span className="lib-row-title">{c.name}</span>
                  <span className="lib-row-meta">
                    {c.spaces.map((sp, i) => (
                      <span key={sp.slug}>
                        {i > 0 && (i === c.spaces.length - 1 ? " or " : ", ")}
                        <Link className="fx-link" href={`/s/${sp.slug}/settings#space-type`}>{sp.name}</Link>
                      </span>
                    ))}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}
        {view.ended.length > 0 && (
          <div className="lib-stack lib-tight lib-setting-body">
            <h3 className="lib-group-label">Companies removed in Fennec</h3>
            <ul className="lib-people">
              {view.ended.map((e) => (
                <li key={`${e.name}:${e.note}`} className="lib-person-row">
                  <span className="lib-row-title">{e.name}</span>
                  <span className="lib-row-meta">{e.note}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </SettingsCard>
  );
}
