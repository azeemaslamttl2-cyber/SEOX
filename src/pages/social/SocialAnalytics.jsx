import { useState } from "react";
import {
  BarChart2,
  TrendingUp,
  Eye,
  Heart,
  Share2,
  MessageCircle,
  Users,
  Facebook,
  Instagram,
  Youtube,
  Video,
  ArrowUpRight,
} from "lucide-react";
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
  AreaChart,
  Area,
} from "recharts";
import { useProjectSelection } from "../../context/CrawlContext.jsx";

const reachData = [
  { day: "Mon", facebook: 1200, instagram: 3400, tiktok: 5600, youtube: 2100 },
  { day: "Tue", facebook: 1400, instagram: 4200, tiktok: 7200, youtube: 2800 },
  { day: "Wed", facebook: 1800, instagram: 5100, tiktok: 9800, youtube: 3900 },
  { day: "Thu", facebook: 1600, instagram: 4800, tiktok: 8400, youtube: 3200 },
  { day: "Fri", facebook: 2400, instagram: 6900, tiktok: 14200, youtube: 5100 },
  { day: "Sat", facebook: 3100, instagram: 8400, tiktok: 18500, youtube: 6700 },
  { day: "Sun", facebook: 2800, instagram: 7900, tiktok: 16400, youtube: 6100 },
];

