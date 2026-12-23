import { loadPublicForm } from "@/lib/ui/forms";
import { AuthScreen } from "@/components/brand/AuthScreen";
import { ByCodefox, SechuraLockup } from "@/components/brand/Logo";
import { PRODUCT_NAME } from "@/lib/product";
import { publicBrandFor } from "@/lib/portal/auth/page";
import { FirmAccent, FirmMark } from "@/components/public/FirmBrand";
import { PublicFormClient } from "./PublicFormClient";

export type FormSearchParams = Promise<Record<string, string | string[] | undefined>>;

/** No sign-in: this can only create, as the form's publisher. */
export async function renderPublicForm(token: string, params: Awaited<FormSearchParams>, embed: boolean) {
  const loaded = await loadPublicForm(token, params, { embed });
  if (!loaded) {
    return (
      <AuthScreen title="This form is closed">
        <p className="fx-screen-body">This form isn&apos;t taking responses. If you were sent the link, ask the sender for a new one.</p>
      </AuthScreen>
    );
  }
  // The workspace stays on the server: the browser gets the form, the brand and the first weekday, nothing else.
  const { workspaceId, weekStart, ...form } = loaded;
  const brand = await publicBrandFor(workspaceId);
  return (
    <main className={`wl-public-form sx-public-form${embed ? " sx-pf-embed" : ""}`}>
      {brand && <FirmAccent brand={brand} />}
      <div className="sx-pf-card">
        {!embed && <header className="sx-pf-head">{brand ? <FirmMark brand={brand} height={32} /> : <><SechuraLockup height={22} /><ByCodefox /></>}</header>}
        <PublicFormClient token={token} form={form} weekStart={weekStart} embed={embed} />
      </div>
      {embed
        ? <p className="sx-pf-foot">Your answers go to {brand?.firm ?? "the team that shared this form"}. <ByCodefox height={12} /></p>
        : brand
          ? <p className="sx-pf-foot">Your answers go to {brand.firm}; nothing else here is public. <ByCodefox height={12} /></p>
          : <p className="sx-pf-foot">Sent with {PRODUCT_NAME}. Your answers go to the team that shared this form; nothing else here is public.</p>}
    </main>
  );
}
