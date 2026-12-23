import { Chip } from "@brand/react/controls";
import { contrast } from "../kit";
import { Page, Section } from "../kit";
import { PRODUCTS } from "../products";
import { useVars } from "../vars";
import type { PageProps } from "./index";

type Pair = { fg: string; bg: string; floor: number; label: string };
type Role = { token: string; role: string; pairs: Pair[] };

const T = (name: string) => `--brand-v9-${name}`;
const on = (fg: string, bg: string, label: string, floor = 4.5): Pair => ({ fg: T(fg), bg: T(bg), floor, label });

/** The worn product's roles (spec 5.2 to 5.8) and the pairs the gates measure (spec 11). */
const ROLES: Role[] = [
  { token: T("accent"), role: "Accent", pairs: [on("on-fill", "accent", "white on it")] },
  { token: T("fill"), role: "Fill: primary, active rail page", pairs: [on("on-fill", "fill", "white on it")] },
  {
    token: T("accent-ink"),
    role: "Accent as text, focus ring",
    pairs: [on("accent-ink", "paper", "on white"), on("accent-ink", "accent-soft", "on the selection wash"), on("accent-ink", "accent-soft-2", "on the stronger wash"), on("accent-ink", "panel", "on the panel")],
  },
  { token: T("accent-soft"), role: "Selection wash", pairs: [on("ink", "accent-soft", "ink on it")] },
  { token: T("accent-soft-2"), role: "Stronger wash", pairs: [] },
  { token: T("accent-line"), role: "Accent edge", pairs: [on("accent-line", "paper", "on white", 3)] },
  { token: T("accent-deep"), role: "Deep: page titles", pairs: [on("accent-deep", "wash", "on the head wash")] },
  { token: T("wash"), role: "Head band wash", pairs: [on("ink", "wash", "ink on it"), on("muted", "wash", "muted on it")] },
  { token: T("panel"), role: "Panel", pairs: [on("ink", "panel", "ink on it"), on("muted", "panel", "muted on it")] },
  { token: T("rail"), role: "Rail", pairs: [on("rail-ink", "rail", "rail ink"), on("rail-ink-2", "rail", "rail ink 2"), on("rail-mark", "rail", "the side marker", 3)] },
  { token: T("rail-hover"), role: "Rail hover", pairs: [on("rail-ink", "rail-hover", "rail ink"), on("rail-ink-2", "rail-hover", "rail ink 2")] },
  { token: T("rail-raise"), role: "Rail raise", pairs: [on("rail-ink", "rail-raise", "rail ink"), on("rail-ink-2", "rail-raise", "rail ink 2"), on("rail-mark", "rail-raise", "rail focus", 3)] },
  { token: T("rail-line"), role: "Rail line", pairs: [] },
  { token: T("rail-ink"), role: "Rail ink", pairs: [] },
  { token: T("rail-ink-2"), role: "Rail ink 2", pairs: [] },
  { token: T("rail-mark"), role: "Light tint: marker, descriptor, rail focus", pairs: [] },
  { token: T("ink"), role: "Ink", pairs: [on("ink", "paper", "on white")] },
  { token: T("ink-2"), role: "Ink 2", pairs: [on("ink-2", "paper", "on white")] },
  { token: T("muted"), role: "Muted", pairs: [on("muted", "paper", "on white")] },
  { token: T("faint"), role: "Faint: never on a panel", pairs: [on("faint", "paper", "on white")] },
  { token: T("line"), role: "Line", pairs: [] },
  { token: T("line-soft"), role: "Line soft", pairs: [] },
  { token: T("line-strong"), role: "Line strong", pairs: [] },
  { token: T("hover"), role: "Hover ground", pairs: [] },
  { token: T("control-line"), role: "Control edge", pairs: [on("control-line", "paper", "on white", 3)] },
];