export default function SocialAnalytics() {
  const { project } = useProjectSelection();

  return (
    <div className="space-y-6">
      <div className="border-b border-white/10 pb-4">
        <h1 className="text-xl font-bold text-white flex items-center gap-2">
          <BarChart2 className="h-5 w-5 text-brand-400" /> Social Engagement & Reach Analytics
        </h1>
        <p className="text-xs text-white/60">
          Cross-platform performance reporting for <strong>{project?.name || project?.domain || "Your Project"}</strong>
        </p>
      </div>

      {/* Key Metric Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="rounded-xl border border-white/10 bg-white/[0.02] p-4">
          <div className="flex items-center justify-between text-xs text-white/50 mb-2">
            <span>Weekly Impressions</span>
            <Eye className="h-4 w-4 text-brand-400" />
          </div>
          <div className="text-2xl font-bold text-white">128.4K</div>
          <span className="text-xs text-emerald-400 font-medium">+18.2% vs last week</span>
        </div>

        <div className="rounded-xl border border-white/10 bg-white/[0.02] p-4">
          <div className="flex items-center justify-between text-xs text-white/50 mb-2">
            <span>Video Views (TikTok + Shorts)</span>
            <Video className="h-4 w-4 text-cyan-400" />
          </div>
          <div className="text-2xl font-bold text-white">84.9K</div>
          <span className="text-xs text-emerald-400 font-medium">+24.6% growth</span>
        </div>

        <div className="rounded-xl border border-white/10 bg-white/[0.02] p-4">
          <div className="flex items-center justify-between text-xs text-white/50 mb-2">
            <span>Total Engagements</span>
            <Heart className="h-4 w-4 text-pink-400" />
          </div>
          <div className="text-2xl font-bold text-white">14.2K</div>
          <span className="text-xs text-emerald-400 font-medium">4.82% engagement rate</span>
        </div>

        <div className="rounded-xl border border-white/10 bg-white/[0.02] p-4">
          <div className="flex items-center justify-between text-xs text-white/50 mb-2">
            <span>Link Clicks to Website</span>
            <Share2 className="h-4 w-4 text-blue-400" />
          </div>
          <div className="text-2xl font-bold text-white">3,140</div>
          <span className="text-xs text-brand-300 font-medium">Direct SEO traffic</span>
        </div>
      </div>

      {/* Main Multi-channel Growth Chart */}
      <div className="rounded-2xl border border-white/10 bg-white/[0.02] p-5 shadow-lg">
        <div className="flex items-center justify-between mb-4">
          <div>
            <h2 className="text-sm font-bold uppercase tracking-wider text-white">
              7-Day Reach Trend by Channel
            </h2>
            <p className="text-xs text-white/50">TikTok, Instagram, YouTube Shorts, and Facebook</p>
          </div>
          <div className="flex items-center gap-3 text-xs">
            <span className="flex items-center gap-1 text-cyan-400">
              <span className="h-2 w-2 rounded-full bg-cyan-400" /> TikTok
            </span>
            <span className="flex items-center gap-1 text-pink-400">
              <span className="h-2 w-2 rounded-full bg-pink-400" /> Instagram
            </span>
            <span className="flex items-center gap-1 text-red-400">
              <span className="h-2 w-2 rounded-full bg-red-400" /> YouTube
            </span>
            <span className="flex items-center gap-1 text-blue-400">
              <span className="h-2 w-2 rounded-full bg-blue-400" /> Facebook
            </span>
          </div>
        </div>

        <div className="h-72 w-full">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={reachData}>
              <CartesianGrid strokeDasharray="3 3" stroke="#ffffff10" />
              <XAxis dataKey="day" stroke="#ffffff50" fontSize={12} />
              <YAxis stroke="#ffffff50" fontSize={12} />
              <Tooltip
                contentStyle={{
                  backgroundColor: "#0f172a",
                  borderColor: "#ffffff20",
                  borderRadius: "8px",
                  color: "#fff",
                }}
              />
              <Area type="monotone" dataKey="tiktok" stackId="1" stroke="#06b6d4" fill="#06b6d4" fillOpacity={0.2} />
              <Area type="monotone" dataKey="instagram" stackId="1" stroke="#ec4899" fill="#ec4899" fillOpacity={0.2} />
              <Area type="monotone" dataKey="youtube" stackId="1" stroke="#ef4444" fill="#ef4444" fillOpacity={0.2} />
              <Area type="monotone" dataKey="facebook" stackId="1" stroke="#3b82f6" fill="#3b82f6" fillOpacity={0.2} />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      </div>

      {/* Top Performing Posts */}
      <div className="rounded-2xl border border-white/10 bg-white/[0.02] p-5">
        <h2 className="text-sm font-bold uppercase tracking-wider text-white mb-4">
          Top Performing Posts (Last 30 Days)
        </h2>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-white/10 text-white/50 uppercase tracking-wider text-[10px]">
                <th className="pb-3">Post Title</th>
                <th className="pb-3">Platforms</th>
                <th className="pb-3">Impressions</th>
                <th className="pb-3">Likes</th>
                <th className="pb-3">Comments</th>
                <th className="pb-3">Engagement Rate</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/5 text-white/80">
              <tr>
                <td className="py-3 font-semibold text-white">5 Mobile SEO Mistakes to Avoid #Shorts</td>
                <td className="py-3">
                  <span className="inline-flex gap-1 text-[10px] font-bold text-cyan-300">TikTok, YT</span>
                </td>
                <td className="py-3">48,200</td>
                <td className="py-3">3,890</td>
                <td className="py-3">284</td>
                <td className="py-3 text-emerald-400 font-bold">8.6%</td>
              </tr>
              <tr>
                <td className="py-3 font-semibold text-white">Core Web Vitals Checklist for 2026</td>
                <td className="py-3">
                  <span className="inline-flex gap-1 text-[10px] font-bold text-pink-300">Instagram, FB</span>
                </td>
                <td className="py-3">22,100</td>
                <td className="py-3">1,450</td>
                <td className="py-3">96</td>
                <td className="py-3 text-emerald-400 font-bold">7.0%</td>
              </tr>
              <tr>
                <td className="py-3 font-semibold text-white">How Generative Engine Optimization Works</td>
                <td className="py-3">
                  <span className="inline-flex gap-1 text-[10px] font-bold text-sky-300">LinkedIn, FB</span>
                </td>
                <td className="py-3">14,800</td>
                <td className="py-3">980</td>
                <td className="py-3">112</td>
                <td className="py-3 text-emerald-400 font-bold">7.4%</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
