"use client";

import { useState } from "react";
import { GitBranch } from "lucide-react";
import type { FormDefinition, Issue, Rule } from "@codefoxai/pampas-core";
import { Button } from "@/packages/brand/react/controls";
import { EmptyState } from "@/packages/brand/react/feedback";
import { SectionHead } from "@/packages/brand/react/Frame";
import { Icon } from "@/packages/brand/react/icons";
import { Alert, Banner } from "@/packages/brand/react/Notice";
import { Tooltip } from "@/packages/brand/react/Popover";
import { Chip } from "@/packages/brand/react/controls";
import { toast } from "@/packages/brand/react/Toaster";
import { useCurrentForm } from "@/components/shell/current-form";
import type { Command } from "@/lib/builder/types";
import { useDefinitionEditor } from "@/lib/builder/use-definition-editor";
import type { BuilderInitial } from "../build/Builder";
import { RuleCard } from "./RuleCard";
import { newId } from "../build/Palette";
import { EditorToolbar } from "../editor-header";
import { TestLogicDrawer } from "./TestLogicDrawer";
import { Glance, GlanceList, GlanceRow, PAGE_WIDTH, PageBody } from "../page-frame";
import { logicGlance, type ActionKind } from "./logic-glance";

/** §7/§14 mandatory visibility notice, in plain words. */
const VISIBILITY_COPY =
  "Anyone who can open this form can see its rules, variables and hidden field names. " +
  "Rules change what people see as they answer. They do not keep anything private, " +
  "so do not use them to protect confidential information.";

/**
 * A new rule reads the first question and shows a different field (one hidden
 * by default if there is one, else the next one), so it never starts as
 * "When X is answered then show X".
 */
function addStarterRule(id: string): Command {
  return {
    label: "Add rule",
    apply: (def) => {
      const source = def.fields.find((field) => field.type !== "statement" && field.type !== "section")
        ?? def.fields[0];
      if (!source) return def;
      const others = def.fields.filter((field) => field.id !== source.id);
      const target = others.find((field) => "hiddenByDefault" in field && field.hiddenByDefault)
        ?? def.fields[def.fields.indexOf(source) + 1]
        ?? others[0]
        ?? source;
      const rule: Rule = {
        id,
        when: { all: [{ source: `field:${source.id}`, operator: "is_not_empty" }] },
        then: [{ action: "show", fieldId: target.id }],
      };
      return { ...def, logic: [...def.logic, rule] };
    },
  };
}

const EVALUATION_ORDER_COPY =
  "Rules run top to bottom; later rules win for show/hide/require, first match wins for jumps";

export function LogicEditor({
  formId,
  formName,
  initial,
}: {
  formId: string;
  formName: string;
  initial: BuilderInitial;
}) {
  const store = useDefinitionEditor(formId, initial);
  const [testOpen, setTestOpen] = useState(false);
  const [newRuleId, setNewRuleId] = useState<string | null>(null);
  const { dispatch } = store;
  const hasConflict = store.conflictRevision !== null;
  const noFields = store.def.fields.length === 0;
  const rules = store.def.logic;

  function issuesFor(index: number): Issue[] {
    const exact = `logic.${index}`;
    const prefix = `logic.${index}.`;
    return Object.entries(store.issuesByPath)
      .filter(([path]) => path === exact || path.startsWith(prefix))
      .flatMap(([, list]) => list);
  }

  const addRuleButton = noFields ? (
    <Tooltip content="Add a field first">
      <span tabIndex={0} className="inline-flex rounded-md fx-focusable">
        <Button type="button" variant="primary" disabled>
          <Icon name="plus" />
          Add rule
        </Button>
      </span>
    </Tooltip>
  ) : (
    <Button
      type="button"
      variant="primary"
      onClick={() => {
        const id = newId();
        dispatch(addStarterRule(id));
        setNewRuleId(id);
        toast("Rule added", { tone: "success" });
      }}
    >
      <Icon name="plus" />
      Add rule
    </Button>
  );

  return (
    <>
      <section className="flex flex-col">
        <EditorToolbar
          title={formName}
          label="Logic"
          // a conflict stops the spinner: the save line says what happened, the banner says what to do
          store={hasConflict ? { ...store, saveText: "Not saved: changed elsewhere" } : store}
          maxWidth={PAGE_WIDTH}
        >
          <Button
            type="button"
            variant="ghost"
            aria-expanded={testOpen}
            onClick={() => setTestOpen((current) => !current)}
          >
            <Icon name="flask-conical" />
            Test logic
          </Button>
        </EditorToolbar>

        {hasConflict ? (
          <Banner
            tone="danger"
            live="assertive"
            title="This form changed elsewhere. Reload to continue."
            action={<Button type="button" variant="danger" size="sm" onClick={store.reload}>Reload</Button>}
          />
        ) : null}

        <PageBody asideTitle="About these rules" aside={<LogicAside def={store.def} />}>
          <div className="flex flex-col gap-4">
            <Alert tone="info" size="sm" role="note" live="off">{VISIBILITY_COPY}</Alert>

            <SectionHead
              title="Rules"
              count={rules.length}
              aside={rules.length > 0 ? EVALUATION_ORDER_COPY : undefined}
              actions={addRuleButton}
            />

            {rules.length === 0 ? (
              <EmptyState fox="tap"
                icon={GitBranch}
                title="No rules yet"
                hint="Rules show, hide, or require fields, jump between pages, and calculate variables."
              />
            ) : (
              <ol aria-label="Rules" className="flex list-none flex-col gap-2">
                {rules.map((rule, index) => (
                  <RuleCard
                    key={rule.id}
                    rule={rule}
                    index={index}
                    count={rules.length}
                    def={store.def}
                    issues={issuesFor(index)}
                    dispatch={dispatch}
                    defaultExpanded={rule.id === newRuleId}
                  />
                ))}
              </ol>
            )}
          </div>
        </PageBody>
      </section>
      {/* Unmounting on close is what resets the scratchpad state. */}
      {testOpen ? (
        <TestLogicDrawer def={store.def} onClose={() => setTestOpen(false)} />
      ) : null}
    </>
  );
}

