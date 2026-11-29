import { notFound } from "next/navigation";
import { eq, isNotNull } from "drizzle-orm";
import type { Metadata } from "next";
import {
  addRecipientsAction,
  deleteRecipientAction,
  sendAllInvitesAction,
  sendInviteAction,
  setAiEnabledAction,
  setCaptchaModeAction,
  setFormPasswordAction,
  setOgImageAction,
  reopenFormAction,
  setRespondentLinkTemplateAction,
  unpublishFormAction,
  updateHeadHtmlAction,
  updateRecipientPrefillAction,
  updateOriginsAction,
} from "@/app/(admin)/forms/actions";
import { reauthAction } from "@/app/(admin)/settings/actions";
import { captchaPublic } from "@/lib/anti-spam/captcha";
import { aiReady, effectiveAiEnabled } from "@/lib/ai/client";
import { env } from "@/lib/config/env";
import { reauthMethod } from "@/lib/auth/reauth";
import { requirePageUser } from "@/lib/auth/require-page-user";
import { getFormFrame } from "@/lib/forms/admin";
import { db } from "@/lib/db/client";
import { forms } from "@/lib/db/schema";
import { listRecipients, recipientLinkFor } from "@/lib/recipients/service";
import { deriveRecipientToken } from "@/lib/recipients/tokens";
import { CodeBlock } from "@/packages/brand/react/CodeBlock";
import { CopyRow, HeadBand, ScopeLine, SettingsGroup, SettingsRow } from "@/packages/brand/react/Frame";
import { Icon } from "@/packages/brand/react/icons";
import { HeadHtmlCard } from "./HeadHtmlCard";
import { HiddenUtmCard } from "./HiddenUtmCard";
import { LinkTemplateCard } from "./LinkTemplateCard";
import { OriginsEditor } from "./OriginsEditor";
import { PasswordCard } from "./PasswordCard";
import { QrCard, SocialPreviewRow } from "./QrCard";
import { RecipientsCard } from "./RecipientsCard";
import { SpamProtectionCard } from "./SpamProtectionCard";
import { AiCard } from "./AiCard";
import { ShareAside } from "./ShareAside";
import { TestModeRow } from "./LinkLifecycle";
import { setTestModeAction } from "./actions";
import { publicFormTitle } from "@/lib/forms/public-payload";
import NextLink from "next/link";
import { buttonClass } from "@/packages/brand/react/controls";
import { PAGE_WIDTH, PageBody } from "../page-frame";
import { PageHeader } from "@/packages/brand/react/feedback";

export const metadata: Metadata = { title: "Share" };

export const dynamic = "force-dynamic";

export default async function SharePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const user = await requirePageUser(`/forms/${id}/share`);
  const [form] = await db
    .select({
      name: forms.name,
      key: forms.key,
      status: forms.status,
      testMode: forms.testMode,
      allowedOrigins: forms.allowedOrigins,
      workingDefinition: forms.workingDefinition,
      settings: forms.settings,
      customHeadHtml: forms.customHeadHtml,
      customHeadHosts: forms.customHeadHosts,
      passwordSet: isNotNull(forms.passwordHash).mapWith(Boolean),
    })
    .from(forms)
    .where(eq(forms.id, id))
    .limit(1);
  if (!form) notFound();

  // Links are derived per row — plaintext recipient tokens never live at rest.
  const recipientRows = (await listRecipients(id)).map((r) => ({
    id: r.id,
    email: r.email,
    name: r.name,
    authMode: r.authMode,
    singleUse: r.singleUse,
    status: r.status,
    reminderCount: r.reminderCount,
    expiresAt: r.expiresAt ? r.expiresAt.toISOString().slice(0, 10) : null,
    prefill: r.prefill,
    link: recipientLinkFor(form, deriveRecipientToken(r.id)),
  }));

  const formsOrigin = env().FORMS_ORIGIN;
  const publicUrl = `${formsOrigin}/f/${form.key}`;
  // The hosted page in an iframe works on any site (no build step); ?embed=1 drops the page's own
  // ground so the form sits on the host page's background.
  const iframe = `<iframe
  src="${publicUrl}?embed=1"
  title="${publicFormTitle({ form, version: { definition: form.workingDefinition } }).replace(/[&"<>]/g, (c) => `&#${c.charCodeAt(0)};`)}"
  style="width: 100%; min-height: 720px; border: 0;"
  loading="lazy"
