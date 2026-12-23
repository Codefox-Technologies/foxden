import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { buttonClass } from "@/packages/brand/react/controls";
import { Icon } from "@/packages/brand/react/icons";
import { Banner } from "@/packages/brand/react/Notice";
import { PreviewFrame } from "@/packages/brand/react/PreviewFrame";
import { EmailEditor } from "@/components/email-editor/EmailEditor";
import { aiReady } from "@/lib/ai/client";
import { getVoice } from "@/lib/studio/voice";
import { makeImageAction } from "../../studio/actions";
import { requirePageUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { designContext, personValues } from "@/lib/design/context";
import { libraryImage, listImages } from "@/lib/design/images";
import { renderDocument } from "@/lib/design/render";
import { getTemplate } from "@/lib/design/templates";
import { MAIL_OFF, mailConfigured } from "@/lib/email/transport";
import { listSenders } from "@/lib/mail/senders";
import { draftEmailAction, duplicateTemplateAction, saveTemplateAction, sendTemplateTestAction } from "../actions";
import { PageHead } from "@/components/shell/PageHead";
import { getStudioSettings } from "@/lib/studio/settings";

export const metadata: Metadata = { title: "Template" };
export const dynamic = "force-dynamic";

/**
 * One template in the email editor (components/email-editor): its blocks, its look, the images uploaded for emails,
 * the senders a test can go from, and Draft with AI when Foxden Admin's AI would serve it. An archived template is
 * shown as a reader would get it, with Duplicate to work from it again.
 */
export default async function TemplatePage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePageUser();
  const { id } = await params;
  const db = getDb();
  const template = await getTemplate(db, id);
  if (!template) notFound();
  const design = await designContext(db);
  const look = { ...design, values: personValues(user, design.company.name) };

  if (template.archivedAt) {
    return (
      <>
        <PageHead composition="record" title={template.name} description={template.description || undefined} />
        <div className="growth-body">
          <Banner tone="info" title="This template is archived" action={<form action={duplicateTemplateAction.bind(null, template.id) as unknown as (form: FormData) => void}><button type="submit" className={buttonClass({ size: "sm" })}><Icon name="copy" />Duplicate it</button></form>}>
            Kept as it was. Duplicate it to work from it again.
          </Banner>
          <div className="growth-archived-preview">
            <PreviewFrame html={renderDocument(template.document, look).html} title={`${template.name}, as a reader would see it`} height={720} />
          </div>
        </div>
      </>
    );
  }

  const [images, senders, ready, pictures, voice] = await Promise.all([listImages(db), listSenders(db), aiReady("best"), aiReady("image"), getVoice(db)]);
  return (
    <EmailEditor
      initial={template.document}
      details={{ name: template.name, description: template.description }}
      look={look}
      images={images.map(libraryImage)}
      senders={senders.filter((s) => !s.archivedAt).map((s) => ({ id: s.id, name: s.name, email: s.email, isDefault: s.isDefault }))}
      mailOn={await mailConfigured()}
      mailOffWords={MAIL_OFF}
      aiReady={ready}
      voice={voice !== null}
      save={saveTemplateAction.bind(null, template.id)}
      sendTest={sendTemplateTestAction.bind(null, template.id)}
      draft={draftEmailAction}
      makeImage={pictures ? makeImageAction : undefined}
      sayAiPictures={pictures ? (await getStudioSettings(db)).sayAiPictures : false}
    />
  );
}
