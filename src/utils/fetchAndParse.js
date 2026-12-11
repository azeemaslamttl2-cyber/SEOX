/**
 * Shared URL fetching and HTML parsing utilities for content tools.
 * Consolidates proxy-based fetching logic used across EntitiesExtractor,
 * OutlineCreator, NGramsExtractor, and NLPExtractor.
 */

/**
 * Fetch a page through this application's own server-side fetcher (/api/proxy:
 * authenticated, SSRF-checked). No third-party proxy is ever used, so customer and
 * competitor URLs are not disclosed to anyone else. The session token is added to
 * same-origin /api requests by the global fetch wrapper (src/lib/authenticatedApiFetch.js).
 * @param {string} url - The URL to fetch
 * @param {object} [options]
 * @param {object} [options.headers] - Extra request headers
 * @param {(html:string)=>boolean} [options.isValid] - Reject bodies that are not the wanted page
 * @param {boolean} [options.cacheBust=false] - Append a _cb=timestamp query parameter
 * @param {Function} [options.fetchImpl] - Injected fetch (tests)
 * @returns {Promise<string>} Raw HTML string
 * @throws {Error} 'Could not fetch this page: <reason>'
 */
export async function fetchPageViaOwnProxy(url, { headers, isValid, cacheBust = false, fetchImpl } = {}) {
    const doFetch = fetchImpl || ((...args) => fetch(...args));
    let target = String(url || '');
    if (cacheBust) {
        const cacheBuster = `_cb=${Date.now()}`;
        target = target.includes('?') ? `${target}&${cacheBuster}` : `${target}?${cacheBuster}`;
    }
    let reason;
    try {
        const response = await doFetch(`/api/proxy?url=${encodeURIComponent(target)}`, {
            headers: {
                'Cache-Control': 'no-cache, no-store, must-revalidate',
                'Pragma': 'no-cache',
                ...(headers || {})
            }
        });
        if (!response.ok) {
            let detail = '';
            try {
                const data = await response.json();
                detail = data?.message || data?.error || '';
            } catch { /* body was not JSON */ }
            reason = detail ? `${detail} (HTTP ${response.status})` : `HTTP ${response.status}`;
        } else {
            const html = await response.text();
            if (!html) reason = 'the page returned no content';
            else if (isValid && !isValid(html)) reason = 'the response was not the expected page';
            else return html;
        }
    } catch (error) {
        reason = error?.message || 'network error';
    }
    throw new Error(`Could not fetch this page: ${reason}`);
}

/**
 * Fetch URL content through the app's own server-side fetcher.
 * @param {string} url - The URL to fetch
 * @returns {Promise<string>} Raw HTML string
 */
export async function fetchUrlContent(url) {
    return fetchPageViaOwnProxy(url, {
        cacheBust: true,
        isValid: (html) => (html.includes('<!DOCTYPE') || html.includes('<html')) &&
            !html.includes('SEOX</title>') && !html.includes('seox')
    });
}

/**
 * Extract main text content from HTML, stripping navigation, ads, etc.
 * @param {string} html - Raw HTML string
 * @returns {string} Cleaned text content
 */
export function extractMainContent(html) {
    if (typeof DOMParser === 'undefined') {
        return fallbackHtmlText(html);
    }

    const parser = new DOMParser();
    const doc = parser.parseFromString(html, 'text/html');

    const removeSelectors = [
        'script', 'style', 'noscript', 'iframe',
        'header', 'footer', 'nav', 'aside',
        '.sidebar', '.navigation', '.menu', '.nav',
        '.header', '.footer', '.widget', '.ad', '.advertisement',
        '.social', '.share', '.comments', '.comment-section',
        '.related-posts', '.author-bio', '#sidebar', '#footer', '#header',
        '[role="navigation"]', '[role="banner"]', '[role="contentinfo"]'
    ];

    removeSelectors.forEach(selector => {
        doc.querySelectorAll(selector).forEach(el => el.remove());
    });

    const mainContent = doc.querySelector(
        'article, main, .content, .post-content, .entry-content, .article-body, [role="main"]'
    );
    return (mainContent || doc.body)?.textContent?.trim() || '';
}

/**
 * Extract page title from HTML.
 * @param {string} html - Raw HTML string
 * @returns {string} Page title
 */
export function getPageTitle(html) {
    if (typeof DOMParser === 'undefined') {
        const match = String(html || '').match(/<title[^>]*>([\s\S]*?)<\/title>/i);
        return match ? stripHtmlTags(match[1]).trim() : '';
    }

    const parser = new DOMParser();
    const doc = parser.parseFromString(html, 'text/html');
    return doc.querySelector('title')?.textContent?.trim() || '';
}

/**
 * Call the DeepSeek AI API endpoint.
 * @param {object} options
 * @param {string} options.prompt - User prompt
 * @param {string} options.systemInstruction - System prompt
 * @param {number} [options.temperature=0.3] - Temperature
 * @returns {Promise<object>} Parsed JSON response
 */
export async function callAI({ prompt, systemInstruction, temperature = 0.3 }) {
    const response = await fetch('/api/deepseek', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            prompt,
            systemInstruction,
            responseMimeType: 'application/json',
            temperature
        })
    });

    if (!response.ok) {
        throw new Error('AI API error');
    }

    const data = await response.json();
    // Strip markdown code fences if present
    let text = data.text || '{}';
    text = text.replace(/```json/g, '').replace(/```/g, '').trim();
    return JSON.parse(text);
}

function fallbackHtmlText(html) {
    const source = String(html || '');
    const withoutScripts = source
        .replace(/<script[\s\S]*?<\/script>/gi, ' ')
        .replace(/<style[\s\S]*?<\/style>/gi, ' ')
        .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
        .replace(/<svg[\s\S]*?<\/svg>/gi, ' ');

    const bodyMatch = withoutScripts.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
    const target = bodyMatch ? bodyMatch[1] : withoutScripts;

    return stripHtmlTags(target)
        .replace(/\s+/g, ' ')
        .trim();
}

function stripHtmlTags(value) {
    return String(value || '')
        .replace(/<[^>]+>/g, ' ')
        .replace(/&nbsp;/gi, ' ')
        .replace(/&amp;/gi, '&')
        .replace(/&lt;/gi, '<')
        .replace(/&gt;/gi, '>')
        .replace(/&#39;/gi, "'")
        .replace(/&quot;/gi, '"')
        .replace(/\s+/g, ' ')
        .trim();
}
