import type { ReactNode } from "react";
import { Card, CardBody, CardFooter, CardHeader } from "@/packages/brand/react/controls";

export function QuestionCard({ title, subtitle, aside, figure, footer, children }: {
  title: ReactNode;
  subtitle?: ReactNode;
  aside?: ReactNode;
  figure?: ReactNode;
  footer?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <Card>
      {/* h3: every question card sits under its page's own section heading (h2). */}
      <CardHeader as="h3" title={title} subtitle={subtitle} aside={aside} figure={figure} />
      {children != null && <CardBody>{children}</CardBody>}
      {footer != null && <CardFooter>{footer}</CardFooter>}
    </Card>
  );
}
