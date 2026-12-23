import { Input as BrandInput } from "@/packages/brand/react/controls";

export function Input(props: React.ComponentProps<"input">) {
  return <BrandInput spellCheck={false} {...props} />;
}
