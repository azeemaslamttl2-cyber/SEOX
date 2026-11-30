import { Link } from "react-router-dom";
import { AlertCircle } from "lucide-react";
import { useActiveAi } from "../../lib/useActiveAi.js";
import { AI_LOGOS } from "../../lib/aiProviderLogos.js";

/**
 * Names the AI provider every Content Creation module is using right now.
 *
 * The provider is chosen once, in Settings > AI Integrations, and the server uses only that one for every request, so
 * this badge is information (and a shortcut to the setting), never a selector. It reads the same endpoint the server
 * uses to decide, so it cannot disagree with what actually runs. Amber when the active provider has no API key.
 */
export default function ActiveAiBadge() {
  const ai = useActiveAi();
  // Nothing until the first answer arrives: a wrong provider name, even briefly, would be worse than none.
  if (!ai.loaded) return null;

  const logo = AI_LOGOS[ai.provider];
  const ready = ai.configured;
  const title = ready
    ? `Every AI feature in Content Creation uses ${ai.label}${ai.model ? ` (${ai.model})` : ""}. Change it in Settings > AI Integrations.`
    : `${ai.label} is the active AI provider but has no API key. Open Settings > AI Integrations.`;

  return (
    <Link
      to="/settings/general?tab=ai-provider"
      title={title}
      aria-label={title}
      className={`flex items-center gap-2 whitespace-nowrap rounded-lg border px-3 py-1.5 text-xs font-semibold transition ${
        ready
          ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 hover:bg-emerald-500/15"
          : "border-amber-500/40 bg-amber-500/10 text-amber-700 hover:bg-amber-500/15"
      }`}
    >
      {ready && logo ? (
        <svg viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd" className="h-4 w-4 shrink-0" aria-hidden="true" focusable="false">
          {logo.paths.map((path) => (
            <path key={path.slice(0, 24)} d={path} />
          ))}
        </svg>
      ) : (
        <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
      )}
      <span>{ready ? `AI: ${ai.label}` : `${ai.label} not configured`}</span>
      {ready && ai.model && <span className="hidden max-w-[11rem] truncate font-normal opacity-70 xl:inline">{ai.model}</span>}
    </Link>
  );
}
