import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Link, useNavigate } from "react-router-dom";
import { Copy, ExternalLink, HelpCircle, Lightbulb, MoreVertical } from "lucide-react";
import { getIssueGuidance } from "../../lib/issueGuidance.js";
import SeverityIcon from "./SeverityIcon.jsx";
import Sparkline from "./Sparkline.jsx";

function ChangeCell({ value }) {
  if (value === undefined || value === null || value === 0)
    return <span className="text-white/30">0</span>;
  const pos = value > 0;
  return (
    <span
      className={`tabular-nums font-semibold ${pos ? "text-rose-400" : "text-emerald-400"}`}
    >
      {pos ? value : Math.abs(value)}{" "}
      <span className="text-[10px]">{pos ? "▲" : "▼"}</span>
    </span>
  );
}

function ColoredCell({ value, color = "white" }) {
  if (value === undefined || value === null || value === 0)
    return <span className="text-white/30">0</span>;
  const cls = {
    red: "text-rose-400",
    green: "text-emerald-400",
    white: "text-white",
  }[color];
  return <span className={`font-semibold tabular-nums ${cls}`}>{value}</span>;
}

// Popover anchored to a button. Rendered in a portal with fixed positioning
// because the table sits in an overflow-x-auto wrapper that would clip it.
function AnchoredPopover({ anchor, onClose, width = 320, children }) {
  const ref = useRef(null);
  const rect = anchor.getBoundingClientRect();
  const left = Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8));
  const flipUp = rect.bottom + 260 > window.innerHeight && rect.top > 260;
  const style = { position: "fixed", left, width, zIndex: 60 };
  if (flipUp) style.bottom = window.innerHeight - rect.top + 6;
  else style.top = rect.bottom + 6;

  useEffect(() => {
    const onDown = (e) => {
      if (!ref.current?.contains(e.target) && !anchor.contains(e.target)) onClose();
    };
    const onKey = (e) => e.key === "Escape" && onClose();
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    window.addEventListener("scroll", onClose, true);
    window.addEventListener("resize", onClose);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", onClose, true);
      window.removeEventListener("resize", onClose);
    };
  }, [anchor, onClose]);

  return createPortal(
    <div
      ref={ref}
      style={style}
      className="rounded-lg border border-white/10 bg-ink-950 p-3 text-left text-xs leading-relaxed text-white/70 shadow-2xl shadow-black/40"
    >
      {children}
    </div>,
    document.body
  );
}

function RowActions({ row }) {
  const [open, setOpen] = useState(null); // "help" | "menu" | null
  const helpRef = useRef(null);
  const menuRef = useRef(null);
  const navigate = useNavigate();
  const [copied, setCopied] = useState(false);
  const close = () => setOpen(null);
  const guidance = open === "help" ? getIssueGuidance(row) : null;
  const detailPath = row.slug ? `/auditor/issues/${row.slug}` : null;

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(`${window.location.origin}${detailPath}`);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard unavailable - ignore */
    }
    close();
  };

  const itemCls =
    "flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left text-xs text-white/75 hover:bg-white/[0.06] hover:text-white";

  return (
    <>
      <td className="py-2.5 text-right">
        <button
          type="button"
          ref={helpRef}
          onClick={() => setOpen(open === "help" ? null : "help")}
          aria-label={`Why and how to fix: ${row.title}`}
          aria-expanded={open === "help"}
          className="rounded p-1 text-white/30 transition-colors hover:bg-white/5 hover:text-white/70"
        >
          <HelpCircle className="h-4 w-4" />
        </button>
        {open === "help" && helpRef.current && (
          <AnchoredPopover anchor={helpRef.current} onClose={close} width={340}>
            <span className="block text-[11px] font-semibold uppercase tracking-wide text-brand-200">
              Why it matters
            </span>
            <span className="mt-1 block">{guidance.why}</span>
            <span className="mt-3 block text-[11px] font-semibold uppercase tracking-wide text-brand-200">
              How to fix
            </span>
            <span className="mt-1 block">{guidance.how}</span>
          </AnchoredPopover>
        )}
      </td>
      <td className="py-2.5 text-right">
        <button
          type="button"
          ref={menuRef}
          onClick={() => setOpen(open === "menu" ? null : "menu")}
          aria-label={`More actions for ${row.title}`}
          aria-haspopup="menu"
          aria-expanded={open === "menu"}
          className="rounded p-1 text-white/40 transition-colors hover:bg-white/5 hover:text-white"
        >
          <MoreVertical className="h-4 w-4" />
        </button>
        {open === "menu" && menuRef.current && (
          <AnchoredPopover anchor={menuRef.current} onClose={close} width={210}>
            <div role="menu" className="-m-1.5 flex flex-col">
              {detailPath && (
                <button
                  role="menuitem"
                  className={itemCls}
                  onClick={() => {
                    close();
                    navigate(detailPath);
                  }}
                >
                  <ExternalLink className="h-3.5 w-3.5" /> View affected URLs
                </button>
              )}
              <button role="menuitem" className={itemCls} onClick={() => setOpen("help")}>
                <Lightbulb className="h-3.5 w-3.5" /> Why and how to fix
              </button>
              {detailPath && (
                <button role="menuitem" className={itemCls} onClick={copyLink}>
                  <Copy className="h-3.5 w-3.5" /> {copied ? "Copied" : "Copy issue link"}
                </button>
              )}
            </div>
          </AnchoredPopover>
        )}
      </td>
    </>
  );
}

