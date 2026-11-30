import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { ChevronLeft, ChevronRight, Loader2, CalendarClock, Sparkles, X } from "lucide-react";
import { useProjectSelection } from "../../context/CrawlContext.jsx";
import { fetchCalendar, rescheduleTopic, autoSchedule } from "../../lib/studioApi.js";
import {
  monthGrid, monthRange, shiftMonth, monthLabel, groupByDay, statusTone, statusLabel, validatePlannedDate,
  buildAutoScheduleRequest, calendarEmptyState, itemHref, eventLabel, todayIso,
} from "../../lib/studioCalendarModel.js";
import StudioChip from "../../components/studio/StudioChip.jsx";

const btn = "inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.04] px-3 py-1.5 text-xs font-semibold text-white/80 transition hover:bg-white/[0.08] disabled:cursor-not-allowed disabled:opacity-40";
const input = "rounded-lg border border-white/10 bg-white/[0.04] px-2.5 py-1.5 text-xs text-white placeholder:text-white/30 focus:border-sky-400/50 focus:outline-none";
const CARD = {
  success: "border-emerald-500/40 bg-emerald-500/10 text-emerald-200",
  info: "border-sky-500/40 bg-sky-500/10 text-sky-200",
  warning: "border-amber-500/40 bg-amber-500/10 text-amber-200",
  danger: "border-rose-500/40 bg-rose-500/10 text-rose-200",
  neutral: "border-white/10 bg-white/[0.05] text-white/70",
};
const EVENT_DOT = { generated: "bg-violet-400", reviewed: "bg-sky-400", published: "bg-emerald-400" };
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

