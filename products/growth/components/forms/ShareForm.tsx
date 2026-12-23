import { CopyRow, SectionHead } from "@/packages/brand/react/Frame";
import { Alert } from "@/packages/brand/react/Notice";
import { getDb } from "@/lib/db/client";
import { shareOf, type FormRow } from "@/lib/forms/forms";
import { embedClickLine } from "@/lib/paid/clicks";
import { getAdsSettings } from "@/lib/paid/permission";
import { CLICK_KEEP_WORDS } from "@/lib/paid/words";
import { AllowedSites } from "./AllowedSites";
import { saveFormAction } from "@/app/(app)/forms/actions";
import { createShortLinkAction } from "@/app/(app)/links/actions";
import { QrBody } from "@/components/pages/LinkQr";
import "./forms.css";
import { NewShortLink } from "@/components/pages/LinkForms";
import { linkAddressChoices, madeCode } from "@/lib/pages/links";
import { listPages } from "@/lib/pages/pages";

/** The code for the website works only on the sites listed here. */
export async function ShareForm({ form }: { form: FormRow }) {
  const db = getDb();
  const share = shareOf(form);
  const clickIdsYesOnly = (await getAdsSettings(db)).clickIdsYesOnly;
  const [choices, pageViews] = await Promise.all([linkAddressChoices(db), listPages(db)]);
  return (
    <div className="growth-form-share">
        {form.archivedAt ? <Alert tone="info">This form is archived: its link says the sign-up has closed, wherever it is shared or embedded.</Alert> : null}
        <section className="growth-stack" aria-labelledby="growth-form-link">
          <SectionHead id="growth-form-link" title="Share it" aside="Share it anywhere: this address opens the form." />
          <CopyRow label="The form's link" value={share.link} />
          <QrBody encodes={share.link} label={`QR code for ${share.link.replace(/^https?:\/\//, "")}`} files={`/api/forms/${form.id}/qr`} />
          <div className="growth-actions">
            <p className="growth-muted">To count scans, use a short link.</p>
            {form.archivedAt ? null : (
              <NewShortLink
                action={createShortLinkAction}
                pages={pageViews.map((v) => ({ id: v.page.id, name: v.page.name, live: Boolean(v.live) }))}
                code={madeCode()}
                addresses={choices.addresses}
                domainId={choices.defaultId}
                label="Make a short link to this form"
                primary={false}
                name={form.name}
                destination={share.link}
              />
            )}
          </div>
        </section>
        <section className="growth-stack growth-form-share-site" aria-labelledby="growth-form-site">
          <SectionHead id="growth-form-site" title="On your website" aside="It shows only on the sites listed here: any other page that tries to frame it gets nothing." />
          <AllowedSites initial={form.allowedOrigins} save={saveFormAction.bind(null, form.id)} readOnly={form.archivedAt !== null} />
          {form.allowedOrigins.length ? (
            <>
              <CopyRow label="Code to paste" value={share.iframe} hint="An iframe: it works in any website builder that takes HTML." />
              <CopyRow label="The embed's address" value={share.embed} hint="For a builder that asks for an address to frame instead." />
              {form.asksAds ? (
                <CopyRow
                  label="Carry ad clicks into the form (optional)"
                  value={embedClickLine(share.embed)}
                  hint={`Paste it under the code above. It copies the click id an ad added to your page's address into the form, so a sign-up from an ad can be counted for it. ${clickIdsYesOnly ? CLICK_KEEP_WORDS.yesOnly : CLICK_KEEP_WORDS.everyone}`}
                />
              ) : null}
            </>
          ) : null}
        </section>
    </div>
  );
}
