import type { ReactNode } from "react";
import { Card } from "@brand/react/controls";
import { CardBody } from "@brand/react/Card";
import { ProductLockup } from "@brand/react/Lockup";
import type { SuiteLink } from "@codefox/shared/apps/registry.ts";
import { AuthChrome } from "./auth-chrome";

/**
 * The centred card a signed-out surface sits in. `wide` is for a page whose
 * body is content to read rather than a form to fill (the connections page's
 * client rows and their commands): the auth width wraps a `claude mcp add`
 * line across three broken-looking lines, and the page has no reason to be
 * narrower than its own content.
 *
 * The ground is the suite's standing screen (`fx-screen`: the accent wash over
 * the faint dot grid), the same one every product's sign-in stands on. `fox` is
 * a `<Fox>` perched on the card's top edge (`fx-screen-fox`), as on sign-in.
 * `dock` narrows the suite dock to those apps (an invitation's).
 */
export function AuthShell({ children, wide = false, fox, dock }: { children: ReactNode; wide?: boolean; fox?: ReactNode; dock?: readonly SuiteLink[] }) {
  return <main className="fx-screen auth-stage px-4 pt-12 pb-20">
    <AuthChrome dock={dock} />
    <div className={`w-full ${wide ? "max-w-4xl" : "max-w-md"} min-w-0 wrap-anywhere`}>
      <div className="mb-4 flex justify-center"><ProductLockup app="management" height={28} /></div>
      <Card className="auth-card relative">{fox}<CardBody>{children}</CardBody></Card>
    </div>
  </main>;
}
