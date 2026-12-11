// Controls shared by the Auditor result tables: the advanced filter, the result tabs and the Columns menu.
import { useState } from "react";
import { ChevronDown, Columns3, Plus, X } from "lucide-react";
import { activeRules } from "../../lib/auditorAdvancedFilter.js";

const OPERATORS = [
  { key: "exists", label: "Exists", needsValue: false },
  { key: "not-exists", label: "Does not exist", needsValue: false },
  { key: "contains", label: "Contains", needsValue: true },
  { key: "not-contains", label: "Does not contain", needsValue: true },
  { key: "equals", label: "Equals", needsValue: true },
  { key: "not-equals", label: "Does not equal", needsValue: true },
  { key: "greater-than", label: "Greater than", needsValue: true },
  { key: "less-than", label: "Less than", needsValue: true },
];

/** State of one advanced filter: `rules` is what the form shows, `applied` what filters the table. */
export function useAdvancedFilter(firstField) {
  const blank = { field: firstField, operator: "exists", value: "" };
  const [open, setOpen] = useState(false);
  const [logic, setLogic] = useState("and");
  const [rules, setRules] = useState([blank]);
  const [applied, setApplied] = useState({ rules: [], logic: "and" });
  return {
    open, setOpen, logic, setLogic, rules, setRules, applied, blank,
    apply: () => setApplied({ rules: activeRules(rules), logic }),
    reset: () => { setRules([blank]); setLogic("and"); setApplied({ rules: [], logic: "and" }); },
  };
}

export function AdvancedFilterToggle({ filter, className = "" }) {
  return (
    <button
      type="button"
      onClick={() => filter.setOpen((open) => !open)}
      aria-expanded={filter.open}
      className={`flex h-9 items-center gap-1 rounded-md border px-3 text-xs font-semibold ${
        filter.open ? "border-brand-500/40 bg-brand-500/20 text-brand-100" : "border-white/10 bg-white/[0.04] text-white/80 hover:bg-white/[0.08]"
      } ${className}`}
    >
      Advanced filter{filter.applied.rules.length ? ` (${filter.applied.rules.length})` : ""}
      <ChevronDown className={`h-3 w-3 transition ${filter.open ? "rotate-180" : ""}`} />
    </button>
  );
}

export function AdvancedFilterForm({ filter, fields, resultCount, onApply }) {
  const { rules, setRules, logic, setLogic, blank } = filter;
  const update = (index, patch) => setRules((current) => current.map((rule, i) => (i === index ? { ...rule, ...patch } : rule)));
  const remove = (index) => setRules((current) => (current.length > 1 ? current.filter((_, i) => i !== index) : [blank]));
  const incomplete = activeRules(rules).length < rules.length;
  const apply = () => { filter.apply(); onApply?.(); };
  return (
    <form className="advf" onSubmit={(event) => { event.preventDefault(); if (!incomplete) apply(); }}>
      <div className="advf-body">
        <div className="advf-row">
          <span className="advf-label">Match</span>
          <div className="ctool-seg advf-seg">
            {["and", "or"].map((key) => (
              <button type="button" key={key} onClick={() => setLogic(key)} aria-pressed={logic === key} className={`ui-button ctool-seg-btn ${logic === key ? "active" : ""}`}>
                {key.toUpperCase()}
              </button>
            ))}
          </div>
          <span className="text-xs text-white/40">{logic === "and" ? "Every rule must match" : "Any rule may match"}</span>
        </div>
        {rules.map((rule, index) => (
          <div className="advf-row advf-rule" key={index}>
            <select value={rule.field} onChange={(event) => update(index, { field: event.target.value })} className="schema-input advf-field advf-field-lg" aria-label={`Rule ${index + 1} field`}>
              {fields.map((field) => <option key={field.key} value={field.key}>{field.label}</option>)}
            </select>
            <select value={rule.operator} onChange={(event) => update(index, { operator: event.target.value })} className="schema-input advf-field" aria-label={`Rule ${index + 1} condition`}>
              {OPERATORS.map((item) => <option key={item.key} value={item.key}>{item.label}</option>)}
            </select>
            {OPERATORS.find((item) => item.key === rule.operator)?.needsValue && (
              <input value={rule.value} onChange={(event) => update(index, { value: event.target.value })} placeholder="Value" className="schema-input advf-field" aria-label={`Rule ${index + 1} value`} />
            )}
            <button type="button" onClick={() => remove(index)} className="ui-button schema-remove advf-remove" aria-label={`Remove rule ${index + 1}`}>
              <X className="h-4 w-4" />
            </button>
          </div>
        ))}
        <div className="advf-row advf-addrow">
          <button type="button" onClick={() => setRules((current) => [...current, { ...blank, operator: "contains" }])} className="ui-button ctool-tool-btn advf-add">
            <Plus className="h-3.5 w-3.5" /> Rule
          </button>
        </div>
      </div>
      <div className="advf-foot">
        <button type="button" onClick={apply} disabled={incomplete} className="ui-button ui-button-primary advf-apply">Apply</button>
        <span className="advf-count">{incomplete ? "Enter a value to apply this rule" : `${Number(resultCount || 0).toLocaleString()} results matching`}</span>
        <button type="button" onClick={filter.reset} className="schema-addlink">Reset</button>
      </div>
    </form>
  );
}

