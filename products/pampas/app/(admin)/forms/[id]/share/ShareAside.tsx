import NextLink from "next/link";
import { buttonClass, Chip } from "@/packages/brand/react/controls";
import { Icon } from "@/packages/brand/react/icons";
import { Link } from "@/packages/brand/react/Link";
import { Meter } from "@/packages/brand/react/Notice";
import { formStatusIcon, formStatusLabel, formStatusTone } from "@/lib/forms/status-tone";
import { Glance, GlanceList, GlanceRow } from "../page-frame";
import { CloseFormButton } from "./LinkLifecycle";

const CAPTCHA_WORDS: Record<string, string> = { off: "Off", always: "Every submission", on_signal: "When something looks off" };

/** Stages a recipient moves through, each counting everyone who got at least that far. */
const STAGES = [
  { word: "Sent", reached: ["sent", "opened", "started", "submitted"] },
  { word: "Opened", reached: ["opened", "started", "submitted"] },
  { word: "Started", reached: ["started", "submitted"] },
  { word: "Submitted", reached: ["submitted"] },
];

/** Share's side column: is the link open, who has answered, how far the invites got, and where it may be embedded. */
export function ShareAside({
  formId,
  status,
  publicUrl,
  responseCount,
  passwordSet,
  captcha,
  socialPreview,
  recipientStatuses,
  origins,
  testMode,
  closeForm,
  reopenForm,
}: {
  formId: string;
  status: string;
  publicUrl: string;
  responseCount: number;
  passwordSet: boolean;
  captcha: string;
  socialPreview: boolean;
  recipientStatuses: string[];
  origins: string[];
  testMode: boolean;
  closeForm: () => Promise<void>;
  reopenForm: () => Promise<{ error?: string }>;
}) {
  const live = status === "published";
  const invited = recipientStatuses.length;
  return (
    <>
      <Glance
        fox
        title="The link"
        figure={live && testMode
          ? <Chip tone="info" icon={<Icon name="flask-conical" size={14} />}>Test mode</Chip>
          : <Chip tone={formStatusTone(status)} icon={<Icon name={formStatusIcon(status)} size={14} />}>{live ? "Open" : formStatusLabel(status)}</Chip>}
        subtitle={live
          ? testMode
            ? "Open, but in test mode: answers are not counted and are deleted every night. Turn test mode off under Public link before you send the link out."
            : "Anyone with the link can answer now."
          : status === "closed" ? "Closed: the link shows that the form no longer takes answers." : "Publish the form to get its link."}
      >
        <div className="grid gap-4">
          <GlanceList label="The link at a glance">
            <GlanceRow label="Responses">
              <Link asChild><NextLink href={`/forms/${formId}/responses`}>{responseCount}</NextLink></Link>
            </GlanceRow>
            <GlanceRow label="Password">{passwordSet ? "Asked first" : "None"}</GlanceRow>
            <GlanceRow label="Captcha">{CAPTCHA_WORDS[captcha] ?? captcha}</GlanceRow>
            <GlanceRow label="Social preview">{socialPreview ? "On" : "Off"}</GlanceRow>
          </GlanceList>
          {live ? (
            <a className={buttonClass({ size: "sm", block: true })} href={publicUrl} target="_blank" rel="noreferrer">
              <Icon name="external-link" />
              Open the form
              <span className="fx-sr-only"> (opens in a new tab)</span>
            </a>
          ) : (
            <NextLink className={buttonClass({ size: "sm", block: true })} href={`/forms/${formId}/build`}>
              <Icon name="pencil" />
              Go to the builder to publish
            </NextLink>
          )}
          <CloseFormButton status={status} close={closeForm} reopen={reopenForm} />
        </div>
      </Glance>

      <Glance title="Invites" count={invited}>
        {invited ? (
          <div className="grid gap-3">
            {STAGES.map((stage) => {
              const count = recipientStatuses.filter((s) => stage.reached.includes(s)).length;
              return (
                <Meter
                  key={stage.word}
                  label={stage.word}
                  value={count}
                  max={invited}
                  tone={stage.word === "Submitted" ? "success" : "accent"}
                  aria-valuetext={`${count} of ${invited}`}
                />
              );
            })}
          </div>
        ) : (
          <p className="pmps-glance-note">
            Nobody is invited yet. Invite people below and each gets a personal link you can follow from sent to
            submitted.
          </p>
        )}
      </Glance>

      <Glance title="Embedding" count={origins.length}>
        {origins.length ? (
          <ul className="pmps-glance-tags" aria-label="Allowed origins">
            {origins.map((origin) => (
              <li key={origin}><code className="fx-code">{origin.replace(/^https?:\/\//, "")}</code></li>
            ))}
          </ul>
        ) : (
          <p className="pmps-glance-note">No site may embed this form yet. Add one under Allowed origins.</p>
        )}
      </Glance>
    </>
  );
}
