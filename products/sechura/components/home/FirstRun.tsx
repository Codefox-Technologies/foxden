import Link from "next/link";
import { ArrowRight, ChartGantt, LayoutGrid } from "lucide-react";
import type { ReactNode } from "react";
import { EmptyState } from "@/packages/brand/react/feedback";
import { ICON_SM } from "@/components/ui/icons";
import { dismissWelcomeAction } from "@/app/(work)/home-actions";
import { AskAssistant } from "./AskAssistant";
import { TemplateTile } from "@/components/templates/TemplateTile";
import type { BoardColour } from "@/lib/ui/board-look";
import type { TemplateIcon } from "@/lib/templates/look";
import { ServerForm } from "@/components/ui/ServerForm";
import { PendingButton } from "@/components/ui/PendingButton";

/** Each card goes to a surface that still decides for itself. The guide goes once a board is theirs to open. */
export interface FirstRunTemplate {
  key: string; name: string; description: string; boards: number; automations: number; roles: string[];
  colour?: BoardColour; icon?: TemplateIcon; art?: BoardColour[];
}

const TEMPLATE_LOOK: Record<string, { colour: BoardColour; icon: TemplateIcon; art: BoardColour[] }> = {
  projects: { colour: "plum", icon: "folder", art: ["moss", "sky", "clay"] },
  service: { colour: "teal", icon: "wrench", art: ["sky", "sand", "moss"] },
  orders: { colour: "clay", icon: "package", art: ["indigo", "moss", "rose"] },
  requests: { colour: "sky", icon: "clipboard", art: ["sand", "moss", "plum"] },
};
const OTHER: { colour: BoardColour; icon: TemplateIcon; art: BoardColour[] } = { colour: "indigo", icon: "grid", art: ["sky", "moss", "clay"] };

export function FirstRun({ firstName, workspace, guest, admin, canPropose, assistant, templates, templateCount = 0, day }: {
  firstName: string; workspace: string;
  /** A guest reaches only boards they are added to, never the ones open to everyone here. */
  guest: boolean;
  /** Installs templates, creates boards at once (config.approve in the app). */
  admin: boolean;
  /** Proposes configuration (config.propose). */
  canPropose: boolean;
  /** The suite's assistant can answer and AI is on for the workspace (the layout's own test). */
  assistant: boolean;
  templates: FirstRunTemplate[];
  templateCount?: number;
  /** What the person has on today in the other apps. */
  day?: ReactNode;
}) {
  const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
  return (
    <div className="wl-page sx-fr">
      <header className="sx-fr-hero">
        <h1 className="fx-sr-only">Getting started</h1>
        <ServerForm action={dismissWelcomeAction} className="sx-fr-skip"><PendingButton className="fx-btn fx-btn-ghost fx-btn-sm">Skip the guide</PendingButton></ServerForm>
        <EmptyState bare moment="welcome" title={`Welcome, ${firstName}`}
          hint={admin ? `Let's set up ${workspace.replace(/\.$/, "")}. Start a project, use a template or build a board from scratch.`
            : `${workspace} hasn't shared a board with you yet. Boards you're added to${guest ? "" : ", or that are open to everyone,"} show up here.`} />
      </header>

      {day}

      {admin && templates.length > 0 && (
        <section className="sx-fr-section" aria-labelledby="fr-templates">
          <div className="sx-fr-section-head">
            <h2 id="fr-templates" className="sx-fr-h">Start from a template</h2>
            <Link className="sx-fr-more" href="/templates">{templateCount ? `All ${templateCount} templates` : "The template gallery"}<ArrowRight {...ICON_SM} aria-hidden /></Link>
          </div>
          <ul className="sx-fr-templates">
            {templates.map((t) => {
              const look = t.colour && t.icon ? { colour: t.colour, icon: t.icon, art: t.art?.length ? t.art : OTHER.art } : TEMPLATE_LOOK[t.key] ?? OTHER;
              return (
                <li key={t.key}>
                  <Link className="sx-fr-template" href={`/templates?t=${t.key}`} data-template={t.key} data-colour={look.colour}>
                    <span className="sx-bcard-art sx-fr-template-art" aria-hidden="true">
                      {look.art.map((c, i) => <span key={i} className="sx-bcard-line"><i /><b data-colour={c} /></span>)}
                    </span>
                    <TemplateTile colour={look.colour} icon={look.icon} size="md" />
                    <span className="sx-fr-template-name">{t.name}</span>
                    <span className="sx-fr-template-text" title={t.description}>{t.description}</span>
                    <span className="sx-fr-template-meta">{plural(t.boards, "board")} · {plural(t.automations, "automation")}{t.roles.length ? ` · roles: ${t.roles.join(", ")}` : ""}</span>
                    <span className="sx-fr-template-go">Use this template<ArrowRight {...ICON_SM} aria-hidden /></span>
                  </Link>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      <div className="sx-fr-grid">
        {canPropose && (
          <Card icon={<ChartGantt {...ICON_SM} />} title="Start a project" id="fr-project"
            text="A title and its tasks, with who does each and by when. Paste a list to add many at once.">
            <Link className="fx-btn fx-btn-primary fx-btn-sm" href="/projects/new">New project</Link>
          </Card>
        )}
        {canPropose && (
          <Card icon={<LayoutGrid {...ICON_SM} />} title={admin ? "Start from scratch" : "Propose a board"} id="fr-scratch"
            text={admin ? "A board with a Status column. Add the rest from its Columns panel, right on the board."
              : "Say what the board is for; a manager creates it once they approve it."}>
            <Link className="fx-btn fx-btn-sm" href="/boards/new">{admin ? "Create a board" : "Propose a board"}</Link>
          </Card>
        )}
        {assistant && <AskAssistant canPropose={canPropose} />}
      </div>
    </div>
  );
}

function Card({ icon, title, id, text, children }: { icon: ReactNode; title: string; id: string; text: string; children: ReactNode }) {
  return (
    <section className="sx-fr-card" aria-labelledby={id}>
      <header className="sx-fr-card-head">
        <span className="sx-fr-card-icon" aria-hidden="true">{icon}</span>
        <h2 id={id} className="sx-fr-card-title">{title}</h2>
      </header>
      <p className="sx-fr-card-text">{text}</p>
      <div className="sx-fr-card-foot">{children}</div>
    </section>
  );
}
