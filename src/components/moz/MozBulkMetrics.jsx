import { useState } from "react";
import { Card } from "../gtmetrix/ui.jsx";
import { FetchButton, MozError, MozTable, SourceLine, inputClass, useMozQuery } from "./MozShared.jsx";

/** Moz DA / PA / Spam Score for a list of domains, using the normal sign-in. */
export default function MozBulkMetrics() {
  const [text, setText] = useState("");
  const targets = [...new Set(text.split(/[\s,]+/).map((v) => v.trim()).filter(Boolean))];
  const q = useMozQuery("competitors", "", targets.length && targets.length <= 20 ? { targets } : null);
  const rows = (q.result?.data?.results || []).map((r) => ({ target: r.target, ...r.metrics }));
  return (
    <Card title="Moz Domain Authority and Page Authority" subtitle="Moz's predictive scores (not Google ranking factors). Up to 20 domains; one Moz row each."
      action={<FetchButton loading={q.loading} disabled={!targets.length || targets.length > 20} onClick={q.fetchNow}>Get Moz scores ({targets.length} rows)</FetchButton>}>
      <div className="space-y-3">
        <textarea className={inputClass} rows={4} value={text} onChange={(e) => setText(e.target.value)} placeholder="Domains, one per line" aria-label="Domains for Moz scores" />
        {targets.length > 20 && <div className="app-alert app-alert-warning">Enter at most 20 domains.</div>}
        <MozError error={q.error} />
        {q.result && <MozTable fileName="moz-domain-authority.csv" rows={rows} columns={[{ key: "target", label: "Domain" }, { key: "domainAuthority", label: "DA" }, { key: "pageAuthority", label: "PA" }, { key: "spamScore", label: "Spam %" }, { key: "linkingDomains", label: "Linking domains" }]} />}
        {q.result?.data?.errors?.map((e) => <div key={e.target} className="app-alert app-alert-warning">{e.target}: {e.message}</div>)}
        <SourceLine result={q.result} onRefresh={q.refresh} loading={q.loading} />
      </div>
    </Card>
  );
}
