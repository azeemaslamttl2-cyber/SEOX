import { useCallback, useEffect, useRef, useState } from "react";
import { CheckCircle2, CloudUpload, Loader2, Send, TriangleAlert } from "lucide-react";
import { fetchCmsConnection, fetchStudioArticle, publishArticle, pullFromEditor, runStudioArticleAction } from "../../lib/studioApi.js";
import { cmsReady, nextPublishStep, publishOutcome } from "../../lib/studioArticlesModel.js";

const MAX_STEPS = 4; // pull -> (approve) -> publish needs at most one approve in between

const TONES = {
  success: "border-emerald-500/30 bg-emerald-500/10 text-emerald-200",
  warning: "border-amber-500/30 bg-amber-500/10 text-amber-200",
  danger: "border-rose-500/30 bg-rose-500/10 text-rose-200",
  info: "border-sky-500/30 bg-sky-500/10 text-sky-200",
};

/**
 * Last step of the Semantic Writer editor for an article that came from the AI Content Studio:
 * posts the article to the connected website (WordPress) as a draft or live. Nothing is posted until a button is pressed.
 * The editor's current text is saved back to the Studio first, so the post is exactly what was reviewed here.
 */
export default function StudioPublishPanel({ projectId, articleId }) {
  const [cms, setCms] = useState(undefined); // undefined = loading, null = unknown/failed, object = connection
  const [busy, setBusy] = useState(null);
  const [message, setMessage] = useState(null);
  const busyRef = useRef(null);
  const aliveRef = useRef(true);

  useEffect(() => {
    aliveRef.current = true;
    const ctrl = new AbortController();
    fetchCmsConnection(projectId, { signal: ctrl.signal })
      .then((r) => { if (aliveRef.current) setCms(r?.connection || { connected: false }); })
      .catch(() => { if (aliveRef.current) setCms(null); });
    return () => { aliveRef.current = false; ctrl.abort(); };
  }, [projectId]);

  const connected = cms === undefined || cms === null ? null : cmsReady(cms);
  const site = cms && cms.siteUrl ? String(cms.siteUrl) : "your website";

  const post = useCallback(async (mode) => {
    if (busyRef.current) return;
    if (mode === "live" && !window.confirm(`Publish this article live on ${site}?`)) return;
    busyRef.current = mode;
    setBusy(mode);
    setMessage(null);
    let outcome = { ok: false, tone: "danger", message: "Could not post the article." };
    try {
      await pullFromEditor(projectId, articleId); // save what was reviewed here (no-op when nothing changed)
      for (let i = 0; i < MAX_STEPS; i += 1) {
        const detail = await fetchStudioArticle(projectId, articleId);
        const plan = nextPublishStep({ status: detail?.article?.status, mode });
        if (!plan.step) { outcome = { ok: false, tone: "warning", message: plan.reason }; break; }
        if (plan.step === "approve") { await runStudioArticleAction(projectId, articleId, "approve"); continue; }
        const res = await publishArticle(projectId, articleId, plan.step === "publish" ? "publish" : "draft");
        outcome = publishOutcome(res, null, plan.step === "publish" ? "publish" : "draft");
        break;
      }
    } catch (e) {
      outcome = publishOutcome(null, e, mode === "live" ? "publish" : "draft");
    }
    busyRef.current = null;
    if (!aliveRef.current) return;
    setBusy(null);
    setMessage(outcome);
  }, [projectId, articleId, site]);

  const disabled = !!busy || connected !== true;
  const reason = connected === false ? "Connect WordPress in Studio settings first." : connected === null ? "Checking the website connection..." : null;
  const btn = "inline-flex items-center gap-2 rounded-lg border px-4 py-2 text-sm font-semibold transition disabled:cursor-not-allowed disabled:opacity-40";

  return (
    <section aria-label="Post to your website" className="mt-6 rounded-2xl border border-white/10 bg-white/[0.03] p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-bold text-white">Post to your website</h3>
          <p className="mt-0.5 text-xs text-white/50">
            {connected === true ? <span className="inline-flex items-center gap-1 text-emerald-300"><CheckCircle2 className="h-3.5 w-3.5" /> Connected: {site}</span> : reason}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={`${btn} border-sky-500/40 bg-sky-500/10 text-sky-100 hover:bg-sky-500/20`} disabled={disabled} title={reason || "Saves the article to WordPress as a draft (not live)"} onClick={() => post("draft")}>
            {busy === "draft" ? <Loader2 className="h-4 w-4 animate-spin" /> : <CloudUpload className="h-4 w-4" />} Save as WordPress draft
          </button>
          <button type="button" className={`${btn} border-rose-500/40 bg-rose-500/10 text-rose-100 hover:bg-rose-500/20`} disabled={disabled} title={reason || "Publishes the article live after you confirm"} onClick={() => post("live")}>
            {busy === "live" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />} Publish live
          </button>
        </div>
      </div>
      <p className="mt-3 text-xs text-white/40">Your edits in this editor are saved to the Studio first, then posted. Nothing is posted until you press a button.</p>
      {message && (
        <div role="status" className={`mt-3 flex items-start gap-2 rounded-xl border p-3 text-sm ${TONES[message.tone] || TONES.info}`}>
          {message.ok ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" /> : <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" />}
          <span className="min-w-0 break-words">{message.message}</span>
        </div>
      )}
    </section>
  );
}
