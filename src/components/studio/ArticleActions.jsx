import { useCallback, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Loader2, Eye, Pencil, FileText, Brain, Sparkles, RotateCcw, Calculator, History, Check, Save, Send, Undo2, MoreHorizontal, CloudUpload } from "lucide-react";
import { runStudioArticleAction, openArticleInEditor, publishArticle } from "../../lib/studioApi.js";
import { articleActions, cmsReady, actionOutcome, publishOutcome, editorOutcome, editorRoute, promptLink, detailLink } from "../../lib/studioArticlesModel.js";

const btn = "inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.04] px-3 py-1.5 text-xs font-semibold text-white/80 transition hover:bg-white/[0.08] disabled:cursor-not-allowed disabled:opacity-40";
export const MSG_TONES = { danger: "border-rose-500/30 bg-rose-500/10 text-rose-200", success: "border-emerald-500/30 bg-emerald-500/10 text-emerald-200", warning: "border-amber-500/30 bg-amber-500/10 text-amber-200", info: "border-sky-500/30 bg-sky-500/10 text-sky-200" };

const CONFIRMS = {
  regenerate: "Regenerate this article? A new AI version is generated from the approved prompt. Existing versions are kept, and any approval is revoked.",
  improve: "Improve this article with the AI optimizer? A new version is created only if it scores higher.",
};

/** Runs article actions with stale-project guards and honest outcomes. onDone(article) refreshes the caller's data. */
export function useArticleActions({ projectId, projectRef, onDone }) {
  const [busy, setBusy] = useState(null);
  const [message, setMessage] = useState(null);
  const busyRef = useRef(null);
  const navigate = useNavigate();

  const run = useCallback(async (key, article, extra = {}) => {
    if (busyRef.current || !article) return;
    if (CONFIRMS[key] && !window.confirm(CONFIRMS[key])) return;
    if (key === "publish" && !window.confirm(`Publish this article live on ${extra.siteUrl || "the connected WordPress site"}?`)) return;
    const pid = projectId;
    busyRef.current = `${article.id}:${key}`; setBusy(busyRef.current); setMessage(null);
    let outcome;
    try {
      if (key === "edit" || key === "review") outcome = editorOutcome(await openArticleInEditor(pid, article.id, { review: key === "review" }), null);
      else if (key === "wpDraft") outcome = publishOutcome(await publishArticle(pid, article.id, 'draft'), null, 'draft');
      else if (key === "publish") outcome = publishOutcome(await publishArticle(pid, article.id, 'publish'), null);
      else { const action = key === "saveDraft" ? "save-draft" : key; outcome = actionOutcome(action, await runStudioArticleAction(pid, article.id, action), null); }
    } catch (e) {
      if (key === "edit" || key === "review") outcome = editorOutcome(null, e);
      else if (key === "wpDraft") outcome = publishOutcome(null, e, 'draft');
      else if (key === "publish") outcome = publishOutcome(null, e);
      else outcome = actionOutcome(key === "saveDraft" ? "save-draft" : key, null, e);
    }
    busyRef.current = null;
    if (projectRef.current !== pid) return;
    setBusy(null); setMessage({ ...outcome, articleId: article.id });
    // The server hands back the in-app editor address: open it, so Edit Article lands in the semantic-writer editor with the article loaded.
    if ((key === "edit" || key === "review") && outcome.ok) { const route = editorRoute(outcome.url); if (route) navigate(route); }
    if (outcome.refresh !== false) onDone?.(article);
  }, [projectId, projectRef, onDone, navigate]);

  return { busy, message, run, clearMessage: () => setMessage(null) };
}

export function ActionMessage({ message }) {
  if (!message) return null;
  const href = message.url && /^https?:\/\//i.test(message.url) ? message.url : null;
  return (
    <div role="status" className={`rounded-xl border p-3 text-sm ${MSG_TONES[message.tone] || MSG_TONES.info}`}>
      {message.message}{href && <> <a href={href} target="_blank" rel="noopener noreferrer" className="underline">Open</a></>}
    </div>
  );
}

const ITEMS = [
  ["review", "Review & Post", Send], ["edit", "Edit Article", Pencil], ["viewPrompt", "View Prompt", FileText], ["viewSemantic", "View Semantic Analysis", Brain],
  ["improve", "Improve", Sparkles], ["regenerate", "Regenerate", RotateCcw], ["rescore", "Recalculate Score", Calculator], ["versions", "Version History", History],
  ["approve", "Approve", Check], ["unapprove", "Unapprove", Undo2], ["saveDraft", "Mark as draft (local only)", Save],
  ["wpDraft", "Save draft to WordPress", CloudUpload], ["publish", "Publish live", Send],
];

/**
 * variant "bar": inline buttons (detail page). variant "row": View link + Actions toggle (table rows; parent renders the bar in an expanded row).
 * `available` = server availableActions when known.
 */
export default function ArticleActions({ article, available = null, actions, variant = "bar", showUnapprove = false, open = false, onToggle, cms = null }) {
  const { busy, run } = actions;
  const busyHere = busy != null;
  const cmsConnected = cms == null ? null : cmsReady(cms);
  const { enabled, reasons } = articleActions(article, { busy: busyHere, available, cmsConnected });
  const hrefFor = (key) => (key === "viewPrompt" ? promptLink(article) : key === "viewSemantic" ? detailLink(article.id, "semantic") : key === "versions" ? detailLink(article.id, "versions") : null);
  const items = ITEMS.filter(([k]) => k !== "unapprove" || (showUnapprove && enabled.unapprove));

  const render = ([key, label, Icon]) => {
    const href = hrefFor(key);
    const isBusy = busy === `${article.id}:${key}`;
    const reason = reasons[key] || (!enabled[key] ? reasons.all : undefined);
    if (href !== null || ["viewPrompt", "viewSemantic", "versions"].includes(key)) {
      return enabled[key] && href
        ? <Link key={key} to={href} className={btn}><Icon className="h-3.5 w-3.5" />{label}</Link>
        : <button key={key} type="button" disabled className={btn} title={key === "viewPrompt" ? "This article has no linked topic" : undefined}><Icon className="h-3.5 w-3.5" />{label}</button>;
    }
    return (
      <button key={key} type="button" className={`${btn}${key === "review" ? " border-emerald-500/40 text-emerald-200" : key === "wpDraft" ? " border-sky-500/40 text-sky-200" : key === "publish" ? " border-rose-500/30 text-rose-200" : ""}`} disabled={!enabled[key]} title={reason} onClick={() => run(key, article, { siteUrl: cms?.siteUrl })}>
        {isBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Icon className="h-3.5 w-3.5" />}{label}
      </button>
    );
  };

  if (variant === "row") {
    return (
      <div className="flex items-center gap-1.5">
        <Link to={detailLink(article.id)} className={btn}><Eye className="h-3.5 w-3.5" />View Article</Link>
        <button type="button" className={btn} aria-expanded={!!open} onClick={onToggle}><MoreHorizontal className="h-3.5 w-3.5" />Actions</button>
      </div>
    );
  }
  return (
    <div className="flex flex-wrap gap-2">
      {items.map(render)}
      {reasons.all && <p className="w-full text-xs text-white/40">{reasons.all}</p>}
    </div>
  );
}
