import { useEffect, useMemo, useState } from "react";
import { Layers, Plus, Trash2, X, Bookmark, FolderPlus } from "lucide-react";
import {
  SEGMENT_FIELDS, changeField, countMatching, describeSegment, emptySegment, fieldDef, isSegmentActive, makeGroup, makeRule,
} from "../../lib/segmentFilter.js";

const LOGIC = [["and", "All rules", "AND"], ["or", "Any rule", "OR"]];

function Logic({ value, onChange, label }) {
  return (
    <div className="segment-seg" role="group" aria-label={label}>
      {LOGIC.map(([key, , short]) => (
        <button key={key} type="button" className={`segment-seg-btn${value === key ? " is-active" : ""}`} aria-pressed={value === key} onClick={() => onChange(key)}>
          {short}
        </button>
      ))}
    </div>
  );
}

function RuleRow({ rule, onChange, onRemove, canRemove }) {
  const def = fieldDef(rule.field);
  const needsValue = !["exists", "not-exists"].includes(rule.operator);
  return (
    <div className="segment-rule">
      <select className="segment-select segment-col-field" aria-label="Field" value={rule.field} onChange={(e) => onChange(changeField(rule, e.target.value))}>
        {SEGMENT_FIELDS.map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}
      </select>
      <select className="segment-select segment-col-op" aria-label="Condition" value={rule.operator} onChange={(e) => onChange({ ...rule, operator: e.target.value })}>
        {def.operators.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select>
      {def.kind === "choice" ? (
        <select className="segment-select segment-col-value" aria-label="Value" value={rule.value} onChange={(e) => onChange({ ...rule, value: e.target.value })}>
          {def.choices.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
      ) : (
        <input
          className="segment-select segment-col-value"
          aria-label="Value"
          type={def.kind === "number" ? "number" : "text"}
          value={needsValue ? rule.value : ""}
          disabled={!needsValue}
          placeholder={needsValue ? def.placeholder || "Value" : "No value needed"}
          onChange={(e) => onChange({ ...rule, value: e.target.value })}
        />
      )}
      <button type="button" className="segment-rule-remove" aria-label="Remove this rule" onClick={onRemove} disabled={!canRemove}>
        <Trash2 />
      </button>
    </div>
  );
}

export default function SegmentModal({ rows, applied, saved, onApply, onClear, onSave, onDeleteSaved, onClose }) {
  const [draft, setDraft] = useState(() => applied || emptySegment());
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState("");

  useEffect(() => {
    const onKey = (event) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const active = isSegmentActive(draft);
  const matches = useMemo(() => countMatching(rows, draft), [rows, draft]);
  const dirty = JSON.stringify(draft) !== JSON.stringify(applied || emptySegment());
  const canApply = active ? dirty : Boolean(applied);

  const setItem = (id, next) => setDraft((d) => ({
    ...d,
    rules: d.rules.map((item) => (item.id === id ? (typeof next === "function" ? next(item) : next) : item)),
  }));
  const removeItem = (id) => setDraft((d) => ({ ...d, rules: d.rules.filter((item) => item.id !== id) }));

  const apply = () => { onApply(draft); onClose(); };
  const reset = () => { setDraft(emptySegment()); if (applied) onClear(); };
  const submitSave = (event) => {
    event.preventDefault();
    if (!active || !name.trim()) return;
    onSave(name, draft);
    setName("");
    setNaming(false);
  };

  return (
    <div className="segment-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="segment-panel" role="dialog" aria-modal="true" aria-label="Segment filter">
        <header className="segment-head">
          <span className="segment-head-icon" aria-hidden="true"><Layers /></span>
          <div className="segment-head-copy">
            <h2>Segment filter</h2>
            <p>Narrow every crawl view to the pages that match these rules.</p>
          </div>
          <button type="button" onClick={onClose} className="segment-close" aria-label="Close"><X /></button>
        </header>

        <div className="segment-body">
          {saved.length > 0 && (
            <div className="segment-saved" aria-label="Saved segments">
              <span className="segment-field-label">Saved</span>
              {saved.map((item) => (
                <span key={item.id} className="segment-chip">
                  <button type="button" className="segment-chip-main" title={describeSegment(item.segment)} onClick={() => setDraft(item.segment)}>
                    <Bookmark />{item.name}
                  </button>
                  <button type="button" className="segment-chip-x" aria-label={`Delete saved segment ${item.name}`} onClick={() => onDeleteSaved(item.id)}><X /></button>
                </span>
              ))}
            </div>
          )}

          <div className="segment-match">
            <span>Show pages that match</span>
            <Logic value={draft.logic} onChange={(logic) => setDraft((d) => ({ ...d, logic }))} label="Combine rules with" />
            <span>of these rules</span>
          </div>

          <div className="segment-list">
            {draft.rules.length === 0 && <p className="segment-empty">No rules yet. Add a rule to start filtering.</p>}
            {draft.rules.map((item) => (item.group ? (
              <div key={item.id} className="segment-group">
                <div className="segment-group-head">
                  <span className="segment-field-label">Group</span>
                  <span className="segment-group-text">match</span>
                  <Logic value={item.logic} onChange={(logic) => setItem(item.id, (g) => ({ ...g, logic }))} label="Combine group rules with" />
                  <button type="button" className="segment-link is-end" onClick={() => removeItem(item.id)}><Trash2 />Remove group</button>
                </div>
                {item.rules.map((rule) => (
                  <RuleRow
                    key={rule.id}
                    rule={rule}
                    canRemove={item.rules.length > 1}
                    onChange={(next) => setItem(item.id, (g) => ({ ...g, rules: g.rules.map((r) => (r.id === rule.id ? next : r)) }))}
                    onRemove={() => setItem(item.id, (g) => ({ ...g, rules: g.rules.filter((r) => r.id !== rule.id) }))}
                  />
                ))}
                <button type="button" className="segment-btn" onClick={() => setItem(item.id, (g) => ({ ...g, rules: [...g.rules, makeRule()] }))}>
                  <Plus />Rule in group
                </button>
              </div>
            ) : (
              <RuleRow key={item.id} rule={item} canRemove onChange={(next) => setItem(item.id, next)} onRemove={() => removeItem(item.id)} />
            )))}
          </div>

          <div className="segment-add">
            <button type="button" className="segment-btn" onClick={() => setDraft((d) => ({ ...d, rules: [...d.rules, makeRule()] }))}>
              <Plus />Rule
            </button>
            <button type="button" className="segment-btn" onClick={() => setDraft((d) => ({ ...d, rules: [...d.rules, makeGroup()] }))}>
              <FolderPlus />Group
            </button>
          </div>
        </div>

        <footer className="segment-foot">
          <button type="button" className="segment-btn is-primary" disabled={!canApply} onClick={apply}>
            {active || !applied ? "Apply" : "Clear segment"}
          </button>
          <span className="segment-count" aria-live="polite">
            <strong>{matches.toLocaleString()}</strong> of {rows.length.toLocaleString()} pages match
          </span>
          <button type="button" className="segment-link" onClick={reset} disabled={!active && !applied}>Reset</button>
          {naming ? (
            <form className="segment-save is-end" onSubmit={submitSave}>
              <input className="segment-select" autoFocus maxLength={60} placeholder="Segment name" aria-label="Segment name" value={name} onChange={(e) => setName(e.target.value)} />
              <button type="submit" className="segment-btn" disabled={!name.trim()}>Save</button>
              <button type="button" className="segment-link" onClick={() => { setNaming(false); setName(""); }}>Cancel</button>
            </form>
          ) : (
            <button type="button" className="segment-link is-end" disabled={!active} onClick={() => setNaming(true)}>
              <Plus />Save segment
            </button>
          )}
        </footer>
      </div>
    </div>
  );
}
