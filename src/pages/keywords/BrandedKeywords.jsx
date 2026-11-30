import KeywordIntelExplorer from "../../components/keywords/KeywordIntelExplorer.jsx";
import KeywordSettingsPanel from "./KeywordSettingsPanel.jsx";

export default function BrandedKeywords() {
  return (
    <div className="space-y-5">
      <KeywordSettingsPanel />
      <KeywordIntelExplorer
        kind="all"
        brandMode="branded"
        title="Branded Keywords"
        subtitle="Search queries that include your brand name, domain or configured brand variations. Switch to Non-branded or All to compare."
      />
    </div>
  );
}
