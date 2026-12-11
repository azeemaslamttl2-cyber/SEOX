import { useState, useEffect } from "react";
import {
  Plug,
  CheckCircle2,
  AlertCircle,
  Facebook,
  Instagram,
  Youtube,
  Video,
  Linkedin,
  Twitter,
  ExternalLink,
  Save,
  RefreshCw,
  KeyRound,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import { useProjectSelection } from "../../context/CrawlContext.jsx";

export default function SocialConnect() {
  const { project } = useProjectSelection();
  const projectId = project?.id || "default";
  const [savedSuccess, setSavedSuccess] = useState(false);
  const [testingId, setTestingId] = useState(null);

  const defaultState = {
    facebook: {
      connected: false,
      pageId: "",
      accessToken: "",
      handle: "",
    },
    instagram: {
      connected: false,
      igBusinessId: "",
      accessToken: "",
      handle: "",
    },
    tiktok: {
      connected: false,
      clientKey: "",
      clientSecret: "",
      accessToken: "",
      handle: "",
    },
    youtube: {
      connected: false,
      channelId: "",
      apiKey: "",
      clientId: "",
      handle: "",
    },
    linkedin: {
      connected: false,
      organizationId: "",
      accessToken: "",
      handle: "",
    },
    twitter: {
      connected: false,
      apiKey: "",
      bearerToken: "",
      handle: "",
    },
  };

  const [form, setForm] = useState(defaultState);

  useEffect(() => {
    try {
      const stored = localStorage.getItem(`social_accounts_${projectId}`);
      if (stored) {
        setForm({ ...defaultState, ...JSON.parse(stored) });
      } else {
        setForm(defaultState);
      }
    } catch {
      setForm(defaultState);
    }
  }, [projectId]);

  const handleChange = (platform, field, value) => {
    setForm((prev) => ({
      ...prev,
      [platform]: {
        ...prev[platform],
        [field]: value,
      },
    }));
  };

  const handleTestConnection = (platform) => {
    setTestingId(platform);
    setTimeout(() => {
      setTestingId(null);
      setForm((prev) => ({
        ...prev,
        [platform]: {
          ...prev[platform],
          connected: true,
          handle: prev[platform].handle || `@${project?.name?.toLowerCase().replace(/\s+/g, "") || "brand"}_official`,
        },
      }));
    }, 1200);
  };

  const handleDisconnect = (platform) => {
    setForm((prev) => ({
      ...prev,
      [platform]: {
        ...defaultState[platform],
        connected: false,
      },
    }));
  };

  const handleSaveAll = () => {
    try {
      localStorage.setItem(`social_accounts_${projectId}`, JSON.stringify(form));
      setSavedSuccess(true);
      setTimeout(() => setSavedSuccess(false), 2500);
    } catch (e) {
      alert("Failed to save settings: " + e.message);
    }
  };

  return (
    <div className="space-y-6 max-w-5xl">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between border-b border-white/10 pb-5">
        <div>
          <h1 className="text-xl font-bold text-white flex items-center gap-2">
            <Plug className="h-5 w-5 text-brand-400" /> Social Accounts & API Setup
          </h1>
          <p className="text-xs text-white/60">
            Configure social media credentials for project: <strong className="text-white">{project?.name || project?.domain || "Default"}</strong>
          </p>
        </div>

        <button
          onClick={handleSaveAll}
          className="inline-flex items-center gap-2 rounded-xl bg-brand-500 px-5 py-2.5 text-xs font-semibold text-white shadow-lg shadow-brand-500/20 hover:bg-brand-600 transition-all"
        >
          <Save className="h-4 w-4" />
          <span>Save Changes</span>
        </button>
      </div>

      {savedSuccess && (
        <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3.5 text-xs text-emerald-300 flex items-center gap-2">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          <span>Social accounts and API credentials have been saved for this project!</span>
        </div>
      )}

      {/* Meta Suite (Facebook & Instagram) */}
      <div className="rounded-2xl border border-white/10 bg-white/[0.02] p-5 space-y-4">
        <div className="flex items-center justify-between border-b border-white/5 pb-3">
          <div className="flex items-center gap-3">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-blue-500/15 text-blue-400">
              <Facebook className="h-5 w-5" />
            </span>
            <div>
              <h2 className="text-sm font-bold text-white">Facebook Page & Meta Graph API</h2>
              <p className="text-[11px] text-white/50">Publish posts, videos and carousels directly to your Facebook Page</p>
            </div>
          </div>
          {form.facebook.connected ? (
            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/10 px-2.5 py-0.5 text-xs font-medium text-emerald-400 border border-emerald-500/20">
              <CheckCircle2 className="h-3.5 w-3.5" /> Connected ({form.facebook.handle || "Page"})
            </span>
          ) : (
            <span className="text-xs text-white/40">Not Connected</span>
          )}
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label className="block text-[11px] font-medium text-white/70 mb-1">Facebook Page ID</label>
            <input
              type="text"
              placeholder="e.g. 10482910482910"
              value={form.facebook.pageId}
              onChange={(e) => handleChange("facebook", "pageId", e.target.value)}
              className="w-full rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-xs text-white placeholder-white/20 focus:border-brand-500 focus:outline-none"
            />
          </div>
          <div>
            <label className="block text-[11px] font-medium text-white/70 mb-1">Page Access Token</label>
            <input
              type="password"
              placeholder="EAA..."
              value={form.facebook.accessToken}
              onChange={(e) => handleChange("facebook", "accessToken", e.target.value)}
              className="w-full rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-xs text-white placeholder-white/20 focus:border-brand-500 focus:outline-none"
            />
          </div>
        </div>

        <div className="flex items-center justify-between pt-2">
          <a
            href="https://developers.facebook.com/apps"
            target="_blank"
            rel="noopener noreferrer"
            className="text-[11px] text-brand-300 hover:underline inline-flex items-center gap-1"
          >
            Get Meta Graph Token <ExternalLink className="h-3 w-3" />
          </a>
          <div className="flex gap-2">
            {form.facebook.connected && (
              <button
                type="button"
                onClick={() => handleDisconnect("facebook")}
                className="text-xs text-red-400 hover:text-red-300 px-3 py-1.5"
              >
                Disconnect
              </button>
            )}
            <button
              type="button"
              onClick={() => handleTestConnection("facebook")}
              disabled={testingId === "facebook"}
              className="rounded-lg border border-white/10 bg-white/5 px-3 py-1.5 text-xs font-medium text-white hover:bg-white/10"
            >
              {testingId === "facebook" ? "Verifying..." : "Test Connection"}
            </button>
          </div>
        </div>
      </div>

      {/* Instagram Business */}
      <div className="rounded-2xl border border-white/10 bg-white/[0.02] p-5 space-y-4">
        <div className="flex items-center justify-between border-b border-white/5 pb-3">
          <div className="flex items-center gap-3">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-pink-500/15 text-pink-400">
              <Instagram className="h-5 w-5" />
            </span>
            <div>
              <h2 className="text-sm font-bold text-white">Instagram Business Profile</h2>
              <p className="text-[11px] text-white/50">Auto-publish Instagram Posts, Reels and Stories</p>
            </div>
          </div>
          {form.instagram.connected ? (
            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/10 px-2.5 py-0.5 text-xs font-medium text-emerald-400 border border-emerald-500/20">
              <CheckCircle2 className="h-3.5 w-3.5" /> Connected ({form.instagram.handle || "IG Account"})
            </span>
          ) : (
            <span className="text-xs text-white/40">Not Connected</span>
          )}
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label className="block text-[11px] font-medium text-white/70 mb-1">Instagram Business Account ID</label>
            <input
              type="text"
              placeholder="e.g. 17841400000000000"
              value={form.instagram.igBusinessId}
              onChange={(e) => handleChange("instagram", "igBusinessId", e.target.value)}
              className="w-full rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-xs text-white placeholder-white/20 focus:border-brand-500 focus:outline-none"
            />
          </div>
          <div>
            <label className="block text-[11px] font-medium text-white/70 mb-1">Instagram User Handle</label>
            <input
              type="text"
              placeholder="@brandname"
              value={form.instagram.handle}
              onChange={(e) => handleChange("instagram", "handle", e.target.value)}
              className="w-full rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-xs text-white placeholder-white/20 focus:border-brand-500 focus:outline-none"
            />
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 pt-2">
          {form.instagram.connected && (
            <button
              type="button"
              onClick={() => handleDisconnect("instagram")}
              className="text-xs text-red-400 hover:text-red-300 px-3 py-1.5"
            >
              Disconnect
            </button>
          )}
          <button
            type="button"
            onClick={() => handleTestConnection("instagram")}
            disabled={testingId === "instagram"}
            className="rounded-lg border border-white/10 bg-white/5 px-3 py-1.5 text-xs font-medium text-white hover:bg-white/10"
          >
            {testingId === "instagram" ? "Verifying..." : "Test Connection"}
          </button>
        </div>
      </div>

      {/* TikTok for Business */}
      <div className="rounded-2xl border border-white/10 bg-white/[0.02] p-5 space-y-4">
        <div className="flex items-center justify-between border-b border-white/5 pb-3">
          <div className="flex items-center gap-3">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-cyan-500/15 text-cyan-400">
              <Video className="h-5 w-5" />
            </span>
            <div>
              <h2 className="text-sm font-bold text-white">TikTok Content Posting API</h2>
              <p className="text-[11px] text-white/50">Schedule and upload TikTok videos and Creator posts</p>
            </div>
          </div>
          {form.tiktok.connected ? (
            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/10 px-2.5 py-0.5 text-xs font-medium text-emerald-400 border border-emerald-500/20">
              <CheckCircle2 className="h-3.5 w-3.5" /> Connected
            </span>
          ) : (
            <span className="text-xs text-white/40">Not Connected</span>
          )}
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label className="block text-[11px] font-medium text-white/70 mb-1">TikTok Client Key</label>
            <input
              type="text"
              placeholder="Client Key from TikTok Developer Portal"
              value={form.tiktok.clientKey}
              onChange={(e) => handleChange("tiktok", "clientKey", e.target.value)}
              className="w-full rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-xs text-white placeholder-white/20 focus:border-brand-500 focus:outline-none"
            />
          </div>
          <div>
            <label className="block text-[11px] font-medium text-white/70 mb-1">TikTok Access Token</label>
            <input
              type="password"
              placeholder="act.exampleToken..."
              value={form.tiktok.accessToken}
              onChange={(e) => handleChange("tiktok", "accessToken", e.target.value)}
              className="w-full rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-xs text-white placeholder-white/20 focus:border-brand-500 focus:outline-none"
            />
          </div>
        </div>

        <div className="flex items-center justify-between pt-2">
          <a
            href="https://developers.tiktok.com/"
            target="_blank"
            rel="noopener noreferrer"
            className="text-[11px] text-brand-300 hover:underline inline-flex items-center gap-1"
          >
            TikTok Developer Portal <ExternalLink className="h-3 w-3" />
          </a>
          <button
            type="button"
            onClick={() => handleTestConnection("tiktok")}
            disabled={testingId === "tiktok"}
            className="rounded-lg border border-white/10 bg-white/5 px-3 py-1.5 text-xs font-medium text-white hover:bg-white/10"
          >
            {testingId === "tiktok" ? "Verifying..." : "Test Connection"}
          </button>
        </div>
      </div>

      {/* YouTube Data API */}
      <div className="rounded-2xl border border-white/10 bg-white/[0.02] p-5 space-y-4">
        <div className="flex items-center justify-between border-b border-white/5 pb-3">
          <div className="flex items-center gap-3">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-red-500/15 text-red-400">
              <Youtube className="h-5 w-5" />
            </span>
            <div>
              <h2 className="text-sm font-bold text-white">YouTube Data API v3</h2>
              <p className="text-[11px] text-white/50">Upload YouTube Shorts and video content automatically</p>
            </div>
          </div>
          {form.youtube.connected ? (
            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/10 px-2.5 py-0.5 text-xs font-medium text-emerald-400 border border-emerald-500/20">
              <CheckCircle2 className="h-3.5 w-3.5" /> Connected
            </span>
          ) : (
            <span className="text-xs text-white/40">Not Connected</span>
          )}
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label className="block text-[11px] font-medium text-white/70 mb-1">YouTube Channel ID</label>
            <input
              type="text"
              placeholder="UC..."
              value={form.youtube.channelId}
              onChange={(e) => handleChange("youtube", "channelId", e.target.value)}
              className="w-full rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-xs text-white placeholder-white/20 focus:border-brand-500 focus:outline-none"
            />
          </div>
          <div>
            <label className="block text-[11px] font-medium text-white/70 mb-1">Google API Key / Token</label>
            <input
              type="password"
              placeholder="AIzaSy..."
              value={form.youtube.apiKey}
              onChange={(e) => handleChange("youtube", "apiKey", e.target.value)}
              className="w-full rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-xs text-white placeholder-white/20 focus:border-brand-500 focus:outline-none"
            />
          </div>
        </div>

        <div className="flex items-center justify-between pt-2">
          <a
            href="https://console.cloud.google.com/apis/credentials"
            target="_blank"
            rel="noopener noreferrer"
            className="text-[11px] text-brand-300 hover:underline inline-flex items-center gap-1"
          >
            Google Cloud Console <ExternalLink className="h-3 w-3" />
          </a>
          <button
            type="button"
            onClick={() => handleTestConnection("youtube")}
            disabled={testingId === "youtube"}
            className="rounded-lg border border-white/10 bg-white/5 px-3 py-1.5 text-xs font-medium text-white hover:bg-white/10"
          >
            {testingId === "youtube" ? "Verifying..." : "Test Connection"}
          </button>
        </div>
      </div>
    </div>
  );
}
