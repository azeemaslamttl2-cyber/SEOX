import { useEffect, useState } from "react";
import { Loader2, Sparkles, SpellCheck } from "lucide-react";
import { CATEGORY_LABELS, locate, remaining, writingApi } from "../../lib/writingQuality.js";

const BUTTON = "rounded-lg border border-slate-200 bg-white px-2 py-1 text-[11px] font-semibold text-slate-700 hover:border-brand-500 disabled:opacity-40";
const SELECT = "rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs text-slate-700";

let languageList = null;
export function useLanguages() {
  const [list, setList] = useState(languageList || []);
  useEffect(() => {
    if (languageList) return;
    writingApi.health().then((h) => { if (h.languages?.length) { languageList = h.languages; setList(h.languages); } }).catch(() => {});
  }, []);
  return list;
}

export function LanguageSelect({ value, onChange }) {
  const list = useLanguages();
  return (
    <select className={SELECT} aria-label="Language" value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="auto">Detect language (long texts)</option>
      {!list.length && <option value="en-US">English (US)</option>}
      {list.map((l) => <option key={l.code} value={l.code}>{l.name}</option>)}
    </select>
  );
}

/** One colour per type, used for the labels here and the overview on the dashboard. */
export const TONES = {
  grammar: { chip: "bg-rose-50 text-rose-700", dot: "bg-rose-500" },
  spelling: { chip: "bg-amber-50 text-amber-700", dot: "bg-amber-500" },
  punctuation: { chip: "bg-sky-50 text-sky-700", dot: "bg-sky-500" },
  capitalization: { chip: "bg-violet-50 text-violet-700", dot: "bg-violet-500" },
  repetition: { chip: "bg-teal-50 text-teal-700", dot: "bg-teal-500" },
  style: { chip: "bg-emerald-50 text-emerald-700", dot: "bg-emerald-500" },
  structure: { chip: "bg-slate-100 text-slate-600", dot: "bg-slate-400" },
};

export function Finding({ issue, note, children }) {
  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center gap-2">
        <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide ${TONES[issue.category]?.chip || ""}`}>{CATEGORY_LABELS[issue.category]}</span>
        <span className="text-slate-500">{issue.message}</span>
        {note && <span className="ml-auto text-[10px] text-slate-400">{note}</span>}
      </div>
      <p className="text-[13px] leading-relaxed text-slate-800">
        …{issue.before.slice(-60)}<mark className="rounded bg-amber-100 px-1 font-semibold text-slate-900">{issue.original}</mark>{issue.after.slice(0, 60)}…
      </p>
      {children}
    </div>
  );
}

export function AiExplain({ issue }) {
  const [state, setState] = useState({ busy: false, text: "", error: "" });
  const ask = async () => {
    setState({ busy: true, text: "", error: "" });
    try {
      const reply = await writingApi.explain({ sentence: `${issue.before}${issue.original}${issue.after}`, findings: [issue] });
      setState({ busy: false, text: `${reply.text}\n\nAI suggestion (${reply.provider}). Check it before use.`, error: "" });
    } catch (e) {
      setState({ busy: false, text: "", error: e.message });
    }
  };
  return (
    <>
      <button type="button" className={BUTTON} onClick={ask} disabled={state.busy}>
        {state.busy ? <Loader2 className="inline h-3 w-3 animate-spin" /> : <Sparkles className="inline h-3 w-3" />} Explain with AI
      </button>
      {state.error && <p className="w-full text-red-600">{state.error}</p>}
      {state.text && <pre className="w-full whitespace-pre-wrap rounded-lg bg-slate-50 p-2 font-sans text-slate-700">{state.text}</pre>}
    </>
  );
}

/**
 * Grammar check for a draft (getText + onApply) or for one web page (url).
 * onApply(issue, replacement) changes the draft and returns false when the text is no longer there.
 */
export default function TextChecker({ getText, onApply, url, projectId = "" }) {
  const [language, setLanguage] = useState("en-US");
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => { setResult(null); setError(""); }, [url]);

  const check = async () => {
    setBusy(true);
    setError("");
    try {
      if (url) setResult(await writingApi.checkUrl({ url, language, projectId }));
      else {
        const text = getText();
        if (!text.trim()) throw new Error("Write or paste some text first.");
        setResult(await writingApi.check({ text, language, projectId }));
      }
    } catch (e) {
      setResult(null);
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const drop = (match) => setResult((r) => ({ ...r, issues: r.issues.filter((i) => !match(i)) }));

  const accept = (issue, replacement) => {
    const at = locate(getText(), issue);
    if (at < 0 || !onApply(issue, replacement)) {
      setError(`"${issue.original}" could not be changed automatically. Edit it by hand, or check again.`);
      return;
    }
    setError("");
    setResult((r) => ({ ...r, issues: remaining(r.issues, issue, at, replacement) }));
  };

  const addWord = async (issue) => {
    try {
      await writingApi.ignore(projectId, "word", issue.original);
      drop((i) => i.original.toLowerCase() === issue.original.toLowerCase());
    } catch (e) {
      setError(e.message);
    }
  };

  return (
    <section className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4 text-xs" aria-label="Grammar and writing check">
      <div className="flex flex-wrap items-center gap-2">
        <strong className="text-sm text-slate-900">Grammar &amp; writing</strong>
        <span className="flex-1" />
        <LanguageSelect value={language} onChange={setLanguage} />
        <button type="button" className="ui-button ui-button-primary" onClick={check} disabled={busy}>
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <SpellCheck className="h-4 w-4" />} {url ? "Check this page" : "Check text"}
        </button>
      </div>
      {error && <p className="text-red-600">{error}</p>}
      {result && (
        <>
          <p className="text-slate-500" aria-live="polite">
            {result.issues.length ? `${result.issues.length} suggestion${result.issues.length === 1 ? "" : "s"}` : "No problems found"} ({result.language}).
            {url ? " The website is not changed; fix these in your content system." : ""}
          </p>
          <ul className="max-h-96 space-y-3 overflow-y-auto">
            {result.issues.slice(0, 200).map((issue) => (
              <li key={`${issue.offset}-${issue.ruleId}`} className="border-t border-slate-100 pt-3">
                <Finding issue={issue}>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {issue.replacements.slice(0, 3).map((r) => (onApply
                      ? <button key={r} type="button" className={`${BUTTON} text-emerald-700`} onClick={() => accept(issue, r)}>Use “{r}”</button>
                      : <span key={r} className="rounded-lg bg-emerald-50 px-2 py-1 text-[11px] text-emerald-700">{r}</span>))}
                    <button type="button" className={BUTTON} onClick={() => drop((i) => i === issue)}>Ignore</button>
                    {projectId && issue.category === "spelling" && <button type="button" className={BUTTON} onClick={() => addWord(issue)}>Add to dictionary</button>}
                    <AiExplain issue={issue} />
                  </div>
                </Finding>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
