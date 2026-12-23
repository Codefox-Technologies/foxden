import { ArrowRight, Sparkles } from "lucide-react";
import { ICON_SM } from "@/components/ui/icons";
import "./ai.css";

/**
 * The same picture in the builder, on the review screen and on the automation's page, so what an admin
 * approves is what they built. Hook-free, because server components render it.
 */
export function AiMark({ label = "AI" }: { label?: string }) {
  return <span className="sx-ai-mark"><Sparkles {...ICON_SM} aria-hidden />{label}</span>;
}

export function AiPipe({ inputs, provider, target }: { inputs: string[]; provider: string; target: string }) {
  return (
    <div className="sx-ai-pipe" role="group" aria-label={`Reads ${inputs.join(", ")}; sends them to ${provider}; the answer goes to ${target}`}>
      <span className="sx-ai-pipe-stage">
        <span className="sx-ai-pipe-label">Reads</span>
        <span className="sx-ai-tokens">{inputs.length ? inputs.map((i, n) => <span key={n} className="sx-ai-token">{i}</span>) : <span className="sx-ai-token" data-empty="">Nothing yet</span>}</span>
      </span>
      <ArrowRight {...ICON_SM} className="sx-ai-pipe-arrow" aria-hidden />
      <span className="sx-ai-pipe-stage sx-ai-provider">
        <span className="sx-ai-pipe-label">Leaves the workspace to</span>
        <span className="sx-ai-provider-name"><Sparkles {...ICON_SM} aria-hidden />{provider}</span>
      </span>
      <ArrowRight {...ICON_SM} className="sx-ai-pipe-arrow" aria-hidden />
      <span className="sx-ai-pipe-stage">
        <span className="sx-ai-pipe-label">Answer goes to</span>
        <span className="sx-ai-token sx-ai-target">{target}</span>
      </span>
    </div>
  );
}