// "Lost" needs a comparison with an earlier crawl, which is not kept: the tabs say so instead of showing 0.
export function ResultTabs({ view, onView, count }) {
  const tabs = [
    { key: "all", label: "All filter results", count: Number(count || 0).toLocaleString() },
    { key: "lostFilter", label: "Lost from filter results", count: "–" },
    { key: "lost", label: "Lost", count: "–" },
  ];
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {tabs.map((tab) => {
        const active = view === tab.key;
        return (
          <button
            type="button"
            key={tab.key}
            onClick={() => onView(tab.key)}
            aria-pressed={active}
            className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold ${active ? "bg-brand-500/15 text-brand-200 ring-1 ring-inset ring-brand-500/30" : "bg-white/[0.04] text-white/55 hover:bg-white/[0.08]"}`}
          >
            {tab.label}
            <span className={`pe-result-count rounded px-1.5 py-0.5 text-[10px] ${active ? "bg-brand-500/30 text-brand-100" : "bg-white/5"}`}>{tab.count}</span>
          </button>
        );
      })}
    </div>
  );
}

export function LostNotice() {
  return (
    <div className="px-4 py-14 text-center" role="status">
      <p className="text-sm font-semibold text-white/60">Lost results are not available yet</p>
      <p className="mt-1 text-xs text-white/40">Finding lost items means comparing with an earlier crawl, and earlier crawls are not kept.</p>
    </div>
  );
}

/** `columns` are the headers of the table in order; `hidden` holds the 0-based positions switched off. */
export function ColumnsMenu({ columns, hidden, onChange, keep }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        className="flex items-center gap-1 rounded-md border border-white/10 bg-white/[0.04] px-2.5 py-1.5 text-white/80 hover:bg-white/[0.08]"
      >
        <Columns3 className="h-3.5 w-3.5" /> Columns{hidden.length ? ` (${columns.length - hidden.length})` : ""}
      </button>
      {open && (
        <div className="pe-menu pe-menu-right" role="group" aria-label="Show columns">
          {columns.map((label, position) => (label && position !== keep ? (
            <label key={label + position} className="pe-menu-item flex cursor-pointer items-center gap-2" style={{ justifyContent: "flex-start" }}>
              <input
                type="checkbox"
                checked={!hidden.includes(position)}
                onChange={() => onChange(hidden.includes(position) ? hidden.filter((p) => p !== position) : [...hidden, position])}
              />
              {label}
            </label>
          ) : null))}
        </div>
      )}
    </div>
  );
}

export function HiddenColumns({ table, hidden }) {
  if (!hidden.length) return null;
  return <style>{hidden.map((p) => `.${table} th:nth-child(${p + 1}), .${table} td:nth-child(${p + 1}):not([colspan]) { display: none; }`).join("\n")}</style>;
}
