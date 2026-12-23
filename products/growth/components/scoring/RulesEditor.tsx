"use client";

import { useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { answerOf } from "@/components/shell/answers";
import { Alert } from "@/packages/brand/react/Notice";
import { SuiteHead } from "@/packages/brand/react/SuiteHead";
import "@/components/audience/audience.css";
import { Button, Chip, Select } from "@/packages/brand/react/controls";
import { Switch } from "@/packages/brand/react/Choice";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle, useConfirm } from "@/packages/brand/react/Dialog";
import { Segmented } from "@/packages/brand/react/Filter";
import { Field } from "@/packages/brand/react/Form";
import { SectionHead } from "@/packages/brand/react/Frame";
import { Icon } from "@/packages/brand/react/icons";
import { DateInput } from "@/packages/brand/react/DateField";
import { Input, NumberInput } from "@/packages/brand/react/inputs";
import { RowActions } from "@/packages/brand/react/RowActions";
import { Table, TableEmpty, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";
import { toast, toastError } from "@/packages/brand/react/Toaster";
import { PageBody, PageHead } from "@/components/shell/PageHead";
import { StateMark } from "@/components/moments/StateMark";
import { matchWords, readActivityMatch, type ActivityMatch, type MatchNames } from "@/lib/scoring/activity/match";
import { MODEL_LIMITS, type PointRule, type Repeat, type ScoreModel, type Threshold } from "@/lib/scoring/model";
import type { Problems } from "@/lib/scoring/rules";
import { ceilingWords, EDITOR_COPY, fadeExample, fadeWords, REPEAT_CHOICES, repeatWords, SCORES_COPY, signed } from "@/lib/scoring/words";
import { discardScoreDraftAction, previewScoreRulesAction, publishScoreRulesAction, updateScoreRulesAction } from "@/app/(app)/scores/actions";
import { Progress } from "@/packages/brand/react/Notice";
import { waitingWords } from "@/lib/outward/words";
import { ActivityBuilder, freshMatch, type ActivityLists } from "./ActivityBuilder";
import { TurnScoringOff } from "./ScoresControls";

/** Every change saves the whole draft, bound to the revision it was read at. */

export interface EditorProps {
  model: ScoreModel;
  /** What discarding the draft goes back to. */
  liveModel: ScoreModel | null;
  version: number;
  revision: number | null;
  live: number | null;
  hasDraft: boolean;
  waiting: boolean;
  problems: Problems;
  names: MatchNames;
  lists: ActivityLists;
  manage: boolean;
  fennecLinked: boolean;
  firstRescore: number;
  counts: Readonly<Record<string, number>>;
  /**
   * How many scores turning scoring off deletes, or null where it cannot be turned off (off already, or
   * not theirs to).
   */
  turnOff: number | null;
  children?: ReactNode;
}

const RESCORES = [0, 7, 30, 90, 180, 365] as const;
const ALPHANUMERIC = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
/** In the rules' own shape, so a rule can name a group made in the same edit. */
const partId = (prefix: "spr" | "sgp" | "sth") => `${prefix}_${Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => ALPHANUMERIC[b % 62]).join("")}`;

export function RulesEditor(props: EditorProps) {
  const router = useRouter();
  const confirm = useConfirm();
  const [model, setModel] = useState<ScoreModel>(props.model);
  const [revision, setRevision] = useState<number | null>(props.revision);
  const [problems, setProblems] = useState<Problems>(props.problems);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState<"save" | "publish" | "discard" | null>(null);
  const [editing, setEditing] = useState<PointRule | null>(null);
  const [publishing, setPublishing] = useState(false);
  const [rescore, setRescore] = useState(String(props.firstRescore));
  const [preview, setPreview] = useState<string[] | null>(null);
  const readOnly = !props.manage;

  const change = (next: ScoreModel) => {
    setModel(next);
    setDirty(true);
  };

  async function save(next: ScoreModel = model): Promise<boolean> {
    setBusy("save");
    const done = await answerOf(updateScoreRulesAction({ model: next, revision: revision ?? undefined }));
    setBusy(null);
    if (done.error) {
      toastError("Not saved", done.error);
      return false;
    }
    setRevision(done.revision ?? null);
    setProblems(done.problems ?? { fix: [], advice: [] });
    if (done.model) setModel(done.model);
    setDirty(false);
    router.refresh();
    return true;
  }

  async function saveAndSay(next?: ScoreModel) {
    if (await save(next)) toast("Draft saved. Scores change when you publish it.", { tone: "success" });
  }

  async function publish() {
    if (dirty && !(await save())) return;
    setBusy("publish");
    const done = await answerOf(publishScoreRulesAction({ revision: revision ?? 0, rescore_days: Number(rescore) }));
    setBusy(null);
    if (done.error) return toastError("Not published", done.error);
    setPublishing(false);
    toast(done.notice ?? "Published.", { tone: "success" });
    router.refresh();
  }

  /** For the saved draft (saved first when it is not). */
  async function loadPreview(days: string) {
    setRescore(days);
    setPreview(null);
    if (dirty && !(await save())) return setPublishing(false);
    const done = await answerOf(previewScoreRulesAction(Number(days)));
    if (done.error) {
      toastError("Not worked out", done.error);
      return setPreview([]);
    }
    setPreview(done.lines ?? []);
  }

  async function openPublish() {
    setPublishing(true);
    await loadPreview(rescore);
  }

  async function discard() {
    if (!(await confirm({ title: "Discard the draft?", message: "Its changes are lost. The live rules stay as they are.", confirmLabel: "Discard", tone: "danger" }))) return;
    setBusy("discard");
    const done = await answerOf(discardScoreDraftAction(revision ?? 0));
    setBusy(null);
    if (done.error) return toastError("Not discarded", done.error);
    if (props.liveModel) setModel(props.liveModel);
    setRevision(null);
    setProblems({ fix: [], advice: [] });
    setDirty(false);
    toast("Draft discarded. The live rules stay as they are.", { tone: "success" });
    router.refresh();
  }

  const ruleSaved = (rule: PointRule) => {
    const rules = model.rules.some((r) => r.id === rule.id) ? model.rules.map((r) => (r.id === rule.id ? rule : r)) : [...model.rules, rule];
    const next = { ...model, rules };
    setModel(next);
    setEditing(null);
    void saveAndSay(next);
  };
  const removeRule = (id: string) => {
    const next = { ...model, rules: model.rules.filter((r) => r.id !== id) };
    setModel(next);
    void saveAndSay(next);
  };

  const state = props.hasDraft || dirty ? (props.waiting ? <StateMark state="waiting" label={waitingWords(props.manage)} /> : <StateMark state="draft" label="Draft" />) : props.live ? <StateMark state="published" label="Live" /> : <StateMark state="draft" />;
  const groupName = (id: string | null) => (id ? (model.groups.find((g) => g.id === id)?.name ?? null) : null);
  const blocked = problems.fix.length > 0;

  return (
    <>
      <PageHead
        counts={props.counts}
        title={SCORES_COPY.title}
        state={state}
        description={SCORES_COPY.line}
        actions={
          readOnly ? undefined : (
            <>
              {props.turnOff !== null ? <TurnScoringOff scores={props.turnOff} /> : null}
              {props.hasDraft ? (
                <Button onClick={discard} loading={busy === "discard"}>
                  {EDITOR_COPY.discard}
                </Button>
              ) : null}
              {dirty ? (
                <Button onClick={() => void saveAndSay()} loading={busy === "save"}>
                  Save draft
                </Button>
              ) : null}
              {props.hasDraft || dirty ? (
                <Button variant="primary" onClick={() => void openPublish()} disabled={blocked} leading={<Icon name="upload" />}>
                  {EDITOR_COPY.publish}
                </Button>
              ) : null}
            </>
          )
        }
      />
      <PageBody>
        <div className="growth-stack growth-rules-page">
          {props.children}
          {props.live && props.hasDraft ? <Alert tone="info">{SCORES_COPY.draftOf(props.live)}</Alert> : !props.live ? <Alert tone="info">{SCORES_COPY.notYet}</Alert> : null}
          {/* Drawn only when there is something to say. */}
          {problems.fix.map((f) => (
            <Alert key={f} tone="danger" title="Put this right first">
              {f}
            </Alert>
          ))}
          {problems.advice.map((a) => (
            <Alert key={a} tone="info">
              {a}
            </Alert>
          ))}
          <section className="growth-stack" aria-labelledby="score-rules">
            <SectionHead
              title={<span id="score-rules">{EDITOR_COPY.rules}</span>}
              actions={
                readOnly ? undefined : (
                  <Button
                    leading={<Icon name="plus" />}
                    onClick={() => setEditing({ id: partId("spr"), name: "", match: freshMatch("page_view"), points: 10, group_id: null, repeat: { every: "day" }, from: null, until: null })}
                    disabled={model.rules.length >= MODEL_LIMITS.rules}
                  >
                    {EDITOR_COPY.addRule}
                  </Button>
                )
              }
            />
            <Table caption="Point rules" stack="line" layout="fixed" embedded className="growth-flush-table">
              <THead>
                <Tr>
                  <Th>Rule</Th>
                  <Th width={80} numeric>
                    Points
                  </Th>
                  <Th width={200}>How often</Th>
                  <Th width={150}>Also counts towards</Th>
                  {readOnly ? null : (
                    <Th width={56}>
                      <span className="fx-sr-only">Actions</span>
                    </Th>
                  )}
                </Tr>
              </THead>
              <TBody>
                {model.rules.length === 0 ? (
                  <TableEmpty columns={readOnly ? 4 : 5} title="No rules yet" hint="A rule gives points for something people do: a page they view, a guide they download." />
                ) : (
                  model.rules.map((r) => (
                    <Tr key={r.id}>
                      <Td>
                        <span className="growth-stack-tight">
                          <b>{r.name}</b>
                          <span className="growth-muted">{matchWords(r.match, props.names)}</span>
                        </span>
                      </Td>
                      <Td label="Points" numeric>
                        <Chip className="growth-points-chip" size="sm" tone={r.points > 0 ? "success" : "danger"}>
                          {signed(r.points)}
                        </Chip>
                      </Td>
                      <Td label="How often">{repeatWords(r.repeat, r.match.kind)}</Td>
                      <Td label="Also counts towards">{/* Blank where a rule counts towards nothing more: words on most rows hide the ones that do. */}{groupName(r.group_id) ?? null}</Td>
                      {readOnly ? null : (
                        <Td end>
                          <RowActions
                            label={`Actions for ${r.name}`}
                            actions={[
                              { label: "Edit", icon: <Icon name="pencil" />, run: () => setEditing(r) },
                              { label: "Duplicate", icon: <Icon name="copy" />, run: () => setEditing({ ...r, id: partId("spr"), name: `${r.name} (copy)`.slice(0, MODEL_LIMITS.ruleName) }) },
                              { label: "Remove", icon: <Icon name="trash-2" />, tone: "danger", run: () => removeRule(r.id) },
                            ]}
                          />
                        </Td>
                      )}
                    </Tr>
                  ))
                )}
              </TBody>
            </Table>
          </section>

          <section className="growth-stack">
            <SectionHead title={EDITOR_COPY.thresholds} aside={EDITOR_COPY.thresholdsLine} />
            <ThresholdRows thresholds={model.thresholds} readOnly={readOnly} onChange={(thresholds) => change({ ...model, thresholds })} />
          </section>

          <section className="growth-stack">
            <SectionHead title={EDITOR_COPY.groups} aside={EDITOR_COPY.groupsLine} />
            {model.groups.length ? (
              <Table caption="Interest groups" stack layout="fixed" embedded className="growth-flush-table">
                <THead>
                  <Tr>
                    <Th>Name</Th>
                    <Th width={120} numeric>
                      Rules
                    </Th>
                    {readOnly ? null : (
                      <Th width={56}>
                        <span className="fx-sr-only">Actions</span>
                      </Th>
                    )}
                  </Tr>
                </THead>
                <TBody>
                  {model.groups.map((g, i) => (
                    <Tr key={g.id}>
                      <Td>
                        <Input aria-label={`Group ${i + 1}: its name`} value={g.name} maxLength={MODEL_LIMITS.name} disabled={readOnly} onValueChange={(name) => change({ ...model, groups: model.groups.map((x) => (x.id === g.id ? { ...x, name } : x)) })} />
                      </Td>
                      <Td label="Rules" numeric>
                        {model.rules.filter((r) => r.group_id === g.id).length}
                      </Td>
                      {readOnly ? null : (
                        <Td end>
                          <RowActions
                            label={`Actions for ${g.name || "this group"}`}
                            actions={[
                              {
                                label: "Remove",
                                icon: <Icon name="x" />,
                                tone: "danger",
                                run: () => change({ ...model, groups: model.groups.filter((x) => x.id !== g.id), rules: model.rules.map((r) => (r.group_id === g.id ? { ...r, group_id: null } : r)) }),
                              },
                            ]}
                          />
                        </Td>
                      )}
                    </Tr>
                  ))}
                </TBody>
              </Table>
            ) : (
              <p className="growth-muted">No interest group yet.</p>
            )}
            {readOnly ? null : (
              <span>
                <Button leading={<Icon name="plus" />} disabled={model.groups.length >= MODEL_LIMITS.groups} onClick={() => change({ ...model, groups: [...model.groups, { id: partId("sgp"), name: "" }] })}>
                  Add a group
                </Button>
              </span>
            )}
          </section>

          <section className="growth-stack">
            <SectionHead title="Settings" />
            <div className="growth-setting-rows">
              <div className="growth-setting-row">
                <Switch label={EDITOR_COPY.fadeSwitch} description={fadeWords(model.half_life_days)} checked={model.half_life_days !== null} disabled={readOnly} onCheckedChange={(on) => change({ ...model, half_life_days: on ? 45 : null })} />
                {model.half_life_days !== null ? (
                  <Field label="Lose half their value every" hint={fadeExample(model.half_life_days)}>
                    <NumberInput
                      value={String(model.half_life_days)}
                      min={MODEL_LIMITS.halfLife.min}
                      max={MODEL_LIMITS.halfLife.max}
                      disabled={readOnly}
                      onValueChange={(v) => change({ ...model, half_life_days: Math.min(MODEL_LIMITS.halfLife.max, Math.max(MODEL_LIMITS.halfLife.min, Math.round(Number(v)) || 45)) })}
                    />
                  </Field>
                ) : null}
              </div>
              <div className="growth-setting-row">
                <Switch label={EDITOR_COPY.ceilingSwitch} description={ceilingWords(model.ceiling)} checked={model.ceiling !== null} disabled={readOnly} onCheckedChange={(on) => change({ ...model, ceiling: on ? 150 : null })} />
                {model.ceiling !== null ? (
                  <Field label="No score goes above">
                    <NumberInput value={String(model.ceiling)} min={MODEL_LIMITS.ceiling.min} max={MODEL_LIMITS.ceiling.max} disabled={readOnly} onValueChange={(v) => change({ ...model, ceiling: Math.max(MODEL_LIMITS.ceiling.min, Math.round(Number(v)) || 150) })} />
                  </Field>
                ) : null}
              </div>
              {props.fennecLinked ? (
                <div className="growth-setting-row">
                  <Switch
                    label={
                      <span className="growth-provider-note">
                        <SuiteHead app="fennec" size={16} /> {EDITOR_COPY.fennecSwitch}
                      </span>
                    }
                    description={EDITOR_COPY.fennecLine}
                    checked={model.to_fennec}
                    disabled={readOnly}
                    onCheckedChange={(on) => change({ ...model, to_fennec: on })}
                  />
                </div>
              ) : null}
            </div>
          </section>
        </div>
      </PageBody>

      {editing ? <RuleDialog rule={editing} groups={model.groups} lists={props.lists} onSave={ruleSaved} onClose={() => setEditing(null)} /> : null}

      <Dialog open={publishing} onOpenChange={setPublishing}>
        <DialogContent size="md" closeLabel="Close">
          <DialogTitle>{EDITOR_COPY.publishTitle}</DialogTitle>
          <DialogDescription>
            Version {props.version} goes live: {model.rules.length} {model.rules.length === 1 ? "rule" : "rules"}, {model.thresholds.length} {model.thresholds.length === 1 ? "threshold" : "thresholds"}. It changes who reaches each threshold, and so who a journey on the score starts for.
          </DialogDescription>
          <Field label={EDITOR_COPY.rescoreLabel} hint="Scoring the past gives points for what people already did; crossings it makes start no journey.">
            <Segmented label={EDITOR_COPY.rescoreLabel} value={rescore} onValueChange={(v) => void loadPreview(v)} options={RESCORES.map((d) => ({ value: String(d), label: d === 0 ? EDITOR_COPY.fromNow : `${d} days` }))} />
          </Field>
          {preview === null ? (
            <Progress indeterminate label={EDITOR_COPY.working} />
          ) : (
            <ul className="growth-stack-tight" aria-label="What publishing does">
              {preview.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          )}
          <DialogFooter>
            <Button onClick={() => setPublishing(false)}>Cancel</Button>
            <Button variant="primary" onClick={publish} disabled={preview === null} loading={busy === "publish" || busy === "save"}>
              {EDITOR_COPY.publish}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

function ThresholdRows({ thresholds, readOnly, onChange }: { thresholds: Threshold[]; readOnly: boolean; onChange: (t: Threshold[]) => void }) {
  const set = (id: string, patch: Partial<Threshold>) => onChange(thresholds.map((t) => (t.id === id ? { ...t, ...patch } : t)));
  return (
    <div className="growth-stack">
      {thresholds.length ? (
        <Table caption="Thresholds" stack layout="fixed" embedded className="growth-flush-table">
          <THead>
            <Tr>
              <Th>Name</Th>
              <Th width={150}>At, in points</Th>
              <Th width={170}>Its chip on a contact</Th>
              {readOnly ? null : (
                    <Th width={56}>
                      <span className="fx-sr-only">Actions</span>
                    </Th>
                  )}
            </Tr>
          </THead>
          <TBody>
            {thresholds.map((t, i) => (
              <Tr key={t.id}>
                <Td>
                  <Input aria-label={`Threshold ${i + 1}: its name`} value={t.name} maxLength={MODEL_LIMITS.name} disabled={readOnly} onValueChange={(name) => set(t.id, { name })} />
                </Td>
                <Td label="At, in points">
                  <NumberInput aria-label={`${t.name || "Threshold"}: at how many points`} value={String(t.points)} min={1} max={MODEL_LIMITS.thresholdPoints.max} disabled={readOnly} onValueChange={(v) => set(t.id, { points: Math.max(1, Math.round(Number(v)) || 1) })} />
                </Td>
                <Td label="Its chip on a contact">
                  <Segmented
                    label={`${t.name || "Threshold"}: its chip`}
                    value={t.tone}
                    onValueChange={(tone) => set(t.id, { tone: tone as Threshold["tone"] })}
                    options={[
                      { value: "warm", label: "Amber" },
                      { value: "hot", label: "Green" },
                    ]}
                  />
                </Td>
                {readOnly ? null : (
                  <Td end>
                    <RowActions label={`Actions for ${t.name || "this threshold"}`} actions={[{ label: "Remove", icon: <Icon name="x" />, tone: "danger", run: () => onChange(thresholds.filter((x) => x.id !== t.id)) }]} />
                  </Td>
                )}
              </Tr>
            ))}
          </TBody>
        </Table>
      ) : (
        <p className="growth-muted">No threshold yet. Add one: Sales-ready at 60, say.</p>
      )}
      {readOnly ? null : (
        <span>
          <Button
            leading={<Icon name="plus" />}
            disabled={thresholds.length >= MODEL_LIMITS.thresholds}
            onClick={() => onChange([...thresholds, { id: partId("sth"), name: "", points: (thresholds.at(-1)?.points ?? 0) + 30, tone: thresholds.length ? "hot" : "warm" }])}
          >
            Add a threshold
          </Button>
        </span>
      )}
    </div>
  );
}

function repeatOf(every: string, perDay: number): Repeat {
  return every === "time" ? { every: "time", per_day: perDay } : ({ every } as Repeat);
}

function RuleDialog({ rule, groups, lists, onSave, onClose }: { rule: PointRule; groups: ScoreModel["groups"]; lists: ActivityLists; onSave: (r: PointRule) => void; onClose: () => void }) {
  const [r, setR] = useState<PointRule>(rule);
  const [error, setError] = useState<string | null>(null);
  const perDay = r.repeat.every === "time" ? r.repeat.per_day : 1;
  const submit = () => {
    const match = readActivityMatch(r.match as ActivityMatch);
    if ("error" in match) return setError(match.error);
    if (!r.name.trim()) return setError("Give the rule a name: it is how a person's page names the points.");
    if (!r.points || Math.abs(r.points) > MODEL_LIMITS.points) return setError("A rule gives points: give it a number from -100 to 100, not 0.");
    onSave({ ...r, name: r.name.trim(), match });
  };
  return (
    <Dialog open onOpenChange={(open) => (open ? null : onClose())}>
      <DialogContent size="md" closeLabel="Close">
        <DialogTitle>{rule.name ? `Edit ${rule.name}` : "Add a rule"}</DialogTitle>
        <div className="growth-stack">
          <Field label="Name" hint="How a person's page names the points: Viewed a pricing page.">
            <Input value={r.name} maxLength={MODEL_LIMITS.ruleName} onValueChange={(name) => setR({ ...r, name })} data-autofocus="" />
          </Field>
          <ActivityBuilder value={r.match} lists={lists} onChange={(match) => setR({ ...r, match })} />
          <Field label="Points" hint="From -100 to 100. Take points away for what cools someone: a careers page, an unsubscribe.">
            <NumberInput value={String(r.points)} min={-MODEL_LIMITS.points} max={MODEL_LIMITS.points} onValueChange={(v) => setR({ ...r, points: Math.round(Number(v)) || 0 })} />
          </Field>
          <Field label="How often">
            <div className="growth-stack-tight">
              <Segmented label="How often" value={r.repeat.every} options={[...REPEAT_CHOICES]} onValueChange={(every) => setR({ ...r, repeat: repeatOf(every, perDay) })} />
              {r.repeat.every === "time" ? (
                <Field label="At most a day">
                  <NumberInput value={String(perDay)} min={1} max={MODEL_LIMITS.perDay} onValueChange={(v) => setR({ ...r, repeat: { every: "time", per_day: Math.min(MODEL_LIMITS.perDay, Math.max(1, Math.round(Number(v)) || 1)) } })} />
                </Field>
              ) : null}
            </div>
          </Field>
          {groups.length ? (
            <Field label="Also counts towards">
              <Select value={r.group_id ?? ""} onChange={(e) => setR({ ...r, group_id: e.currentTarget.value || null })} search={false}>
                <option value="">Nothing else</option>
                {groups.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name || "A group with no name yet"}
                  </option>
                ))}
              </Select>
            </Field>
          ) : null}
          <div className="growth-inline">
            <Field label="Only from" optional>
              <DateInput value={r.from ?? ""} onValueChange={(from) => setR({ ...r, from: from || null })} />
            </Field>
            <Field label="Until" optional>
              <DateInput value={r.until ?? ""} onValueChange={(until) => setR({ ...r, until: until || null })} />
            </Field>
          </div>
          {error ? <Alert tone="danger">{error}</Alert> : null}
        </div>
        <DialogFooter>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" onClick={submit}>
            Save rule
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
