import type { Metadata } from "next";
import { NoAccess } from "@/packages/brand/react/Notice";
import AskAnAdmin from "./AskAnAdmin";
import { orgName } from "@/lib/config/org";
import { playgroundOn, SWITCHED_OFF_ON_PLAYGROUND } from "@/lib/playground";
import { withBasePath } from "@codefox/shared/http/base-path.ts";

export const metadata: Metadata = { title: "For managers" };

export default function SettingsForbidden() {
  // The playground has no manager to ask (and never names a person): this page is switched off there.
  if (playgroundOn())
    return (
      <NoAccess
        title={SWITCHED_OFF_ON_PLAYGROUND}
        hint="Settings for running Corsac are not part of the playground."
        links={[{ href: withBasePath("/documents"), label: "Back to documents" }]}
      />
    );
  return (
    <NoAccess
      title="This page is for managers"
      hint={
        <>
          It changes how Corsac works for everyone in {orgName()}, so only a manager can open it. If something here
          needs changing, <AskAnAdmin lead="ask a manager" />
        </>
      }
      links={[{ href: withBasePath("/documents"), label: "Back to documents" }]}
    />
  );
}