export default function ContentCalendar() {
  const { project } = useProjectSelection();
  const projectId = project?.id || project?.project_id || "";
  const projectRef = useRef(projectId);
  projectRef.current = projectId;
  const seq = useRef(0);
  const today = todayIso();

  const now = new Date();
  const [cursor, setCursor] = useState({ year: now.getFullYear(), month: now.getMonth() + 1 });
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(null);
  const [actionError, setActionError] = useState(null);
  const [notice, setNotice] = useState(null);
  const [popover, setPopover] = useState(null); // { topic, date, force, needsForce, error }
  const [auto, setAuto] = useState({ startDate: today, perWeek: "3" });

  const range = useMemo(() => monthRange(cursor.year, cursor.month), [cursor]);
  const grid = useMemo(() => monthGrid(cursor.year, cursor.month, today), [cursor, today]);

  const load = useCallback(async () => {
    const mine = ++seq.current;
    if (!projectId) return;
    setLoading(true);
    setError(null);
    try {
      const next = await fetchCalendar(projectId, range.from, range.to);
      if (mine === seq.current) setData(next);
    } catch (e) {
      if (mine === seq.current) setError(e.message || "Could not load the calendar");
    } finally {
      if (mine === seq.current) setLoading(false);
    }
  }, [projectId, range]);

  useEffect(() => {
    load();
    return () => { seq.current += 1; };
  }, [load]);
  useEffect(() => { setData(null); setActionError(null); setNotice(null); setPopover(null); setBusy(null); }, [projectId]);

  const mutate = async (key, fn, onOk) => {
    const pid = projectId;
    setBusy(key); setActionError(null); setNotice(null);
    try {
      const res = await fn(pid);
      if (projectRef.current !== pid) return;
      onOk?.(res);
    } catch (e) {
      if (projectRef.current === pid) return e;
    } finally {
      if (projectRef.current === pid) setBusy(null);
    }
    return null;
  };

  const days = useMemo(() => groupByDay(data?.items, data?.events), [data]);
  const state = calendarEmptyState({ projectId, loading, error, data });

  const openPopover = (topic, current) => setPopover({ topic, date: current || today, force: false, needsForce: false, error: null });
  const savePopover = async (dateValue) => {
    if (!popover) return;
    if (dateValue !== null) {
      const msg = validatePlannedDate(popover.date, today);
      if (msg) { setPopover({ ...popover, error: msg }); return; }
    }
    const err = await mutate(`t${popover.topic.topicId}`, (pid) => rescheduleTopic(pid, popover.topic.topicId, dateValue, popover.force ? { force: true } : {}), () => {
      setPopover(null); setNotice(dateValue ? `"${popover.topic.name}" scheduled for ${dateValue}.` : `"${popover.topic.name}" unscheduled.`); load();
    });
    if (err) setPopover((p) => (p ? { ...p, error: err.errors?.join("; ") || err.message, needsForce: err.status === 409 && /force/i.test(err.message || "") } : p));
  };

  const runAuto = async () => {
    const req = buildAutoScheduleRequest(auto, today);
    if (!req.ok) { setActionError(req.errors.join(" ")); return; }
    const err = await mutate("auto", (pid) => autoSchedule(pid, req.body), (res) => {
      const n = res.assigned?.length || 0;
      const sk = res.skipped?.length ? ` ${res.skipped.length} skipped (duplicate/consolidation guard).` : "";
      const rem = res.remaining ? ` ${res.remaining} left unscheduled (limit).` : "";
      setNotice(n ? `${n} topic(s) scheduled.${sk}${rem}` : `Nothing to schedule.${sk}`); load();
    });
    if (err) setActionError(err.errors?.join("; ") || err.message || "Auto-schedule failed");
  };

  const Card = ({ item }) => (
    <div className={`rounded-md border px-1.5 py-1 text-[11px] leading-tight ${CARD[statusTone(item.article)]}`} title={`${item.name} - ${statusLabel(item.article)}`}>
      <Link to={itemHref(item)} className="block truncate font-semibold hover:underline">{item.name}</Link>
      <div className="mt-0.5 flex items-center justify-between gap-1 opacity-80">
        <span className="truncate">{item.kind === "main" ? "Main" : "Supporting"} · P{item.priority}</span>
        <button type="button" className="shrink-0 underline-offset-2 hover:underline" onClick={() => openPopover(item, item.plannedDate)}>Move</button>
      </div>
    </div>
  );

  return (
    <div className="mx-auto max-w-7xl space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-white">Content calendar</h1>
          <p className="text-sm text-white/50">Planned, generated, reviewed and published articles from your real topic and article records.</p>
        </div>
        <div className="flex items-center gap-2">
          <button type="button" className={btn} aria-label="Previous month" onClick={() => setCursor((c) => shiftMonth(c.year, c.month, -1))}><ChevronLeft size={14} /></button>
          <div className="min-w-[9rem] text-center text-sm font-semibold text-white">{monthLabel(cursor.year, cursor.month)}</div>
          <button type="button" className={btn} aria-label="Next month" onClick={() => setCursor((c) => shiftMonth(c.year, c.month, 1))}><ChevronRight size={14} /></button>
          <button type="button" className={btn} onClick={() => setCursor({ year: now.getFullYear(), month: now.getMonth() + 1 })}>Today</button>
          {loading && <Loader2 size={14} className="animate-spin text-white/50" />}
        </div>
      </div>

      {actionError && <div role="alert" className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-sm text-rose-200">{actionError}</div>}
      {notice && <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-sm text-emerald-200">{notice}</div>}

      {(state.kind === "no-project" || state.kind === "error" || (state.kind === "loading" && !data)) ? (
        <div className={`rounded-xl border p-8 text-center text-sm ${state.kind === "error" ? "border-rose-500/30 bg-rose-500/10 text-rose-200" : "border-white/10 bg-white/[0.03] text-white/60"}`}>
          {state.message}
          {state.kind === "error" && <div className="mt-3"><button type="button" className={btn} onClick={load}>Retry</button></div>}
        </div>
      ) : (
        <div className="grid gap-5 lg:grid-cols-[1fr_20rem]">
          <div className="space-y-3">
            {(state.kind === "no-topics" || state.kind === "nothing-scheduled") && (
              <div className="rounded-lg border border-white/10 bg-white/[0.03] px-3 py-2 text-sm text-white/60">{state.message}</div>
            )}
            <div className="overflow-hidden rounded-xl border border-white/10">
              <div className="grid grid-cols-7 border-b border-white/10 bg-white/[0.04] text-center text-[11px] font-semibold uppercase tracking-wide text-white/40">
                {WEEKDAYS.map((d) => <div key={d} className="py-1.5">{d}</div>)}
              </div>
              {grid.weeks.map((week) => (
                <div key={week[0].date} className="grid grid-cols-7">
                  {week.map((cell) => {
                    const entry = days[cell.date];
                    return (
                      <div key={cell.date} className={`min-h-[6.5rem] space-y-1 border-b border-r border-white/5 p-1.5 ${cell.inMonth ? "" : "bg-white/[0.015] opacity-60"} ${cell.isToday ? "ring-1 ring-inset ring-sky-400/70" : ""}`}>
                        <div className={`text-right text-[11px] ${cell.isToday ? "font-bold text-sky-300" : "text-white/40"}`}>{cell.day}</div>
                        {entry?.items.map((it) => <Card key={it.topicId} item={it} />)}
                        {entry?.events.map((ev, i) => (
                          <Link key={`${ev.type}-${ev.topicId}-${i}`} to={ev.articleId ? `/studio/articles/${ev.articleId}` : "/studio/topics"} title={ev.title ? `${eventLabel(ev.type)}: ${ev.title}` : eventLabel(ev.type)} className="flex items-center gap-1 truncate text-[10px] text-white/60 hover:text-white">
                            <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${EVENT_DOT[ev.type] || "bg-white/40"}`} /><span className="truncate">{eventLabel(ev.type)}{ev.title ? `: ${ev.title}` : ""}</span>
                          </Link>
                        ))}
                      </div>
                    );
                  })}
                </div>
              ))}
            </div>
            <div className="flex flex-wrap gap-2 text-[11px] text-white/50">
              <StudioChip tone="neutral">No article / in progress</StudioChip><StudioChip tone="warning">Needs review / draft</StudioChip>
              <StudioChip tone="info">Ready to publish</StudioChip><StudioChip tone="success">Published</StudioChip><StudioChip tone="danger">Failed</StudioChip>
            </div>
          </div>

          <aside className="space-y-4">
            <section className="rounded-xl border border-white/10 bg-white/[0.03] p-3">
              <h2 className="flex items-center gap-1.5 text-sm font-semibold text-white"><Sparkles size={14} /> Auto-schedule</h2>
              <p className="mt-1 text-xs text-white/50">Assigns dates to approved, unscheduled topics (highest priority first, parents before children). Existing dates are never changed.</p>
              <div className="mt-2 flex flex-wrap items-end gap-2">
                <label className="text-[11px] text-white/50">Start<input type="date" className={`${input} mt-0.5 block`} value={auto.startDate} onChange={(e) => setAuto({ ...auto, startDate: e.target.value })} /></label>
                <label className="text-[11px] text-white/50">Per week<input type="number" min="1" max="14" className={`${input} mt-0.5 block w-16`} value={auto.perWeek} onChange={(e) => setAuto({ ...auto, perWeek: e.target.value })} /></label>
                <button type="button" className={btn} disabled={busy === "auto" || !data?.unscheduled?.length} onClick={runAuto}>{busy === "auto" ? "Scheduling..." : "Auto-schedule"}</button>
              </div>
            </section>

            <section className="rounded-xl border border-white/10 bg-white/[0.03] p-3">
              <h2 className="text-sm font-semibold text-white">Unscheduled topics ({data?.unscheduled?.length || 0})</h2>
              {!data?.unscheduled?.length ? (
                <p className="mt-2 text-xs text-white/50">No approved topics are waiting for a date.</p>
              ) : (
                <ul className="mt-2 max-h-[28rem] space-y-1.5 overflow-y-auto">
                  {data.unscheduled.map((t) => (
                    <li key={t.topicId} className="flex items-center justify-between gap-2 rounded-lg border border-white/10 px-2 py-1.5">
                      <div className="min-w-0">
                        <div className="truncate text-xs font-semibold text-white/90">{t.name}</div>
                        <div className="truncate text-[11px] text-white/40">{t.kind === "main" ? "Main" : "Supporting"} · P{t.priority}{t.primaryKeyword ? ` · ${t.primaryKeyword}` : ""}</div>
                      </div>
                      <button type="button" className={btn} onClick={() => openPopover(t, null)}><CalendarClock size={12} /> Schedule</button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </aside>
        </div>
      )}

      {popover && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/50 p-4" role="dialog" aria-label="Schedule topic">
          <div className="w-full max-w-sm space-y-3 rounded-xl border border-white/10 bg-[#11151c] p-4">
            <div className="flex items-start justify-between gap-2">
              <div><div className="text-sm font-semibold text-white">{popover.topic.plannedDate ? "Reschedule" : "Schedule"}</div><div className="text-xs text-white/50">{popover.topic.name}</div></div>
              <button type="button" aria-label="Close" className="text-white/50 hover:text-white" onClick={() => setPopover(null)}><X size={14} /></button>
            </div>
            <input type="date" className={`${input} w-full`} value={popover.date} onChange={(e) => setPopover({ ...popover, date: e.target.value, error: null })} />
            {popover.needsForce && (
              <label className="flex items-center gap-2 text-xs text-amber-200"><input type="checkbox" checked={popover.force} onChange={(e) => setPopover({ ...popover, force: e.target.checked })} /> Schedule anyway (may duplicate existing content)</label>
            )}
            {popover.error && <div role="alert" className="text-xs text-rose-300">{popover.error}</div>}
            <div className="flex justify-between gap-2">
              <button type="button" className={btn} disabled={!popover.topic.plannedDate || busy != null} onClick={() => savePopover(null)}>Unschedule</button>
              <div className="flex gap-2">
                <button type="button" className={btn} onClick={() => setPopover(null)}>Cancel</button>
                <button type="button" className={btn} disabled={busy != null || (popover.needsForce && !popover.force)} onClick={() => savePopover(popover.date)}>{busy ? "Saving..." : "Save"}</button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
