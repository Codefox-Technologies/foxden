"use client";

import { useState } from "react";
import NextLink from "next/link";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { SectionHead } from "@/packages/brand/react/Frame";
import { SideSection } from "./SideSection";
import { Sparkline } from "@/packages/brand/react/Charts";
import { Switch } from "@/packages/brand/react/Choice";
import { Button, buttonClass, Chip } from "@/packages/brand/react/controls";
import { Dialog, DialogContent, DialogDescription, DialogTitle, useConfirm } from "@/packages/brand/react/Dialog";
import { Segmented } from "@/packages/brand/react/Filter";
import { FormActions } from "@/packages/brand/react/FormLayout";
import { Icon } from "@/packages/brand/react/icons";
import { Steps } from "@/packages/brand/react/Navigation";
import { Alert, Count, Insight } from "@/packages/brand/react/Notice";
import { PreviewFrame } from "@/packages/brand/react/PreviewFrame";
import { Table, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";
import { StateMark } from "@/components/moments/StateMark";
import { askerOf, ReleaseCard } from "@/components/review/ReleaseCard";
import { PAGE_TEST_WORDS } from "@/lib/pages/words";
import "./pages.css";
import { PressButton } from "@/components/shell/answers";
import { run } from "./run";

type Bare = () => Promise<ActionState>;

export interface TestCardVariant {
  letter: string;
  label: string;
  weight: number;
  views: number;
  signups: number;
  per100: number | null;
  servedShare: number | null;
  spark: number[];
  /**
   * As a visitor would see it (its draft, or its frozen version), for the Start and Make-it-the-page
   * dialogs.
   */
  html: string;
  hasForm: boolean;
}

export interface TestCardView {
  pageId: string;
  pageName: string;
  live: boolean;
  test: {
    id: string;
    state: "draft" | "running" | "ended";
    autoPromote: boolean;
    endedHow: "kept" | "promoted" | "auto" | "published" | null;
    winner: string | null;
    undone: boolean;
    startedAt: string | null;
    endedAt: string | null;
  } | null;
  variants: TestCardVariant[];
  finding: { sentence: string; clear: boolean; leader: string | null } | null;
  startFingerprint: string | null;
  promoteFingerprints: Readonly<Record<string, string>>;
  ask: { action: "start" | "promote"; letter: string | null; askedBy: { name: string; agent: boolean } | null; askedAt: string; note: string | null; fingerprint: string } | null;
  /** Whether this viewer may release a tool's ask (a person, never an agent). */
  decide: boolean;
  editHref: string;
}

export interface TestCardActions {
  create: Bare;
  start: (fingerprint: string) => Promise<ActionState>;
  end: Bare;
  promote: (letter: string, fingerprint: string) => Promise<ActionState>;
  undo: Bare;
  update: (input: { weights?: Record<string, number>; autoPromote?: boolean }) => Promise<ActionState>;
  release: (fingerprint: string) => Promise<ActionState>;
  sendBack: (prev: ActionState, form: FormData) => Promise<ActionState>;
}

/** By how many variants there are. */
const SPLITS: Readonly<Record<number, ReadonlyArray<{ value: string; label: string; weights: number[] }>>> = {
  2: [
    { value: "50-50", label: "50 / 50", weights: [50, 50] },
    { value: "70-30", label: "70 / 30", weights: [70, 30] },
    { value: "80-20", label: "80 / 20", weights: [80, 20] },
    { value: "90-10", label: "90 / 10", weights: [90, 10] },
  ],
  3: [
    { value: "even", label: "Even", weights: [33, 33, 34] },
    { value: "half", label: "50 / 25 / 25", weights: [50, 25, 25] },
  ],
  4: [
    { value: "even", label: "Even", weights: [25, 25, 25, 25] },
    { value: "lead", label: "40 / 20 / 20 / 20", weights: [40, 20, 20, 20] },
  ],
};

function SplitChoice({ variants, update, disabled }: { variants: readonly TestCardVariant[]; update: TestCardActions["update"]; disabled?: boolean }) {
  const choices = SPLITS[variants.length] ?? [];
  const now = variants.map((v) => v.weight).join("/");
  const value = choices.find((c) => c.weights.join("/") === now)?.value ?? "";
  if (!choices.length) return null;
  return (
    <>
    {value === "" ? <p className="growth-muted">{PAGE_TEST_WORDS.splitNotOffered(variants.map((v) => v.weight))}</p> : null}
    <Segmented
      label="The split"
      size="sm"
      value={value}
      onValueChange={(v) => {
        if (disabled) return;
        const pick = choices.find((c) => c.value === v);
        if (pick) void run(() => update({ weights: Object.fromEntries(variants.map((x, i) => [x.letter, pick.weights[i]!])) }), "The split is not saved");
      }}
      options={choices.map((c) => ({ value: c.value, label: c.label }))}
    />
    </>
  );
}

function VariantTable({ view }: { view: TestCardView }) {
  const max = Math.max(1, ...view.variants.flatMap((v) => v.spark));
  const started = view.test?.state !== "draft";
  return (
    <Table caption="The variants" stack embedded>
      <THead>
        <Tr>
          {[
            <Th key="variant">Variant</Th>,
            <Th key="weight" numeric>
              Weight
            </Th>,
            ...(started
              ? [
                  <Th key="views" numeric>
                    Views
                  </Th>,
                  <Th key="signups" numeric>
                    Sign-ups
                  </Th>,
                  <Th key="per100" numeric>
                    Per 100 views
                  </Th>,
                  <Th key="days">Views by day</Th>,
                ]
              : []),
          ]}
        </Tr>
      </THead>
      <TBody>
        {view.variants.map((v) => (
          <Tr key={v.letter}>
            {[
              <Td key="variant" label="Variant">
                <span className="growth-test-letter">
                  <strong>{v.letter}</strong>
                  <span className="growth-muted">{v.letter === "A" ? "The page" : v.label || "Its own draft"}</span>
                  {view.test?.winner === v.letter ? (
                    <Chip size="sm" tone="success">
                      Made the page
                    </Chip>
                  ) : null}
                  {!v.hasForm ? (
                    <Chip size="sm" tone="warning">
                      No sign-up form
                    </Chip>
                  ) : null}
                </span>
              </Td>,
              <Td key="weight" numeric label="Weight">
                {v.weight}%{started && v.servedShare !== null ? <span className="growth-muted"> (served {v.servedShare}%)</span> : null}
              </Td>,
              ...(started
                ? [
                    <Td key="views" numeric label="Views">
                      <Count value={v.views} />
                    </Td>,
                    <Td key="signups" numeric label="Sign-ups">
                      <Count value={v.signups} />
                    </Td>,
                    <Td key="per100" numeric label="Per 100 views">
                      {v.per100 === null ? "None yet" : v.per100.toLocaleString("en-GB")}
                    </Td>,
                    <Td key="days" label="Views by day">
                      <Sparkline label={`Views of ${v.letter} by day`} values={v.spark} max={max} width={110} height={28} />
                    </Td>,
                  ]
                : []),
            ]}
          </Tr>
        ))}
      </TBody>
    </Table>
  );
}

function Frozen({ variants, only }: { variants: readonly TestCardVariant[]; only?: string }) {
  return (
    <div className="growth-test-frozen">
      {variants
        .filter((v) => !only || v.letter === only)
        .map((v) => (
          <figure key={v.letter} className="growth-test-frozen-one">
            <figcaption>
              <strong>{v.letter}</strong> <span className="growth-muted">{v.weight}% of views</span>
            </figcaption>
            <PreviewFrame html={v.html} title={`Variant ${v.letter}, as a visitor would see it`} scale={0.4} height={260} eager />
          </figure>
        ))}
    </div>
  );
}

/** The dialog carries what it drew. */
function StartButton({ view, actions }: { view: TestCardView; actions: TestCardActions }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const noForm = view.variants.filter((v) => !v.hasForm).map((v) => v.letter);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <Button type="button" variant="primary" onClick={() => setOpen(true)}>
        <Icon name="play" />
        Start the test
      </Button>
      <DialogContent size="lg" closeLabel="Close">
        <DialogTitle>Start the test on {view.pageName}?</DialogTitle>
        <DialogDescription>Each variant is kept as it is now, and from then on {view.pageName}&apos;s visitors are split between them.</DialogDescription>
        <div className="growth-stack growth-dialog-body">
          <Steps items={[{ label: "Each variant kept as it is", status: "current" }, { label: "Visitors split by weight", status: "upcoming" }, { label: "You read the figures", status: "upcoming" }]} />
          <Frozen variants={view.variants} />
          {noForm.length ? <Alert tone="warning" title="A variant cannot take a sign-up">{PAGE_TEST_WORDS.noForm(noForm)}</Alert> : null}
          <p className="growth-muted">{PAGE_TEST_WORDS.howSplit}</p>
          <FormActions>
            <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
              Not yet
            </Button>
            <Button
              type="button"
              variant="primary"
              loading={busy}
              loadingLabel="Starting…"
              onClick={async () => {
                setBusy(true);
                try {
                  if (await run(() => actions.start(view.startFingerprint ?? ""), "Not started")) setOpen(false);
                } finally {
                  setBusy(false);
                }
              }}
            >
              Start the test
            </Button>
          </FormActions>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function PromoteButton({ view, letter, actions }: { view: TestCardView; letter: string; actions: TestCardActions }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <Button type="button" variant={view.finding?.leader === letter ? "primary" : "secondary"} size="sm" onClick={() => setOpen(true)}>
        Make {letter} the page
      </Button>
      <DialogContent size="md" closeLabel="Close">
        <DialogTitle>
          Make {letter} the page {view.pageName}?
        </DialogTitle>
        <DialogDescription>Its version becomes what every visitor gets, and the test ends. The page as it is now stays in its versions.</DialogDescription>
        <div className="growth-stack growth-dialog-body">
          {view.finding ? <Insight provenance={PAGE_TEST_WORDS.findingSource}>{view.finding.sentence}</Insight> : null}
          <Frozen variants={view.variants} only={letter} />
          <FormActions>
            <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
              Not yet
            </Button>
            <Button
              type="button"
              variant="primary"
              loading={busy}
              loadingLabel="Making it the page…"
              onClick={async () => {
                setBusy(true);
                try {
                  if (await run(() => actions.promote(letter, view.promoteFingerprints[letter] ?? ""), "Not made the page")) setOpen(false);
                } finally {
                  setBusy(false);
                }
              }}
            >
              Make {letter} the page
            </Button>
          </FormActions>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function TestCard({ view, actions }: { view: TestCardView; actions: TestCardActions }) {
  const confirm = useConfirm();
  const t = view.test;
  const state = t ? PAGE_TEST_WORDS.states[t.state] : null;
  const subtitle = !t ? PAGE_TEST_WORDS.none : t.state === "ended" ? (t.undone ? PAGE_TEST_WORDS.undone : t.endedHow === "kept" ? PAGE_TEST_WORDS.ended.kept : t.endedHow === "published" ? PAGE_TEST_WORDS.ended.published : t.endedHow === "auto" ? PAGE_TEST_WORDS.ended.auto(t.winner ?? "") : PAGE_TEST_WORDS.ended.promoted(t.winner ?? "")) : undefined;
  const mark = t && state ? <StateMark state={t.state === "draft" ? "draft" : t.state === "running" ? "sending" : "archived"} label={state.label} /> : undefined;
  const askCard = view.ask ? (
    <ReleaseCard
      id="test-ask"
      {...askerOf(view.ask)}
      asks={view.ask.action === "start" ? "start the test" : `make ${view.ask.letter} the page`}
      release={
        view.decide
          ? {
              says: view.ask.action === "start" ? `Start the test: these versions go to ${view.pageName}'s visitors, split by weight.` : `Make ${view.ask.letter} the page: its version goes to every visitor of ${view.pageName}.`,
              blocked: view.ask.action === "start" && !view.live ? PAGE_TEST_WORDS.pageOff : null,
              release: { shape: "bare", act: () => actions.release(view.ask!.fingerprint) },
              failWords: "Not released",
              sendBack: { shape: "form", act: actions.sendBack, fields: {} },
              reasonMax: 300,
              stays: "Nothing public changes.",
            }
          : null
      }
    >
      <Frozen variants={view.variants} only={view.ask.action === "promote" ? (view.ask.letter ?? undefined) : undefined} />
    </ReleaseCard>
  ) : null;
  const body = (
        <div className="growth-stack">
          {!t || t.state === "ended" ? (
            <div className="growth-actions">
              <PressButton type="button" variant="secondary" onPress={() => run(actions.create, "No test made")}>
                <Icon name="split" />
                {t ? "Start a new test" : PAGE_TEST_WORDS.start}
              </PressButton>
              {t && (t.endedHow === "promoted" || t.endedHow === "auto") && !t.undone ? (
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() =>
                    void confirm({ title: "Put the page back as it was?", message: PAGE_TEST_WORDS.undoSure, confirmLabel: "Undo", tone: "primary" }).then((ok) => (ok ? run(actions.undo, "Not undone") : undefined))
                  }
                >
                  <Icon name="undo-2" />
                  Undo
                </Button>
              ) : null}
            </div>
          ) : null}
          {t && view.variants.length ? <VariantTable view={view} /> : null}
          {t && view.finding && t.state !== "draft" ? <Insight provenance={PAGE_TEST_WORDS.findingSource}>{view.finding.sentence}</Insight> : null}
          {!t || t.state === "ended" ? askCard : null}
          {t && t.state !== "ended" ? (
            <>
              <div className="growth-actions growth-test-controls">
                <SplitChoice variants={view.variants} update={actions.update} />
                <Switch
                  label={PAGE_TEST_WORDS.autoLabel}
                  description={PAGE_TEST_WORDS.autoHint}
                  checked={t.autoPromote}
                  onCheckedChange={(on) => void run(() => actions.update({ autoPromote: on }), "Not changed")}
                />
              </div>
              <p className="growth-muted growth-test-how">{t.state === "running" ? `${PAGE_TEST_WORDS.uneven} ${PAGE_TEST_WORDS.exact}` : PAGE_TEST_WORDS.howSplit}</p>
              {t.state === "draft" && !view.ask && !view.live ? (
                <Alert tone="info" title="The page is not live">
                  {PAGE_TEST_WORDS.pageOff}
                </Alert>
              ) : null}
              {askCard}
              <div className="growth-actions growth-test-act">
                {t.state === "draft" && !view.ask ? (
                  <>
                    <NextLink className={buttonClass({ variant: "secondary" })} href={view.editHref}>
                      <Icon name="pen-line" />
                      Edit the variants
                    </NextLink>
                    {view.live ? <StartButton view={view} actions={actions} /> : null}
                  </>
                ) : null}
                {t.state === "running" && !view.ask ? view.variants.filter((v) => view.promoteFingerprints[v.letter]).map((v) => <PromoteButton key={v.letter} view={view} letter={v.letter} actions={actions} />) : null}
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() =>
                    void confirm({
                      title: t.state === "draft" ? "Drop this test?" : "End the test?",
                      message: t.state === "draft" ? PAGE_TEST_WORDS.dropSure : "Every visitor gets the page as it stands from now on. The figures stay.",
                      confirmLabel: t.state === "draft" ? "Drop it" : "End the test",
                    }).then((ok) => (ok ? run(actions.end, "Not ended") : undefined))
                  }
                >
                  {t.state === "draft" ? "Drop the test" : "End the test"}
                </Button>
              </div>
            </>
          ) : null}
        </div>
  );
  if (!t)
    return (
      <SideSection id="test" title={PAGE_TEST_WORDS.card} aside={subtitle}>
        {body}
      </SideSection>
    );
  return (
    <section className="growth-test-card" id="test" aria-label={PAGE_TEST_WORDS.card}>
      <SectionHead title={PAGE_TEST_WORDS.card} as="h2" aside={subtitle} actions={mark} />
      {body}
    </section>
  );
}