const ACTION_WORDS: Record<ActionKind, string> = {
  show: "Show a question",
  hide: "Hide a question",
  require: "Make one required",
  jump: "Jump to a page",
  calculate: "Calculate a value",
};

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The side column: what the rules do, which questions they touch, and how they run. Live, off the draft. */
function LogicAside({ def }: { def: FormDefinition }) {
  const form = useCurrentForm();
  const glance = logicGlance(def);
  const rules = def.logic.length;
  const live = form?.status === "published";
  const questions = def.fields.filter((field) => field.type !== "statement" && field.type !== "section").length;
  return (
    <>
      <Glance
        fox
        title="Rules"
        figure={plural(rules, "rule")}
        subtitle={live
          ? `${form?.publishedVersion ? `Version ${form.publishedVersion}` : "The form"} is live. Edits reach respondents when you publish.`
          : "The form is not live yet. Rules run once it is published."}
      >
        {glance.actions.length ? (
          <GlanceList label="What the rules do">
            {glance.actions.map((item) => (
              <GlanceRow key={item.kind} label={ACTION_WORDS[item.kind]}>{item.count}</GlanceRow>
            ))}
          </GlanceList>
        ) : (
          <p className="pmps-glance-note">
            A rule reads an answer and acts on the form: shows or hides a question, makes one required, jumps
            to a page, or keeps a running total.
          </p>
        )}
      </Glance>

      <Glance
        title="Questions in play"
        count={`${glance.questions.length} of ${questions}`}
      >
        {glance.questions.length ? (
          <div className="grid gap-3">
            <QuestionTags label="Changed by a rule" icon="git-branch" tone="accent" items={glance.questions.filter((q) => q.changed)} />
            <QuestionTags label="Read by a rule" icon="eye" tone="quiet" items={glance.questions.filter((q) => q.read && !q.changed)} />
          </div>
        ) : (
          <p className="pmps-glance-note">No question is read or changed by a rule yet.</p>
        )}
      </Glance>

      {glance.variables.length || glance.hidden.length ? (
        <Glance title="Values the rules use">
          <GlanceList>
            {glance.variables.length ? <GlanceRow label="Variables">{glance.variables.join(", ")}</GlanceRow> : null}
            {glance.hidden.length ? <GlanceRow label="Hidden fields">{glance.hidden.join(", ")}</GlanceRow> : null}
          </GlanceList>
        </Glance>
      ) : null}

      <Glance title="How rules run">
        <p className="pmps-glance-note">
          Top to bottom, on every answer. For show, hide and require the last matching rule wins; for jumps the
          first one does. Use Test logic to try answers without saving a response.
        </p>
      </Glance>
    </>
  );
}

function QuestionTags({ label, icon, tone, items }: {
  label: string;
  icon: "git-branch" | "eye";
  tone: "accent" | "quiet";
  items: Array<{ id: string; label: string }>;
}) {
  if (!items.length) return null;
  return (
    <div className="grid gap-1.5">
      <p className="pmps-glance-note">{label}</p>
      <ul className="pmps-glance-tags" aria-label={label}>
        {items.map((item) => (
          <li key={item.id}>
            <Chip size="sm" tone={tone} icon={<Icon name={icon} size={12} />}>{item.label || "Untitled"}</Chip>
          </li>
        ))}
      </ul>
    </div>
  );
}
