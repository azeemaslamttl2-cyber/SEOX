// Runs the EEAT, Semantic, Crawl Optimization and W3C checks on the server, with the same code the pages use.
import { crawlPage } from '../_handlers/crawler-fetch.js';
import { fetchPageHtml as fetchHtml } from './content-fetch.js';
import { extractEntitiesViaNlp } from './nlp-client.js';
import { extractContentEntities } from '../../src/lib/entitiesExtractorService.js';
import { runEeatAudit } from '../../src/lib/eeatAudit.js';
import { buildCrawlAudit } from '../../src/lib/crawlAudit.js';
import { auditPage, useHtmlParser } from '../../src/lib/semanticAudit.js';
import { normalizeToolUrl } from '../../src/lib/techSeoTools.js';

let parserReady = null;
// jsdom parses HTML the way a browser does, so scheduled and manual scores agree. Loaded on first use.
const htmlParser = () => {
  parserReady ||= import('jsdom').then(({ JSDOM }) => useHtmlParser(new JSDOM('').window.DOMParser));
  return parserReady;
};

const defaultFetchers = (env) => ({
  fetchCrawlTarget: (url) => crawlPage(url),
  fetchPageHtml: (url) => fetchHtml(url).catch(() => ''),
  fetchEntities: async (text, limit) => {
    try {
      const data = await extractContentEntities({
        mode: 'text', content: String(text || '').slice(0, 60000), limit,
        nlp: (content, max) => extractEntitiesViaNlp(content, { limit: max, env }),
      });
      return data?.entities?.length ? data.entities : null;
    } catch {
      return null; // the audit has its own extractor
    }
  },
});

// An automatic run must never replace a good report with one made from an error page or an empty download.
function assertReadable(status, html) {
  if (!(status >= 200 && status < 400)) throw new Error(`The page returned HTTP ${status || 0}`);
  if (!html) throw new Error('The page content could not be read');
}

export async function runServerAudit(key, url, env, fetchers = defaultFetchers(env)) {
  if (key === 'w3c') {
    const { measureW3c } = await import('./project-audit-autorun.js');
    return measureW3c(url);
  }
  if (key === 'eeat') {
    const out = await runEeatAudit(url, fetchers);
    assertReadable(out.status, out.html);
    return out.result;
  }
  if (key === 'semantic') {
    await htmlParser();
    const out = await auditPage(url, fetchers);
    assertReadable(out.status, out.html);
    return out.result;
  }
  const target = normalizeToolUrl(url);
  const [crawlData, html] = await Promise.all([fetchers.fetchCrawlTarget(target), fetchers.fetchPageHtml(target)]);
  assertReadable(crawlData.status, html);
  return buildCrawlAudit(target, crawlData, html);
}
