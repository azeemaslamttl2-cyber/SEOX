// One line saying which engine produced the results on screen (NLP libraries or the older path).
export default function EngineNote({ text }) {
  if (!text) return null;
  return <p className="text-[11px] text-slate-500" data-testid="engine-note">{text}</p>;
}