export default function IssueTable({ rows, sparkColor }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[760px] text-sm">
        <thead>
          <tr className="border-b border-white/10 text-left text-xs uppercase tracking-wider text-white/40">
            <th className="px-4 py-3 font-medium">Issue</th>
            <th className="px-3 py-3 text-right font-medium">Crawled</th>
            <th className="px-3 py-3 text-right font-medium">Change</th>
            <th className="px-3 py-3 text-right font-medium">Added</th>
            <th className="px-3 py-3 text-right font-medium">New</th>
            <th className="px-3 py-3 text-right font-medium">Removed</th>
            <th className="px-3 py-3 text-right font-medium">Missing</th>
            <th className="px-3 py-3 text-right font-medium">Trend</th>
            <th className="w-8 py-3" />
            <th className="w-8 py-3" />
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => {
            const inner = (
              <span className="flex items-center gap-2">
                <SeverityIcon severity={r.severity} fixable={r.fixable} />
                <span
                  className={`truncate ${
                    r.severity === "error"
                      ? "text-white"
                      : r.severity === "warning"
                      ? "text-white"
                      : "text-white/85"
                  } ${r.crawled > 0 ? "" : "text-white/40"}`}
                >
                  {r.title}
                </span>
                {r.isNew && (
                  <span className="rounded bg-amber-500/20 px-1.5 py-[1px] text-[10px] font-bold uppercase tracking-wider text-amber-300">
                    New
                  </span>
                )}
              </span>
            );
            return (
              <tr
                key={i}
                className="group border-b border-white/[0.05] transition-colors hover:bg-white/[0.025]"
              >
                <td className="max-w-[340px] px-4 py-2.5">
                  {r.slug ? (
                    <Link
                      to={`/auditor/issues/${r.slug}`}
                      className="hover:underline"
                    >
                      {inner}
                    </Link>
                  ) : (
                    inner
                  )}
                </td>
                <td className="px-3 py-2.5 text-right">
                  <ColoredCell value={r.crawled} />
                </td>
                <td className="px-3 py-2.5 text-right">
                  <ChangeCell value={r.change} />
                </td>
                <td className="px-3 py-2.5 text-right">
                  <ColoredCell value={r.added} color="red" />
                </td>
                <td className="px-3 py-2.5 text-right">
                  <ColoredCell value={r.new} color="red" />
                </td>
                <td className="px-3 py-2.5 text-right">
                  <ColoredCell value={r.removed} color="green" />
                </td>
                <td className="px-3 py-2.5 text-right">
                  <ColoredCell value={r.missing} color="green" />
                </td>
                <td className="px-3 py-2.5 text-right">
                  <div className="flex justify-end">
                    <Sparkline values={r.spark} color={sparkColor || "#df3c27"} />
                  </div>
                </td>
                <RowActions row={r} />
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
