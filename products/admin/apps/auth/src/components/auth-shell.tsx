import type { ReactNode } from "react";
import { Card } from "@brand/react/controls";
import { CardBody } from "@brand/react/Card";
import { ProductLockup } from "@brand/react/Lockup";
import type { SuiteLink } from "@codefox/shared/apps/registry.ts";
import { AuthChrome } from "./auth-chrome";

export function AuthShell({ children, wide = false, fox, dock }: { children: ReactNode; wide?: boolean; fox?: ReactNode; dock?: readonly SuiteLink[] }) {
  return <main className="fx-screen auth-stage px-4 pt-12 pb-20">
    <AuthChrome dock={dock} />
    <div className={`w-full ${wide ? "max-w-4xl" : "max-w-md"} min-w-0 wrap-anywhere`}>
      <div className="mb-4 flex justify-center"><ProductLockup app="management" height={28} /></div>
      <Card className="auth-card relative">{fox}<CardBody>{children}</CardBody></Card>
    </div>
  </main>;
}
