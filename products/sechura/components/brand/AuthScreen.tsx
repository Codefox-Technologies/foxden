import type { ComponentProps } from "react";
import { SignInScreen } from "@/packages/brand/react/SignInScreen";
import { ByCodefox, SechuraLockup } from "./Logo";

export function AuthScreen(props: Omit<ComponentProps<typeof SignInScreen>, "brand" | "fox" | "title"> & { title: string }) {
  return <SignInScreen brand={<><SechuraLockup height={30} /><ByCodefox /></>} fox {...props} />;
}
