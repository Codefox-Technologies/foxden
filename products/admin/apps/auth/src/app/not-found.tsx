import { AuthShell } from "@/components/auth-shell";
import { NotFound as MissingPage } from "@brand/react/Notice";

export const metadata = { title: "Not found" };
export default function NotFound() {
  return <AuthShell><MissingPage title="Page not found" hint="Check the address and try again. If an invitation has expired, ask the person who invited you for a new link." links={[{ href: "/", label: "Go to workspace" }]} /></AuthShell>;
}