></iframe>`;
  const frame = await getFormFrame(id);
  const live = form.status === "published";
  // Never published: there is no working link yet, so no link, QR code or download is offered.
  const unpublished = form.status === "draft";
  const origins = form.allowedOrigins.length;

  return (
    <>
      <HeadBand maxWidth={PAGE_WIDTH}>
        <PageHeader
          title="Share"
          description={live ? "Send the link, invite people by email, and decide who can open the form." : unpublished ? "Publish the form to get a link to send." : "The form is closed. Reopen it, or publish from the builder, to take answers again."}
        />
        <ScopeLine icon={<Icon name={live ? "globe" : "lock"} />} scope={live ? "Open to anyone with the link" : form.status === "closed" ? "Closed" : "Not open yet"}>
          {live
            ? `${form.passwordSet ? "· a password is asked first" : "· no password"}${form.testMode ? " · in test mode, answers are not kept" : ""}`
            : form.status === "closed" ? "· the link says the form no longer takes answers" : "· publish the form to get its link"}
        </ScopeLine>
      </HeadBand>

      <PageBody
        asideTitle="Sharing at a glance"
        aside={
          <ShareAside
            formId={id}
            status={form.status}
            publicUrl={publicUrl}
            responseCount={frame?.responseCount ?? 0}
            passwordSet={form.passwordSet}
            captcha={form.settings.antiSpam?.captcha ?? "off"}
            socialPreview={form.settings.ogImage !== false}
            recipientStatuses={recipientRows.map((r) => r.status)}
            origins={form.allowedOrigins}
            testMode={form.testMode}
            closeForm={unpublishFormAction.bind(null, id)}
            reopenForm={reopenFormAction.bind(null, id)}
          />
        }
      >
        <div className="grid min-w-0 gap-6">
          <SettingsGroup title="Public link" description="Send this link directly to respondents, or put the code on paper.">
            {unpublished ? (
              <SettingsRow
                label="Publish to get a link"
                hint="This form has never been published, so it has no working link yet. The link and its QR code appear here once you publish it."
                control={
                  <NextLink className={buttonClass({ size: "sm", variant: "primary" })} href={`/forms/${id}/build`}>
                    Go to the builder
                  </NextLink>
                }
              />
            ) : <>
              <CopyRow label="Public link" value={publicUrl} hint={live ? undefined : "Closed: the link shows that the form no longer takes answers"} />
              <SettingsRow
                label="QR code"
                hint="Scan to open the public form, or download a high-resolution PNG."
                control={<QrCard url={publicUrl} downloadName={`${form.key}-qr.png`} />}
              />
            </>}
            <TestModeRow initialEnabled={form.testMode} setTestMode={setTestModeAction.bind(null, id)} />
            <SocialPreviewRow initialEnabled={form.settings.ogImage !== false} setOgImage={setOgImageAction.bind(null, id)} />
          </SettingsGroup>

          <RecipientsCard
            recipients={recipientRows}
            addRecipients={addRecipientsAction.bind(null, id)}
            sendInvite={sendInviteAction.bind(null, id)}
            sendAll={sendAllInvitesAction.bind(null, id)}
            deleteRecipient={deleteRecipientAction.bind(null, id)}
            updatePrefill={updateRecipientPrefillAction.bind(null, id)}
          />

          <SettingsGroup title="Access" description="Who can open the form, and what a response must pass before it is accepted.">
            <PasswordCard passwordSet={form.passwordSet} setPassword={setFormPasswordAction.bind(null, id)} />
            <SpamProtectionCard
              captchaConfigured={(await captchaPublic()) !== null}
              initialMode={form.settings.antiSpam?.captcha ?? "off"}
              setMode={setCaptchaModeAction.bind(null, id)}
            />
          </SettingsGroup>

          <SettingsGroup title="Answers" description="What travels with each response, and what may read it.">
            <HiddenUtmCard
              hiddenFields={form.workingDefinition.hiddenFields}
              captureUtm={form.workingDefinition.settings.captureUtm}
            />
            <AiCard
              configured={await aiReady("best")}
              initialEnabled={effectiveAiEnabled(form.settings, form.passwordSet)}
              passwordDefault={form.passwordSet && form.settings.aiEnabled === undefined}
              setEnabled={setAiEnabledAction.bind(null, id)}
            />
          </SettingsGroup>

          <SettingsGroup
            title="Embed on your own site"
            description="Paste the iframe into any web page. First add your site to Allowed origins below: until it is there, browsers refuse to show the form on it."
          >
            <div className="grid min-w-0 gap-4 px-4 py-3">
              <CodeBlock label="Iframe (any site)" language="html" code={iframe} />
            </div>
          </SettingsGroup>

          <SettingsGroup
            title="Allowed origins"
            description={origins === 0
              ? "No site may embed this form yet. Add the address of each site that shows it, like https://example.com (or http://localhost while you try it out). These sites may frame the hosted page and save answers through the embed."
              : "The sites that may frame this form's hosted page and save answers through the embed."}
          >
            <OriginsEditor
              initialOrigins={form.allowedOrigins}
              allowHttp={process.env.NODE_ENV === "development"}
              saveOrigins={updateOriginsAction.bind(null, id)}
            />
          </SettingsGroup>

          <details className="group min-w-0">
            <summary className="cursor-pointer select-none text-sm font-medium text-muted hover:text-fg">More options: your own link and page scripts</summary>
            <div className="mt-4 grid min-w-0 gap-6">
            <LinkTemplateCard
              initialTemplate={form.settings.respondentLinkTemplate ?? null}
              save={setRespondentLinkTemplateAction.bind(null, id)}
            />

            {user.role === "admin" ? (
              <HeadHtmlCard
                initialHtml={form.customHeadHtml ?? ""}
                initialHosts={form.customHeadHosts}
                initialMode={form.settings.headHtml?.mode === "after_welcome" ? "after_welcome" : "immediate"}
                hasWelcome={Boolean(form.workingDefinition.screens.welcome)}
                saveHeadHtml={updateHeadHtmlAction.bind(null, id)}
                reauth={reauthAction}
                reauthMethod={reauthMethod(user)}
              />
            ) : null}
            </div>
          </details>
        </div>
      </PageBody>
    </>
  );
}
