import Link from "next/link";
import { ArrowRight, Bell, CalendarClock, CircleCheck, CirclePlus, Hourglass, ListChecks, MoveRight, Timer, UserPlus, type LucideIcon } from "lucide-react";
import { RECIPES, recipeText, type ActionIcon, type TriggerIcon } from "./recipes";

const TRIGGER_ICON: Record<TriggerIcon, LucideIcon> = { created: CirclePlus, stage: MoveRight, idle: Hourglass, date: CalendarClock, approval: CircleCheck, sla: Timer };
const ACTION_ICON: Record<ActionIcon, LucideIcon> = { notify: Bell, stage: MoveRight, checklist: ListChecks, assign: UserPlus };

export function RecipeGallery({ limit }: { limit?: number }) {
  return (
    <section className="sx-recipes" aria-labelledby="auto-recipes">
      <header className="sx-recipes-head">
        <h2 id="auto-recipes" className="sx-recipes-title">Start from a recipe</h2>
        <p className="sx-recipes-sub">Pick one and fill in the blanks.</p>
      </header>
      <ul className="sx-recipe-cards">
        {RECIPES.slice(0, limit).map((r) => {
          const When = TRIGGER_ICON[r.icons[0]];
          const Then = ACTION_ICON[r.icons[1]];
          return (
            <li key={r.id}>
              <Link href={`/automations/new?recipe=${r.id}`} className="sx-recipe-card" aria-label={`Use the recipe: ${recipeText(r)}`}>
                <span className="sx-recipe-icons" aria-hidden>
                  <span className="sx-recipe-icon" data-clause="when"><When size={16} /></span>
                  <ArrowRight size={14} className="sx-recipe-arrow" />
                  <span className="sx-recipe-icon" data-clause="then"><Then size={16} /></span>
                </span>
                <span className="sx-recipe-words">
                  {r.words.map((w, i) => (typeof w === "string" ? <span key={i}>{w}</span>
                    : "when" in w ? <b key={i} data-clause="when">{w.when}</b> : <b key={i} data-clause="then">{w.then}</b>))}
                </span>
                <span className="sx-recipe-use" aria-hidden>Use recipe <ArrowRight size={14} /></span>
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
