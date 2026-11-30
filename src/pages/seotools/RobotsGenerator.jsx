import { useState } from "react";
import { FileCode2, Shield, ChevronDown, Globe, Lightbulb, Copy, Download, Search, Share2 } from "lucide-react";
import ToolHeader from "../../components/seotools/ToolHeader.jsx";
import { downloadTextFile } from "../../lib/techSeoTools.js";
import { useSelectedProjectDomain } from "../../hooks/useSelectedProjectDomain.js";
import {
  DUPLICATE_RULES, WOO_RULES, SEARCH_BOTS, SOCIAL_BOTS, buildRobotsTxt, recommendedSitemap,
} from "../../lib/robotsGenerator.js";

const wpDefaults = [
  { label: "None", value: "none" },
  { label: "Basic", value: "basic" },
  { label: "Advanced", value: "advanced" },
];

const Section = ({ id, icon: Icon, title, desc, children, color = "violet", open, onToggle }) => (
  <div className="stool-card stool-card-flush">
    <button type="button" onClick={() => onToggle(id)} className="stool-row-btn">
      <div className="flex items-center gap-2.5">
        <Icon className={`h-4 w-4 text-${color}-400`} />
        <div className="text-left">
          <h3 className="stool-title">{title}</h3>
          {desc && <p className="ctool-help-text mt-0.5">{desc}</p>}
        </div>
      </div>
      <ChevronDown className={`h-4 w-4 text-white/30 transition-transform ${open[id] ? "rotate-180" : ""}`} />
    </button>
    {open[id] && <div className="border-t border-white/[0.06] p-4 space-y-2">{children}</div>}
  </div>
);