const SUITE: Role[] = [
  ...(["success", "warning", "danger", "info"] as const).flatMap((s) => [
    { token: T(`${s}-ink`), role: `${s[0]!.toUpperCase()}${s.slice(1)} text`, pairs: [on(`${s}-ink`, "paper", "on white"), on(`${s}-ink`, `${s}-soft`, "on its soft")] },
    { token: T(`${s}-soft`), role: `${s[0]!.toUpperCase()}${s.slice(1)} soft`, pairs: [] },
    {
      token: T(`${s}-solid`),
      role: `${s[0]!.toUpperCase()}${s.slice(1)} solid (marks)`,
      pairs: s === "warning" ? [on("warning-solid", "paper", "a mark on white", 3)] : [on("on-fill", `${s}-solid`, "white on it")],
    },
  ]),
  { token: T("attention-edge"), role: "Attention edge (topaz)", pairs: [on("attention-edge", "paper", "on white", 3), on("attention-edge", "attention-wash", "on its wash", 3)] },
  { token: T("attention-wash"), role: "Attention wash", pairs: [on("warning-ink", "attention-wash", "amber figure on it")] },
  { token: T("urgent-card-edge"), role: "Urgent board-card edge", pairs: [on("urgent-card-edge", "paper", "on white", 3)] },
  { token: T("urgent-row-wash"), role: "Overdue row wash", pairs: [on("danger-ink", "urgent-row-wash", "danger text on it")] },
  { token: T("gauge-line"), role: "Gauge and clock lines", pairs: [on("gauge-line", "paper", "on white", 3), on("gauge-line", "panel", "on the panel", 3)] },
  ...(["azure", "jade", "rose", "bronze", "green"] as const).map((h) => ({
    token: T(`person-${h}-ink`),
    role: `Person ${h}`,
    pairs: [on(`person-${h}-ink`, "paper", "on white"), on(`person-${h}-ink`, `person-${h}-soft`, "on its soft")],
  })),
];

function RoleTable({ roles, keyFor }: { roles: Role[]; keyFor: string }) {
  const names = [...new Set(roles.flatMap((r) => [r.token, ...r.pairs.flatMap((p) => [p.fg, p.bg])]))];
  const [ref, v] = useVars<HTMLDivElement>(names, keyFor);
  return (
    <div className="fx-table-wrap" ref={ref}>
      <table className="fx-table">
        <thead>
          <tr>
            <th>Role</th>
            <th>Value</th>
            <th>Measured here (floor)</th>
          </tr>
        </thead>
        <tbody>
          {roles.map((r) => (
            <tr key={r.token}>
              <td>
                <div className="sr-role">
                  <span className="sr-dot" style={{ background: `var(${r.token})` }} />
                  <span>
                    {r.role}
                    <br />
                    <span className="sr-mono fx-hint">{r.token}</span>
                  </span>
                </div>
              </td>
              <td className="sr-mono">{v[r.token] || "not set"}</td>
              <td>
                <span className="sr-row" style={{ gap: 6 }}>
                  {r.pairs.map((p) => {
                    const ratio = contrast(v[p.fg] ?? "", v[p.bg] ?? "");
                    const ok = ratio >= p.floor;
                    return (
                      <Chip key={p.label} tone={Number.isNaN(ratio) ? "neutral" : ok ? "success" : "danger"} title={`${p.fg} on ${p.bg}`}>
                        {p.label} {Number.isNaN(ratio) ? "n/a" : ratio.toFixed(2)} ({p.floor})
                      </Chip>
                    );
                  })}
                </span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const SIDE = ["accent", "accent-deep", "accent-soft", "wash", "panel", "rail", "rail-mark", "ink", "muted"];

export function ColourPage({ product, v9 }: PageProps) {
  const key = `${product.id}:${v9}`;
  return (
    <Page title="Colour" lede="Chosen by eye; AA contrast is the one hard floor. Every value below is read from the live cascade and every ratio computed in this browser, so a token that moves shows here at once.">
      <Section title={`${product.name}, the worn product`} lede="The roles of section 5, with the gate pairs of section 11 measured on the spot.">
        <RoleTable roles={ROLES} keyFor={key} />
      </Section>
      <Section title="Every product, side by side" lede="Each column wears its own product. Pale tints converge; a close pair is told apart by the head, the lockup's words and the page.">
        <div className="sr-cols-7">
          <span />
          {PRODUCTS.map((p) => (
            <span key={p.id} className="sr-state-name">
              {p.name}
            </span>
          ))}
          {SIDE.map((name) => [
            <span key={name} className="sr-mono fx-hint">
              {name}
            </span>,
            ...PRODUCTS.map((p) => <div key={`${name}-${p.id}`} data-product={p.id} className="sr-chip-swatch" style={{ background: `var(--brand-v9-${name})`, border: "1px solid var(--fx-line)" }} title={`${p.name} ${name}`} />),
          ])}
        </div>
      </Section>
      <Section title="The suite's own" lede="The four statuses retuned into the jewel family, attention and its topaz edge, the urgent edges, the gauge line and the five person hues.">
        <RoleTable roles={SUITE} keyFor={key} />
      </Section>
    </Page>
  );
}
