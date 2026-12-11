import { useSearchParams } from "react-router-dom";
import BacklinksAudit from "./BacklinksAudit.jsx";
import MozWorkspace from "../../components/moz/MozWorkspace.jsx";

/** Backlinks: the uploaded-file audit as it was, and a second view with live Moz data (`?view=moz`). */
export default function BacklinksPage() {
  const [params, setParams] = useSearchParams();
  const moz = params.get("view") === "moz";
  return (
    <div className="space-y-4">
      <div className="admin-tabs">
        <button type="button" className={`admin-tab ${moz ? "" : "active"}`} onClick={() => setParams({}, { replace: true })}>File audit</button>
        <button type="button" className={`admin-tab ${moz ? "active" : ""}`} onClick={() => setParams({ view: "moz" }, { replace: true })}>Moz data</button>
      </div>
      {moz ? <MozWorkspace /> : <BacklinksAudit />}
    </div>
  );
}