const Toggle = ({ checked, onChange, label }) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    aria-label={label}
    onClick={() => onChange(!checked)}
    className={`stool-switch ${checked ? "on" : ""}`}
  >
    <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white transition ${checked ? "left-4" : "left-0.5"}`} />
  </button>
);

const RuleRow = ({ title, desc, checked, onChange }) => (
  <div className="stool-well flex items-center justify-between">
    <div>
      <p className="stool-strong">{title}</p>
      <p className="text-[10px] text-white/35">{desc}</p>
    </div>
    <Toggle checked={checked} onChange={onChange} label={title} />
  </div>
);

const BotRow = ({ name, value, onChange }) => (
  <div className="stool-well flex items-center justify-between">
    <span className="stool-strong">{name}</span>
    <div className="ctool-seg">
      {["allow", "disallow", "off"].map((v) => (
        <button
          type="button"
          key={v}
          onClick={() => onChange(v)}
          className={`ui-button ctool-seg-btn stool-seg-xs capitalize ${
            (value || "off") === v ? "active" : ""
          }`}
        >{v}</button>
      ))}
    </div>
  </div>
);

export default function RobotsGenerator() {
  const [wp, setWp] = useState("none");
  const [dup, setDup] = useState({});
  const [woo, setWoo] = useState({});
  const [search, setSearch] = useState({});
  const [social, setSocial] = useState({});
  const [sitemap, setSitemap] = useState("");
  const [newsSitemap, setNewsSitemap] = useState("");
  const [open, setOpen] = useState({ wp: true, dup: true, woo: true, sitemap: true, search: true, social: true });
  const [copyLabel, setCopyLabel] = useState("Copy");

  const { projectUrl } = useSelectedProjectDomain();
  const preview = buildRobotsTxt({ wp, dup, woo, bots: { ...search, ...social }, sitemap, newsSitemap });
  const section = { open, onToggle: (id) => setOpen((current) => ({ ...current, [id]: !current[id] })) };

  // WordPress basics plus the search and parameter blocks. Other choices and a typed sitemap are kept.
  function applyRecommended() {
    setWp("basic");
    setDup((current) => ({ ...current, search: true, params: true }));
    setSitemap((current) => current.trim() || recommendedSitemap(projectUrl));
  }

  async function copyPreview() {
    try {
      await navigator.clipboard.writeText(preview);
      setCopyLabel("Copied!");
    } catch {
      setCopyLabel("Copy failed");
    }
    setTimeout(() => setCopyLabel("Copy"), 2000);
  }

  return (
    <div className="space-y-4">
      <ToolHeader title="Robots.txt Generator" Icon={FileCode2} gradient="from-slate-800 via-indigo-800 to-violet-700" subtitle="Create an optimized robots.txt file for your website" />

      <div className="grid gap-4 lg:grid-cols-[1fr_420px]">
        {/* Left column */}
        <div className="space-y-3">
          <div className="stool-card">
            <h2 className="font-display text-lg font-black text-white">Robots.txt Generator</h2>
            <p className="text-xs text-white/40 mt-0.5">Create an optimized robots.txt file for your website</p>
            <button type="button" onClick={applyRecommended} className="ui-button ui-button-primary mt-3">
              <Shield className="h-3.5 w-3.5" /> Generate Recommended
            </button>
          </div>

          <Section {...section} id="wp" icon={Globe} title="WordPress Defaults" desc="Protect your WordPress backend and allow essential resources." color="indigo">
            <div className="flex gap-2">
              {wpDefaults.map((d) => (
                <button
                  key={d.value}
                  onClick={() => setWp(d.value)}
                  className={`ui-button ctool-seg-btn flex-1 ${wp === d.value ? "active" : ""}`}
                >{d.label}</button>
              ))}
            </div>
          </Section>

          <Section {...section} id="dup" icon={Shield} title="Block Duplicate Content" desc="Prevent crawling of URLs that create duplicate content issues." color="violet">
            {DUPLICATE_RULES.map((r) => (
              <RuleRow key={r.key} {...r} checked={!!dup[r.key]} onChange={(v) => setDup({ ...dup, [r.key]: v })} />
            ))}
          </Section>

          <Section {...section} id="woo" icon={Shield} title="WooCommerce Optimization" desc="Block non-indexable WooCommerce pages and parameters." color="emerald">
            {WOO_RULES.map((r) => (
              <RuleRow key={r.key} {...r} checked={!!woo[r.key]} onChange={(v) => setWoo({ ...woo, [r.key]: v })} />
            ))}
          </Section>

          <Section {...section} id="sitemap" icon={FileCode2} title="Add Sitemaps" desc="Add your sitemap URLs to help search engines discover your content." color="cyan">
            <label className="stool-label">Sitemap URLs</label>
            <input value={sitemap} onChange={(e) => setSitemap(e.target.value)} className="schema-input mt-1" placeholder="https://example.com/sitemap.xml" />
            <label className="stool-label mt-2 block">News Sitemap URL (optional)</label>
            <input value={newsSitemap} onChange={(e) => setNewsSitemap(e.target.value)} className="schema-input mt-1" placeholder="https://example.com/sitemap-news.xml" />
          </Section>

          <Section {...section} id="search" icon={Search} title="Search Engine Crawlers" desc="Control which search engines can crawl your website." color="blue">
            {SEARCH_BOTS.map((b) => (
              <BotRow key={b} name={b} value={search[b]} onChange={(v) => setSearch({ ...search, [b]: v })} />
            ))}
          </Section>

          <Section {...section} id="social" icon={Share2} title="Social Media Crawlers" desc="Control social media platform crawlers for link previews." color="fuchsia">
            {SOCIAL_BOTS.map((b) => (
              <BotRow key={b} name={b} value={social[b]} onChange={(v) => setSocial({ ...social, [b]: v })} />
            ))}
          </Section>
        </div>

        {/* Right column - Sticky Preview */}
        <div className="space-y-3 lg:sticky lg:top-4 lg:self-start">
          <div className="stool-card stool-card-flush">
            <div className="stool-panel-head">
              <div className="flex items-center gap-2">
                <FileCode2 className="h-4 w-4 ctool-accent" />
                <span className="stool-title">robots.txt Preview</span>
              </div>
              <div className="flex gap-1.5">
                <button type="button" onClick={copyPreview} className="ui-button ctool-tool-btn">
                  <Copy className="h-3 w-3" /> {copyLabel}
                </button>
                <button type="button" onClick={() => downloadTextFile("robots.txt", `${preview}
`)} className="ui-button ctool-tool-btn">
                  <Download className="h-3 w-3" /> Download
                </button>
              </div>
            </div>
            <pre className="stool-code stool-code-block max-h-[300px] overflow-y-auto whitespace-pre-wrap">{preview}</pre>
          </div>

          <div className="ctool-note">
            <h4 className="ctool-note-lead flex items-center gap-1.5 mb-2">
              <Lightbulb className="h-4 w-4" /> Quick Tips
            </h4>
            <ul className="space-y-1 ctool-help-text">
              <li>• Place robots.txt in your website root directory</li>
              <li>• Test with Google Search Console before deploying</li>
              <li>• Remember: robots.txt is a suggestion, not a security measure</li>
              <li>• Blocking crawlers won't remove already-indexed pages</li>
            </ul>
          </div>
        </div>
      </div>
    </div>
  );
}
