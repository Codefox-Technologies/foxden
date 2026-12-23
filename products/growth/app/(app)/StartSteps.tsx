import { ROLE_COPY } from "@codefox/shared/access/copy.ts";
import NextLink from "next/link";
import { ActionForm } from "@/components/shell/answers";
import { SubmitButton } from "@/packages/brand/react/ActionForm";
import { CardBody } from "@/packages/brand/react/Card";
import { Checkbox } from "@/packages/brand/react/Choice";
import { buttonClass, Card, Chip } from "@/packages/brand/react/controls";
import { FormActions, FormGrid } from "@/packages/brand/react/FormLayout";
import { SectionHead } from "@/packages/brand/react/Frame";
import { Icon } from "@/packages/brand/react/icons";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { Link } from "@/packages/brand/react/Link";
import { Accordion, Steps, type StepItem } from "@/packages/brand/react/Navigation";
import { Progress } from "@/packages/brand/react/Notice";
import { CHOICE_MANAGER, CHOICES, CHOICE_HINT, FIRST_QUESTION } from "@/lib/home/choices";
import { broken } from "@/lib/home/health";
import { nextStart, type Start, type StartStep } from "@/lib/home/start";
import { checkConnectionsAction, chooseTracksAction } from "./start-actions";

const icons = { email: "mail", posts: "share-2", outreach: "send", ads: "megaphone", web: "globe", listening: "radar" } as const;

function Question({ start, editing }: { start: Start; editing: boolean }) {
  const options = (
    <FormGrid role="group" aria-label="First steps">
      {CHOICES.map(({ id, label, hint }) => (
        <Checkbox
          key={id}
          name="tracks"
          disabled={!start.canChoose}
          value={id}
          defaultChecked={start.tracks.some((t) => t.id === id)}
          label={<span className="growth-actions"><Icon name={icons[id]} /> {label}</span>}
          description={hint}
        />
      ))}
    </FormGrid>
  );
  return (
    <section aria-label={FIRST_QUESTION}>
      <SectionHead title={FIRST_QUESTION} aside={<>{start.canChoose ? CHOICE_HINT : CHOICE_MANAGER}</>} />
      <Card>
        <CardBody>
          {start.canChoose ? <ActionForm action={chooseTracksAction} className="growth-stack">
            {options}
            <FormActions>
              {editing && <NextLink className={buttonClass({ variant: "secondary" })} href="/">Cancel</NextLink>}
              <SubmitButton className={buttonClass({ variant: "primary" })} pendingLabel="Saving…">
                {editing ? "Save choices" : "Show first steps"} <Icon name="arrow-right" />
              </SubmitButton>
            </FormActions>
          </ActionForm> : options}
        </CardBody>
      </Card>
    </section>
  );
}

function Check({ target }: { target: string }) {
  return (
    <ActionForm action={checkConnectionsAction.bind(null, target)} className="growth-actions" messageAt="end">
      <SubmitButton className={buttonClass({ variant: "secondary", size: "sm" })} pendingLabel="Checking…">
        {target === "all" ? "Check everything" : "Check again"}
      </SubmitButton>
    </ActionForm>
  );
}

function Rows({ steps, label, manage, next }: { steps: StartStep[]; label: string; manage: boolean; next?: string }) {
  const shared = steps[0]?.id === "company";
  let required = 0;
  const items = steps.map((step): StepItem => {
    const current = step.id === next;
    const verified = step.done && !step.connections?.some((c) => !c.optional && c.status !== "Connected");
    const title = !step.href ? step.label : step.external
      ? <Link external href={step.href}>{step.label}</Link>
      : <Link asChild><NextLink href={step.href}>{step.label}</NextLink></Link>;
    return {
      status: broken(step) ? "error" : verified ? "done" : current ? "current" : "upcoming",
      label: <>{title}{step.optional && <> <Chip size="sm">Optional</Chip></>}</>,
      icon: step.optional || shared ? <Icon name="circle" /> : ++required,
      description: step.alternative && step.href
        ? <>{step.detail} <Link asChild><NextLink href={step.alternative.href}>{step.alternative.label}</NextLink></Link></>
        : step.detail,
      states: step.connections?.map((c, i) => ({
        id: c.id || `${step.id}-${i}`,
        description: c.finding,
        state: <>
          <Chip tone={c.status === "Connected" ? "success" : c.status === "Not working" ? "danger" : "neutral"}>{c.status}</Chip>
          {c.checkedAt && <LocalTime past at={c.checkedAt} format="relative" />}
        </>,
        action: manage && c.id && c.canCheck !== false ? <Check target={`${step.id}:${c.id}`} /> : null,
        note: c.incompleteAt && <>{c.status === "Not answering" ? "Last attempt" : "The last check could not finish"} <LocalTime past at={c.incompleteAt} format="relative" />.</>,
      })),
    };
  });
  return <Steps aria-label={label} variant="checklist" items={items} />;
}

/** Only unfinished work stays on Home. Keep shared setup in one place, outside each track's count. */
export function StartSteps({ start, editing }: { start: Start; editing: boolean }) {
  const manage = start.canChoose;
  if (editing || !start.tracks.length) return <Question start={start} editing={editing} />;
  const pending = start.tracks.filter((track) => !track.done);
  const next = nextStart(start)?.step;
  const active = pending.find((t) => t.steps.some((s) => s.id === next)) ?? pending[0];
  const attention = (steps: StartStep[]) => steps.some(broken)
    ? <Chip tone="danger">Needs attention</Chip> : null;
  return (
    <section aria-label="First steps">
      <SectionHead
        title="First steps"
        aside={<>
          {start.lastRun && <>Last checked <LocalTime past at={start.lastRun} format="relative" />. </>}
          {!manage && `Ask a ${ROLE_COPY.admin.chip.toLowerCase()} to check connections.`}
        </>}
        actions={manage && <>
          <NextLink className={buttonClass({ variant: "secondary", size: "sm" })} href="/?start=choose">Change choices</NextLink>
          <Check target="all" />
        </>}
      />
      <Accordion
        fullWidth
        type="multiple"
        defaultValue={active ? [active.id, "company"] : ["company"]}
        items={[
          ...pending.map(({ id, label, steps, complete, total }) => {
            const progress = `${complete} of ${total} done`;
            return {
              value: id,
              title: <>{label} {attention(steps)}</>,
              content: (
                <>
                  <Progress label={progress} value={complete} max={total} aria-valuetext={progress} />
                  <Rows next={next} manage={manage} steps={steps} label={label} />
                </>
              ),
            };
          }),
          { value: "company", title: <span className="growth-actions">Your company {attention(start.shared)}</span>, content: <Rows next={next} manage={manage} steps={start.shared} label="Your company" /> },
        ]}
      />
    </section>
  );
}
