import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowRight, Loader2 } from "lucide-react";
import GtmetrixSettingsCard from "../../../components/gtmetrix/GtmetrixSettingsCard.jsx";
import { gtmetrixApi } from "../../../lib/gtmetrixApi.js";
import { clearGtmetrixCache } from "../../../lib/gtmetrixCache.js";
import { useAuth } from "../../../context/AuthContext.jsx";

/**
 * Settings -> GTmetrix. The same connection card the GTmetrix page uses, backed by the same per-user storage
 * (/api/gtmetrix), so there is one source of truth for the key and its status.
 */
export default function GtmetrixPanel() {
  const { user } = useAuth();
  const userId = user?.uid || user?.id || "";
  const [settings, setSettings] = useState(null);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    try {
      const { settings: next } = await gtmetrixApi.settings();
      setSettings(next);
      setError("");
    } catch (e) {
      setError(e.message);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  if (!settings && !error) return <div className="flex justify-center py-10"><Loader2 className="h-5 w-5 animate-spin opacity-60" /></div>;

  return (
    <div className="space-y-4">
      {error && <div className="app-alert app-alert-error">{error}</div>}
      <GtmetrixSettingsCard
        settings={settings}
        onSave={async (key) => { const { settings: next } = await gtmetrixApi.saveKey(key); setSettings(next); }}
        onTest={async () => {
          try { const { settings: next } = await gtmetrixApi.testKey(); setSettings(next); } catch (e) { await load(); throw e; }
        }}
        onDisconnect={async () => { const { settings: next } = await gtmetrixApi.disconnect(); setSettings(next); clearGtmetrixCache(userId); }}
        onClearCache={() => clearGtmetrixCache(userId)}
      />
      <Link to="/tech-seo/gtmetrix" className="inline-flex items-center gap-1.5 text-sm font-semibold text-brand-400 hover:underline">
        Open GTmetrix performance <ArrowRight className="h-4 w-4" />
      </Link>
    </div>
  );
}
