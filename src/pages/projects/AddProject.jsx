import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { AlertCircle, ArrowLeft, Check, Loader2 } from "lucide-react";
import { useCrawl } from "../../context/CrawlContext.jsx";
import { useAuth } from "../../context/AuthContext.jsx";
import { getGscAuthUrl } from "../../lib/googleOAuthConfig.js";
import { ensureValidGscSession } from "../../lib/gscSession.js";
import { gscSiteToDomain, buildImportedProject } from "../../lib/gscImport.js";

const IMPORT_RETURN = "/projects/add?import=1";

/**
 * "Import or add your project": shown after login to users with no projects,
 * and reachable from the project lists via "Add project".
 *  - Import: connect Search Console, pick sites, one project per site.
 *  - Add manually: the existing New Project wizard.
 */
export default function AddProject() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const { user } = useAuth();
  const { projects, setProject, storageReady } = useCrawl();
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState("");
  const [sites, setSites] = useState(null); // null = picker closed
  const [loadingSites, setLoadingSites] = useState(false);
  const [selected, setSelected] = useState(() => new Set());
  const [importing, setImporting] = useState(false);

  const existing = useMemo(
    () => new Set((projects || []).map((p) => String(p.domain || "").toLowerCase())),
    [projects]
  );

  const startImport = async () => {
    setError("");
    setConnecting(true);
    try {
      const authUrl = await getGscAuthUrl({ returnTo: IMPORT_RETURN, source: "project-import" });
      window.location.assign(authUrl);
    } catch (err) {
      setError(err?.message || "Could not start the Google connection.");
      setConnecting(false);
    }
  };

  // Back from Google (?import=1): load the user's Search Console sites.
  useEffect(() => {
    if (params.get("import") !== "1" || !user) return;
    let cancelled = false;
    (async () => {
      setLoadingSites(true);
      setError("");
      try {
        const session = await ensureValidGscSession({ userId: user.uid || user.id });
        if (!session?.accessToken) throw new Error("Search Console is not connected yet. Press Import to connect.");
        const res = await fetch("https://www.googleapis.com/webmasters/v3/sites", {
          headers: { Authorization: `Bearer ${session.accessToken}` },
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data?.error?.message || "Could not load your Search Console sites.");
        const list = (data.siteEntry || [])
          .filter((s) => s.permissionLevel !== "siteUnverifiedUser")
          .map((s) => ({ siteUrl: s.siteUrl, domain: gscSiteToDomain(s.siteUrl) }))
          .filter((s) => s.domain);
        if (!cancelled) setSites(list);
      } catch (err) {
        if (!cancelled) setError(err?.message || "Could not load your Search Console sites.");
      } finally {
        if (!cancelled) setLoadingSites(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [params, user]);

  const toggle = (domain) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(domain)) next.delete(domain);
      else next.add(domain);
      return next;
    });

  const runImport = async () => {
    setImporting(true);
    setError("");
    try {
      for (const domain of selected) {
        await setProject(buildImportedProject(domain, user));
      }
      navigate("/dashboard", { replace: true });
    } catch (err) {
      setError(err?.message || "Could not create the projects. Please try again.");
      setImporting(false);
    }
  };

  const available = (sites || []).filter((s) => !existing.has(s.domain));

  return (
    <div className="min-h-screen bg-[#eaebed] px-4 py-12 font-[Inter,system-ui,sans-serif] text-[#2b2f33]">
      <div className="mx-auto max-w-[960px]">
        <div className="mb-6 flex items-center justify-between">
          <Link
            to="/dashboard"
            state={{ fromImport: true }}
            className="inline-flex items-center gap-2 rounded border border-[#d0d3d6] bg-white px-4 py-2 text-[15px] font-medium hover:bg-[#f6f7f8]"
          >
            <ArrowLeft className="h-4 w-4" /> Dashboard
          </Link>
          <button
            type="button"
            onClick={() => navigate("/dashboard", { state: { fromImport: true } })}
            className="rounded px-4 py-2 text-[15px] text-[#6f757b] hover:text-[#2b2f33]"
          >
            Cancel
          </button>
        </div>
        <h1 className="text-center text-[32px] font-bold leading-tight">Import or add your project</h1>
        <p className="mt-4 text-center text-[18px] text-[#6f757b]">
          Please note that you can use SEOX Webmaster Tools only for websites you own.
        </p>

        <div className="mt-14 grid gap-0 bg-white px-10 py-10 md:grid-cols-[1fr_auto_1fr]">
          <section className="flex flex-col pr-10">
            <p className="text-[26px] font-medium tracking-tight">
              <span className="text-[#4285f4]">G</span>
              <span className="text-[#ea4335]">o</span>
              <span className="text-[#fbbc05]">o</span>
              <span className="text-[#4285f4]">g</span>
              <span className="text-[#34a853]">l</span>
              <span className="text-[#ea4335]">e</span> <span className="tracking-tight text-[#5f6368]">Search Console</span>
            </p>
            <h2 className="mt-10 text-[18px] font-semibold">Import from GSC</h2>
            <ul className="mt-5 space-y-3 text-[16px]">
              {["Automatic ownership verification", "Import multiple projects at once", "Edit project settings later"].map((t) => (
                <li key={t} className="flex items-center gap-3">
                  <Check className="h-4 w-4 text-[#9aa0a6]" /> {t}
                </li>
              ))}
            </ul>
            <button
              type="button"
              onClick={startImport}
              disabled={connecting}
              className="mt-9 flex h-[50px] w-[175px] items-center justify-center rounded border border-[#d0d3d6] bg-white text-[17px] hover:bg-[#f6f7f8] disabled:opacity-60"
            >
              {connecting ? <Loader2 className="h-4 w-4 animate-spin" /> : "Import"}
            </button>
            <p className="mt-5 text-[14px] text-[#7d8388]">
              We'll ask you to connect your Google Account and select which projects to import
            </p>
          </section>

          <div className="relative hidden w-px bg-[#e5e7e9] md:block">
            <span className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 bg-white px-2 py-2 text-[13px] text-[#9aa0a6]">
              OR
            </span>
          </div>

          <section className="flex flex-col pl-0 md:pl-10">
            <div className="flex items-center gap-3 text-[#b4b9c0]" aria-hidden="true">
              {[1, 2, 3].map((n, i) => (
                <span key={n} className="flex items-center gap-3">
                  <span className="flex h-[26px] w-[26px] items-center justify-center rounded-full bg-[#bfc4cc] text-[14px] font-bold text-white">
                    {n}
                  </span>
                  {i < 2 && <span className="tracking-[6px]">···</span>}
                </span>
              ))}
            </div>
            <h2 className="mt-10 text-[18px] font-semibold">Add manually</h2>
            <ul className="mt-5 space-y-3 text-[16px]">
              {["Manual ownership verification required", "Add one project at a time", "Fully configure project during creation"].map((t) => (
                <li key={t} className="flex items-center gap-3">
                  <span className="h-1.5 w-1.5 rounded-full bg-[#9aa0a6]" /> {t}
                </li>
              ))}
            </ul>
            <Link
              to="/auditor/new"
              className="mt-9 flex h-[50px] w-[175px] items-center justify-center rounded border border-[#d0d3d6] bg-white text-[17px] hover:bg-[#f6f7f8]"
            >
              Add manually
            </Link>
          </section>
        </div>

        {error && (
          <div className="mt-6 flex items-start gap-3 rounded bg-white p-4 text-[15px] text-[#b3261e] shadow-sm">
            <AlertCircle className="mt-0.5 h-5 w-5 shrink-0" /> {error}
          </div>
        )}

        {(loadingSites || sites) && (
          <div className="mt-6 rounded-sm bg-white p-8 shadow-sm">
            <h2 className="text-[20px] font-semibold">Select projects to import</h2>
            {loadingSites || !storageReady ? (
              <p className="mt-4 flex items-center gap-2 text-[#6f757b]">
                <Loader2 className="h-4 w-4 animate-spin" /> Loading your Search Console sites...
              </p>
            ) : available.length === 0 ? (
              <p className="mt-4 text-[#6f757b]">
                {sites?.length ? "All your Search Console sites are already projects." : "No verified Search Console sites were found for this Google account."}
              </p>
            ) : (
              <>
                <ul className="mt-5 max-h-72 divide-y divide-[#eef0f1] overflow-auto">
                  {available.map((s) => (
                    <li key={s.siteUrl}>
                      <label className="flex cursor-pointer items-center gap-3 py-3">
                        <input
                          type="checkbox"
                          checked={selected.has(s.domain)}
                          onChange={() => toggle(s.domain)}
                          className="h-4 w-4"
                        />
                        <span className="text-[16px]">{s.domain}</span>
                        <span className="ml-auto text-[13px] text-[#9aa0a6]">{s.siteUrl}</span>
                      </label>
                    </li>
                  ))}
                </ul>
                <button
                  type="button"
                  onClick={runImport}
                  disabled={importing || selected.size === 0}
                  className="mt-6 flex h-[46px] items-center justify-center gap-2 rounded bg-[#2b2f33] px-6 text-[16px] font-medium !text-white disabled:opacity-50"
                  style={{ color: "#fff" }}
                >
                  {importing && <Loader2 className="h-4 w-4 animate-spin" />}
                  Import {selected.size || ""} {selected.size === 1 ? "project" : "projects"}
                </button>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
