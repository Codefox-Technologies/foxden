"use client";

import Link from "next/link";
import { ArrowRight, Bell, CalendarClock, CircleCheck, CirclePlus, Hourglass, ListChecks, MoveRight, Timer, UserPlus, type LucideIcon } from "lucide-react";
import { RECIPES, recipeText, type ActionIcon, type TriggerIcon } from "@/components/automations/recipes";

const TRIGGER_ICON: Record<TriggerIcon, LucideIcon> = { created: CirclePlus, stage: MoveRight, idle: Hourglass, date: CalendarClock, approval: CircleCheck, sla: Timer };
const ACTION_ICON: Record<ActionIcon, LucideIcon> = { notify: Bell, stage: MoveRight, checklist: ListChecks, assign: UserPlus };
const FIRST = ["stage-notify", "created-assign", "date-stage", "idle-notify"];

/** Loaded when the popover opens, never with the board. Nothing is created until it is reviewed. */
export function AutomateRecipes({ typeKey }: { typeKey: string }) {
  const recipes = FIRST.map((id) => RECIPES.find((r) => r.id === id)!).filter(Boolean);
  return (
    <>
      <p className="sx-panel-title sx-bauto-recipes-title">Start from a recipe</p>
      <ul className="sx-bauto-recipes">
        {recipes.map((r) => {
          const When = TRIGGER_ICON[r.icons[0]];
          const Then = ACTION_ICON[r.icons[1]];
          return (
            <li key={r.id}>
              <Link href={`/automations/new?recipe=${r.id}${typeKey ? `&type=${encodeURIComponent(typeKey)}` : ""}`} className="sx-bauto-recipe" aria-label={`Use the recipe: ${recipeText(r)}`}>
                <span className="sx-bauto-recipe-icons" aria-hidden>
                  <span className="sx-recipe-icon" data-clause="when"><When size={14} /></span>
                  <ArrowRight size={12} className="sx-recipe-arrow" />
                  <span className="sx-recipe-icon" data-clause="then"><Then size={14} /></span>
                </span>
                <span className="sx-bauto-recipe-words">
                  {r.words.map((w, i) => (typeof w === "string" ? <span key={i}>{w}</span>
                    : "when" in w ? <b key={i} data-clause="when">{w.when}</b> : <b key={i} data-clause="then">{w.then}</b>))}
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </>
  );
}
