import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  evaluate,
  validateAnswers,
  validateDefinition,
  type Answers,
  type FormDefinition,
} from "@codefoxai/pampas-core";
import { listTemplates, loadTemplate, type TemplateBadge } from "./registry";


function featureMap(definition: FormDefinition): Record<TemplateBadge, boolean> {
  return {
    logic: definition.logic.length > 0,
    piping: JSON.stringify(definition).includes("@{"),
    "hidden-fields": definition.hiddenFields.length > 0,
    uploads: definition.fields.some((field) => field.type === "file_upload"),
    addressed: definition.fields.some((field) => field.prefillable),
  };
}

describe("template registry", () => {

  it("quality-gates every shipped manifest definition and its samples", async () => {
    const templates = await listTemplates();

    for (const meta of templates) {
      const fileExists = existsSync(resolve(process.cwd(), "templates", meta.file));
      expect(fileExists, `${meta.id}: definition file`).toBe(true);

      const loaded = await loadTemplate(meta.id);
      const validated = validateDefinition(loaded.definition);
      expect(validated.ok, `${meta.id}: definition validates`).toBe(true);
      if (!validated.ok) continue;
      expect(validated.stripped, `${meta.id}: definition strips nothing`).toEqual([]);

      const features = featureMap(validated.definition);
      for (const [badge, present] of Object.entries(features)) {
        expect(meta.badges.includes(badge as keyof typeof features), `${meta.id}: ${badge} badge`).toBe(present);
      }

      if (meta.id === "contact") {
        expect(loaded.samples).toBeNull();
        continue;
      }

      expect(loaded.samples?.length, `${meta.id}: sample count`).toBeGreaterThanOrEqual(30);
      const ages = new Set<number>();
      for (const [index, sample] of (loaded.samples ?? []).entries()) {
        expect(sample.answers, `${meta.id} sample ${index}: answers`).toBeTypeOf("object");
        if (sample.submittedAgoDays !== undefined) {
          expect(Number.isInteger(sample.submittedAgoDays), `${meta.id} sample ${index}: submittedAgoDays`).toBe(true);
          expect(sample.submittedAgoDays, `${meta.id} sample ${index}: submittedAgoDays`).toBeGreaterThanOrEqual(0);
          ages.add(sample.submittedAgoDays);
        }
        const evaluated = evaluate(validated.definition, sample.answers as Answers, {
          now: "2026-08-24",
          currentPageId: validated.definition.pages.at(-1)!.id,
          hidden: {},
        });
        expect(
          validateAnswers(validated.definition, sample.answers as Answers, evaluated),
          `${meta.id} sample ${index}: visible/required engine validation`,
        ).toEqual([]);

        for (const answer of Object.values(sample.answers)) {
          if (typeof answer === "string" && answer.includes("@")) {
            expect(answer, `${meta.id} sample ${index}: synthetic email`).toMatch(/^[a-z]+\.[a-z]+@example\.com$/);
          }
        }
      }
      expect(Math.max(...ages), `${meta.id}: samples span four weeks`).toBeGreaterThanOrEqual(28);
    }
  });
});
