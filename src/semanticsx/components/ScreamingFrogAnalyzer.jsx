import React, { useState, useMemo, useCallback, useEffect, useRef } from 'react';
import {
    Upload,
    FileText,
    AlertTriangle,
    AlertCircle,
    CheckCircle,
    Info,
    Download,
    ChevronDown,
    ChevronRight,
    ChevronUp,
    Search,
    X,
    RefreshCw,
    FileSearch,
    BarChart2,
    Trash2,
    Check,
    ExternalLink,
    FileSpreadsheet,
    Sparkles,
    Target,
    ListChecks
} from 'lucide-react';
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import { useAuth } from '../contexts/AuthContext';
import { downloadScreamingFrogPdf } from '../lib/toolPdfReports';
import { useProjectSelection } from '../../context/CrawlContext.jsx';
import { getSessionToken } from '../../lib/authSession.js';
import Pager from "../../components/Pager.jsx";
import { DEFAULT_PAGE_SIZE } from "../../lib/pagination.js";

// CSV Parser utility
const parseCSV = (text) => {
    const lines = text.split(/\r?\n/).filter(line => line.trim());
    if (lines.length === 0) return { headers: [], rows: [] };

    const parseCSVLine = (line) => {
        const result = [];
        let current = '';
        let inQuotes = false;

        for (let i = 0; i < line.length; i++) {
            const char = line[i];
            if (char === '"') {
                if (inQuotes && line[i + 1] === '"') {
                    current += '"';
                    i++;
                } else {
                    inQuotes = !inQuotes;
                }
            } else if (char === ',' && !inQuotes) {
                result.push(current.trim());
                current = '';
            } else {
                current += char;
            }
        }
        result.push(current.trim());
        return result;
    };

    const headers = parseCSVLine(lines[0]);
    const rows = lines.slice(1).map(line => {
        const values = parseCSVLine(line);
        const row = {};
        headers.forEach((header, index) => {
            row[header] = values[index] || '';
        });
        return row;
    });

    return { headers, rows };
};

// File type detection based on headers
const detectFileType = (headers) => {
    const headerSet = new Set(headers.map(h => h.toLowerCase()));

    if (headerSet.has('issue name') && headerSet.has('issue type') && (headerSet.has('priority') || headerSet.has('issue priority'))) {
        return 'issues_overview';
    }
    if (headerSet.has('address') && headerSet.has('title 1') && headerSet.has('meta description 1')) {
        return 'internal_html';
    }
    if (headerSet.has('address') && headerSet.has('errors') && headerSet.has('warnings') && headerSet.has('total types')) {
        return 'structured_data';
    }
    if (headerSet.has('address') && headerSet.has('canonical link element 1')) {
        return 'canonicals';
    }
    // Images detection - check for image-specific columns
    if (headerSet.has('address') && (headerSet.has('img inlinks') || headerSet.has('dimensions') || headerSet.has('alt text 1'))) {
        return 'images';
    }
    if (headerSet.has('address') && headerSet.has('title 1') && !headerSet.has('meta description 1')) {
        return 'page_titles';
    }
    if (headerSet.has('address') && headerSet.has('meta description 1') && !headerSet.has('title 1')) {
        return 'meta_descriptions';
    }
    if (headerSet.has('address') && headerSet.has('h1-1')) {
        return 'h1';
    }
    if (headerSet.has('destination') || (headerSet.has('address') && headerSet.has('status code') && !headerSet.has('title 1'))) {
        return 'external';
    }

    return 'unknown';
};

const mergeFilesIntoParsedData = (files) => Object.values(files).reduce((data, file) => {
    if (!file?.rows?.length || !file?.type || file.type === 'unknown') return data;
    const current = data[file.type] || { headers: file.headers, rows: [], sources: [] };
    current.rows.push(...file.rows);
    current.sources.push({ name: file.name, rows: file.rows });
    data[file.type] = current;
    return data;
}, {});

const readCsvFile = (file) => new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = (event) => {
        const { headers, rows } = parseCSV(event.target.result || '');
        const type = detectFileType(headers);
        if (type === 'unknown' || !rows.length) {
            resolve({ name: file.name, error: type === 'unknown' ? 'Unsupported Screaming Frog CSV headers' : 'CSV file has no data rows' });
            return;
        }
        resolve({ name: file.name, type, headers, rows, rowCount: rows.length });
    };
    reader.onerror = () => resolve({ name: file.name, error: 'Could not read the CSV file' });
    reader.readAsText(file);
});

const createScanId = () => `sf_${new Date().toISOString().slice(0, 10).replace(/-/g, '')}_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;

const buildUrlReports = (data, analysis) => {
    const reports = new Map();
    const add = (url, sourceFile, sourceType, row) => {
        if (!/^https?:\/\//i.test(String(url || ''))) return;
        const item = reports.get(url) || { url, sourceFileIds: new Set(), sourceTypes: new Set(), sourceRows: [], findings: [] };
        if (sourceFile) item.sourceFileIds.add(sourceFile);
        if (sourceType) item.sourceTypes.add(sourceType);
        if (row && item.sourceRows.length < 25) item.sourceRows.push({ source_file: sourceFile, source_type: sourceType, row });
        reports.set(url, item);
    };
    Object.entries(data).forEach(([type, category]) => (category.sources || []).forEach((source) => source.rows.forEach((row) => {
        add(row.Address || row.URL || row['Source URL'] || row.Destination, source.name, type, row);
    })));
    Object.entries(analysis).forEach(([check, result]) => (result.urls || []).forEach((url) => {
        if (!reports.has(url)) add(url, '', '', null);
        const item = reports.get(url);
        if (item) item.findings.push({ check, count: (result.urls || []).filter((candidate) => candidate === url).length });
    }));
    return [...reports.values()].map((item) => ({
        url: item.url,
        sourceFileIds: [...item.sourceFileIds],
        reportData: { url: item.url, source_types: [...item.sourceTypes], source_rows: item.sourceRows, findings: item.findings },
    }));
};

// Define checklist categories and items as per the reference images
const CHECKLIST_CATEGORIES = [
    {
        id: 'indexation',
        name: 'Indexation Issues Checklist',
        color: 'blue',
        items: [
            { id: 'directory_pages', name: 'Directory Pages' },
            { id: 'post_tags', name: 'Post Tags' },
            { id: 'media_attachments', name: 'Media Attachments' },
            { id: 'authors', name: 'Authors' },
            { id: 'thin_empty', name: 'Thin or Empty Pages' },
            { id: 'parameters', name: 'Parameters' },
            { id: 'category_pages', name: 'Category Pages' },
            { id: 'pdf_pages', name: 'PDF Pages' },
            { id: 'search_result', name: 'Search Result Pages' }
        ]
    },
    {
        id: 'woocommerce',
        name: 'WooCommerce Issues Checklist',
        color: 'yellow',
        items: [
            { id: 'product_tags', name: 'Product Tags (WooCommerce)' },
            { id: 'account_pages', name: 'Account Pages' }
        ]
    },
    {
        id: 'url_issues',
        name: 'URL Issues Checklist',
        color: 'blue',
        items: [
            { id: 'redirect_301_internal', name: '301 Redirects (Internal)' },
            { id: 'redirect_404_internal', name: '404 Redirects (Internal)' },
            { id: 'uppercase_urls', name: 'Upper Case Urls' },
            { id: 'underscore_urls', name: 'Under Score Urls' },
            { id: 'over_115_chars', name: 'Over 115 Characters' },
            { id: 'redirect_301_external', name: '301 Redirects (External)' },
            { id: 'redirect_404_external', name: '404 Redirects (External)' },
            { id: 'params_internal', name: "Make Sure Parameters aren't used in Internal Links" },
            { id: 'trailing_issues', name: 'Look for Trailing Internal Linking Issues' },
            { id: 'non_trailing_issues', name: 'Look for Non Trailing Internal Linking Issues' },
            { id: 'spammy_comments', name: 'Make Sure No Spammy Comments are Approved' },
            { id: 'low_quality_links', name: "Make Sure the website doesn't Link to Low Quality Websites" },
            { id: 'redirect_chains', name: 'Check for Redirect Chains' }
        ]
    },
    {
        id: 'page_titles',
        name: 'Page Titles Checklist',
        color: 'blue',
        items: [
            { id: 'title_missing', name: 'Missing', showDetails: true },
            { id: 'title_duplicate', name: 'Duplicate', showDetails: true },
            { id: 'title_over_60', name: 'Over 60 Characters', showDetails: true },
            { id: 'title_below_30', name: 'Below 30 Characters', showDetails: true },
            { id: 'title_multiple', name: 'Multiple' },
            { id: 'title_branding', name: 'Extract Titles into sheet and look for inconsistent Title Tag Branding' },
            { id: 'title_over_optimized', name: 'Extract and Check for Over Optimized Title Tags' },
            { id: 'title_headings_compare', name: 'Compare Titles and Headings' }
        ]
    },
    {
        id: 'meta_descriptions',
        name: 'Meta Description Checklist',
        color: 'yellow',
        items: [
            { id: 'meta_missing', name: 'Missing', showDetails: true },
            { id: 'meta_duplicate', name: 'Duplicate', showDetails: true },
            { id: 'meta_over_155', name: 'Over 155 Characters', showDetails: true },
            { id: 'meta_below_70', name: 'Below 70 Characters', showDetails: true },
            { id: 'meta_multiple', name: 'Multiple' }
        ]
    },
    {
        id: 'h1_headings',
        name: 'Heading 1 Checklist',
        color: 'blue',
        items: [
            { id: 'h1_missing', name: 'Missing', showDetails: true },
            { id: 'h1_duplicate', name: 'Duplicate', showDetails: true },
            { id: 'h1_over_70', name: 'Over 70 Characters', showDetails: true },
            { id: 'h1_multiple', name: 'Multiple' }
        ]
    },
    {
        id: 'images',
        name: 'Images Checklist',
        color: 'yellow',
        items: [
            { id: 'images_over_100kb', name: 'Over 100 KB' },
            { id: 'images_missing_alt', name: 'Missing Alt Text' },
            { id: 'images_alt_over_100', name: 'Alt Over 100 Words' },
            { id: 'images_seo_optimized', name: 'Are Images Urls SEO Optimized?' }
        ]
    },
    {
        id: 'canonicals',
        name: 'Canonicals Checklist',
        color: 'blue',
        items: [
            { id: 'canonical_canonicalized', name: 'Canonicalized' },
            { id: 'canonical_missing', name: 'Missing' },
            { id: 'canonical_multiple', name: 'Multiple' },
            { id: 'canonical_non_indexable', name: 'Non Indexable' }
        ]
    },
    {
        id: 'structured_data',
        name: 'Structured Data Checklist',
        color: 'yellow',
        items: [
            { id: 'schema_errors', name: 'Errors' },
            { id: 'schema_missing', name: 'Missing' }
        ]
    }
];

// Analyze data and map to checklist items - now with detailed data for title/meta issues
const analyzeData = (data) => {
    const results = {};

    // Initialize all items with empty arrays
    CHECKLIST_CATEGORIES.forEach(cat => {
        cat.items.forEach(item => {
            results[item.id] = { count: 0, urls: [], details: [] };
        });
    });

    // Analyze internal_html data
    if (data.internal_html?.rows) {
        const rows = data.internal_html.rows;
        const indexableRows = rows.filter(r => r['Indexability'] === 'Indexable');

        // Page Titles - with details
        const missingTitles = indexableRows.filter(r => !r['Title 1'] || r['Title 1'].trim() === '');
        results.title_missing = {
            count: missingTitles.length,
            urls: missingTitles.map(r => r['Address']),
            details: missingTitles.map(r => ({
                url: r['Address'],
                value: r['Title 1'] || '(empty)',
                length: parseInt(r['Title 1 Length'] || '0', 10)
            }))
        };

        const longTitles = indexableRows.filter(r => parseInt(r['Title 1 Length'] || '0', 10) > 60);
        results.title_over_60 = {
            count: longTitles.length,
            urls: longTitles.map(r => r['Address']),
            details: longTitles.map(r => ({
                url: r['Address'],
                value: r['Title 1'],
                length: parseInt(r['Title 1 Length'] || '0', 10)
            }))
        };

        const shortTitles = indexableRows.filter(r => r['Title 1'] && parseInt(r['Title 1 Length'] || '0', 10) < 30);
        results.title_below_30 = {
            count: shortTitles.length,
            urls: shortTitles.map(r => r['Address']),
            details: shortTitles.map(r => ({
                url: r['Address'],
                value: r['Title 1'],
                length: parseInt(r['Title 1 Length'] || '0', 10)
            }))
        };

        // Find duplicate titles
        const titleCounts = {};
        indexableRows.forEach(r => {
            const title = r['Title 1']?.trim();
            if (title) {
                if (!titleCounts[title]) titleCounts[title] = [];
                titleCounts[title].push(r);
            }
        });
        const duplicateTitleRows = Object.entries(titleCounts)
            .filter(([_, rows]) => rows.length > 1)
            .flatMap(([title, rows]) => rows.map(r => ({ ...r, duplicateTitle: title })));

        results.title_duplicate = {
            count: duplicateTitleRows.length,
            urls: duplicateTitleRows.map(r => r['Address']),
            details: duplicateTitleRows.map(r => ({
                url: r['Address'],
                value: r['Title 1'],
                length: parseInt(r['Title 1 Length'] || '0', 10)
            }))
        };

        // Meta Descriptions - with details
        const missingMeta = indexableRows.filter(r => !r['Meta Description 1'] || r['Meta Description 1'].trim() === '');
        results.meta_missing = {
            count: missingMeta.length,
            urls: missingMeta.map(r => r['Address']),
            details: missingMeta.map(r => ({
                url: r['Address'],
                value: r['Meta Description 1'] || '(empty)',
                length: parseInt(r['Meta Description 1 Length'] || '0', 10)
            }))
        };

        const longMeta = indexableRows.filter(r => parseInt(r['Meta Description 1 Length'] || '0', 10) > 155);
        results.meta_over_155 = {
            count: longMeta.length,
            urls: longMeta.map(r => r['Address']),
            details: longMeta.map(r => ({
                url: r['Address'],
                value: r['Meta Description 1'],
                length: parseInt(r['Meta Description 1 Length'] || '0', 10)
            }))
        };

        const shortMeta = indexableRows.filter(r => r['Meta Description 1'] && parseInt(r['Meta Description 1 Length'] || '0', 10) < 70);
        results.meta_below_70 = {
            count: shortMeta.length,
            urls: shortMeta.map(r => r['Address']),
            details: shortMeta.map(r => ({
                url: r['Address'],
                value: r['Meta Description 1'],
                length: parseInt(r['Meta Description 1 Length'] || '0', 10)
            }))
        };

        // Find duplicate meta descriptions
        const metaCounts = {};
        indexableRows.forEach(r => {
            const meta = r['Meta Description 1']?.trim();
            if (meta) {
                if (!metaCounts[meta]) metaCounts[meta] = [];
                metaCounts[meta].push(r);
            }
        });
        const duplicateMetaRows = Object.entries(metaCounts)
            .filter(([_, rows]) => rows.length > 1)
            .flatMap(([meta, rows]) => rows);

        results.meta_duplicate = {
            count: duplicateMetaRows.length,
            urls: duplicateMetaRows.map(r => r['Address']),
            details: duplicateMetaRows.map(r => ({
                url: r['Address'],
                value: r['Meta Description 1'],
                length: parseInt(r['Meta Description 1 Length'] || '0', 10)
            }))
        };

        // H1 Headings - with details
        const missingH1 = indexableRows.filter(r => !r['H1-1'] || r['H1-1'].trim() === '');
        results.h1_missing = {
            count: missingH1.length,
            urls: missingH1.map(r => r['Address']),
            details: missingH1.map(r => ({
                url: r['Address'],
                value: r['H1-1'] || '(empty)',
                length: r['H1-1']?.length || 0
            }))
        };

        const longH1 = indexableRows.filter(r => r['H1-1'] && r['H1-1'].length > 70);
        results.h1_over_70 = {
            count: longH1.length,
            urls: longH1.map(r => r['Address']),
            details: longH1.map(r => ({
                url: r['Address'],
                value: r['H1-1'],
                length: r['H1-1']?.length || 0
            }))
        };

        // Find duplicate H1s
        const h1Counts = {};
        indexableRows.forEach(r => {
            const h1 = r['H1-1']?.trim();
            if (h1) {
                if (!h1Counts[h1]) h1Counts[h1] = [];
                h1Counts[h1].push(r);
            }
        });
        const duplicateH1Rows = Object.entries(h1Counts)
            .filter(([_, rows]) => rows.length > 1)
            .flatMap(([h1, rows]) => rows);

        results.h1_duplicate = {
            count: duplicateH1Rows.length,
            urls: duplicateH1Rows.map(r => r['Address']),
            details: duplicateH1Rows.map(r => ({
                url: r['Address'],
                value: r['H1-1'],
                length: r['H1-1']?.length || 0
            }))
        };

        // Multiple H1s
        const multipleH1 = indexableRows.filter(r => r['H1-2'] && r['H1-2'].trim() !== '');
        results.h1_multiple = {
            count: multipleH1.length,
            urls: multipleH1.map(r => r['Address']),
            details: []
        };

        // Multiple Titles
        const multipleTitles = indexableRows.filter(r => r['Title 2'] && r['Title 2'].trim() !== '');
        results.title_multiple = {
            count: multipleTitles.length,
            urls: multipleTitles.map(r => r['Address']),
            details: []
        };

        // Multiple Meta Descriptions
        const multipleMeta = indexableRows.filter(r => r['Meta Description 2'] && r['Meta Description 2'].trim() !== '');
        results.meta_multiple = {
            count: multipleMeta.length,
            urls: multipleMeta.map(r => r['Address']),
            details: []
        };

        // URL Issues
        results.uppercase_urls = {
            count: rows.filter(r => r['Address'] && r['Address'] !== r['Address'].toLowerCase()).length,
            urls: rows.filter(r => r['Address'] && r['Address'] !== r['Address'].toLowerCase()).map(r => r['Address']),
            details: []
        };

        results.underscore_urls = {
            count: rows.filter(r => {
                const path = r['Address']?.replace(/https?:\/\/[^\/]+/, '') || '';
                return path.includes('_');
            }).length,
            urls: rows.filter(r => {
                const path = r['Address']?.replace(/https?:\/\/[^\/]+/, '') || '';
                return path.includes('_');
            }).map(r => r['Address']),
            details: []
        };

        results.over_115_chars = {
            count: rows.filter(r => r['Address'] && r['Address'].length > 115).length,
            urls: rows.filter(r => r['Address'] && r['Address'].length > 115).map(r => r['Address']),
            details: []
        };

        results.params_internal = {
            count: rows.filter(r => r['Address'] && r['Address'].includes('?')).length,
            urls: rows.filter(r => r['Address'] && r['Address'].includes('?')).map(r => r['Address']),
            details: []
        };

        // Trailing slash issues
        results.trailing_issues = {
            count: rows.filter(r => {
                const url = r['Address'] || '';
                const path = url.replace(/https?:\/\/[^\/]+/, '');
                return path && !path.endsWith('/') && !path.includes('.');
            }).length,
            urls: rows.filter(r => {
                const url = r['Address'] || '';
                const path = url.replace(/https?:\/\/[^\/]+/, '');
                return path && !path.endsWith('/') && !path.includes('.');
            }).map(r => r['Address']),
            details: []
        };

        // Redirects
        results.redirect_301_internal = {
            count: rows.filter(r => parseInt(r['Status Code'] || '0', 10) === 301).length,
            urls: rows.filter(r => parseInt(r['Status Code'] || '0', 10) === 301).map(r => r['Address']),
            details: []
        };

        results.redirect_404_internal = {
            count: rows.filter(r => parseInt(r['Status Code'] || '0', 10) === 404).length,
            urls: rows.filter(r => parseInt(r['Status Code'] || '0', 10) === 404).map(r => r['Address']),
            details: []
        };

        // Indexation Issues - detect by URL patterns
        results.directory_pages = {
            count: rows.filter(r => r['Address']?.includes('/directory/') || r['Address']?.includes('/listings/')).length,
            urls: rows.filter(r => r['Address']?.includes('/directory/') || r['Address']?.includes('/listings/')).map(r => r['Address']),
            details: []
        };

        results.post_tags = {
            count: rows.filter(r => r['Address']?.includes('/tag/')).length,
            urls: rows.filter(r => r['Address']?.includes('/tag/')).map(r => r['Address']),
            details: []
        };

        results.media_attachments = {
            count: rows.filter(r => r['Address']?.includes('/attachment/')).length,
            urls: rows.filter(r => r['Address']?.includes('/attachment/')).map(r => r['Address']),
            details: []
        };

        results.authors = {
            count: rows.filter(r => r['Address']?.includes('/author/')).length,
            urls: rows.filter(r => r['Address']?.includes('/author/')).map(r => r['Address']),
            details: []
        };

        results.thin_empty = {
            count: rows.filter(r => parseInt(r['Word Count'] || '0', 10) < 100 && r['Indexability'] === 'Indexable').length,
            urls: rows.filter(r => parseInt(r['Word Count'] || '0', 10) < 100 && r['Indexability'] === 'Indexable').map(r => r['Address']),
            details: []
        };

        results.parameters = {
            count: rows.filter(r => r['Indexability'] === 'Indexable' && r['Address']?.includes('?')).length,
            urls: rows.filter(r => r['Indexability'] === 'Indexable' && r['Address']?.includes('?')).map(r => r['Address']),
            details: []
        };

        results.category_pages = {
            count: rows.filter(r => r['Address']?.includes('/category/')).length,
            urls: rows.filter(r => r['Address']?.includes('/category/')).map(r => r['Address']),
            details: []
        };

        results.pdf_pages = {
            count: rows.filter(r => r['Address']?.toLowerCase().endsWith('.pdf')).length,
            urls: rows.filter(r => r['Address']?.toLowerCase().endsWith('.pdf')).map(r => r['Address']),
            details: []
        };

        results.search_result = {
            count: rows.filter(r => r['Address']?.includes('/search/') || r['Address']?.includes('?s=')).length,
            urls: rows.filter(r => r['Address']?.includes('/search/') || r['Address']?.includes('?s=')).map(r => r['Address']),
            details: []
        };

        // WooCommerce
        results.product_tags = {
            count: rows.filter(r => r['Address']?.includes('/product-tag/')).length,
            urls: rows.filter(r => r['Address']?.includes('/product-tag/')).map(r => r['Address']),
            details: []
        };

        results.account_pages = {
            count: rows.filter(r => r['Address']?.includes('/my-account/')).length,
            urls: rows.filter(r => r['Address']?.includes('/my-account/')).map(r => r['Address']),
            details: []
        };
    }

    // Analyze structured data
    if (data.structured_data?.rows) {
        const rows = data.structured_data.rows;

        results.schema_errors = {
            count: rows.filter(r => parseInt(r['Errors'] || '0', 10) > 0).length,
            urls: rows.filter(r => parseInt(r['Errors'] || '0', 10) > 0).map(r => r['Address']),
            details: []
        };

        results.schema_missing = {
            count: rows.filter(r => r['Indexability'] === 'Indexable' && parseInt(r['Total Types'] || '0', 10) === 0).length,
            urls: rows.filter(r => r['Indexability'] === 'Indexable' && parseInt(r['Total Types'] || '0', 10) === 0).map(r => r['Address']),
            details: []
        };
    }

    // Analyze canonicals
    if (data.canonicals?.rows) {
        const rows = data.canonicals.rows;

        results.canonical_missing = {
            count: rows.filter(r => r['Indexability'] === 'Indexable' && (!r['Canonical Link Element 1'] || r['Canonical Link Element 1'].trim() === '')).length,
            urls: rows.filter(r => r['Indexability'] === 'Indexable' && (!r['Canonical Link Element 1'] || r['Canonical Link Element 1'].trim() === '')).map(r => r['Address']),
            details: []
        };

        results.canonical_canonicalized = {
            count: rows.filter(r => {
                const canonical = r['Canonical Link Element 1'] || '';
                const address = r['Address'] || '';
                return canonical && canonical !== address;
            }).length,
            urls: rows.filter(r => {
                const canonical = r['Canonical Link Element 1'] || '';
                const address = r['Address'] || '';
                return canonical && canonical !== address;
            }).map(r => r['Address']),
            details: []
        };

        results.canonical_non_indexable = {
            count: rows.filter(r => r['Indexability'] === 'Non-Indexable').length,
            urls: rows.filter(r => r['Indexability'] === 'Non-Indexable').map(r => r['Address']),
            details: []
        };
    }

    // Analyze images - ONLY if we have images data with alt text column
    if (data.images?.rows) {
        const rows = data.images.rows;

        // Check if Alt Text column exists in the data
        const hasAltTextColumn = rows.length > 0 && 'Alt Text 1' in rows[0];

        results.images_over_100kb = {
            count: rows.filter(r => parseInt(r['Size (Bytes)'] || r['Size (bytes)'] || '0', 10) > 102400).length,
            urls: rows.filter(r => parseInt(r['Size (Bytes)'] || r['Size (bytes)'] || '0', 10) > 102400).map(r => r['Address']),
            details: []
        };

        // Only count missing alt text if the column exists
        if (hasAltTextColumn) {
            results.images_missing_alt = {
                count: rows.filter(r => !r['Alt Text 1'] || r['Alt Text 1'].trim() === '').length,
                urls: rows.filter(r => !r['Alt Text 1'] || r['Alt Text 1'].trim() === '').map(r => r['Address']),
                details: []
            };

            results.images_alt_over_100 = {
                count: rows.filter(r => r['Alt Text 1'] && r['Alt Text 1'].split(/\s+/).length > 100).length,
                urls: rows.filter(r => r['Alt Text 1'] && r['Alt Text 1'].split(/\s+/).length > 100).map(r => r['Address']),
                details: []
            };
        } else {
            // Alt text column doesn't exist - set to 0
            results.images_missing_alt = { count: 0, urls: [], details: [] };
            results.images_alt_over_100 = { count: 0, urls: [], details: [] };
        }
    }

    // Analyze external links
    if (data.external?.rows) {
        const rows = data.external.rows;

        results.redirect_301_external = {
            count: rows.filter(r => parseInt(r['Status Code'] || '0', 10) === 301).length,
            urls: rows.filter(r => parseInt(r['Status Code'] || '0', 10) === 301).map(r => r['Destination'] || r['Address']),
            details: []
        };

        results.redirect_404_external = {
            count: rows.filter(r => parseInt(r['Status Code'] || '0', 10) === 404).length,
            urls: rows.filter(r => parseInt(r['Status Code'] || '0', 10) === 404).map(r => r['Destination'] || r['Address']),
            details: []
        };
    }

    return results;
};

// Component to render detailed table for title/meta/h1 issues
const DetailedIssueTable = ({ details, type, itemId, tablePage, setTablePage }) => {
    const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
    if (!details || details.length === 0) return null;

    const currentPage = Math.min(tablePage?.[itemId] || 1, Math.ceil(details.length / pageSize));
    const startIdx = (currentPage - 1) * pageSize;
    const endIdx = startIdx + pageSize;
    const goTo = (page) => setTablePage(prev => ({ ...prev, [itemId]: page }));
    const paginatedDetails = details.slice(startIdx, endIdx);

    const getLabel = () => {
        switch (type) {
            case 'title': return 'Title';
            case 'meta': return 'Meta Description';
            case 'h1': return 'H1';
            default: return 'Value';
        }
    };

    return (
        <div>
            <table className="sf-detail-table">
                <thead>
                    <tr>
                        <th className="sf-col-url">URL</th>
                        <th>{getLabel()}</th>
                        <th className="sf-col-length">Length</th>
                    </tr>
                </thead>
                <tbody>
                    {paginatedDetails.map((item, idx) => (
                        <tr key={idx}>
                            <td data-label="URL">
                                <a href={item.url} target="_blank" rel="noopener noreferrer" className="sf-link">
                                    <span>{item.url}</span>
                                    <ExternalLink className="w-3 h-3 flex-shrink-0" />
                                </a>
                            </td>
                            <td data-label={getLabel()}>
                                <span className={item.value === '(empty)' ? 'sf-empty-value' : ''}>
                                    {item.value?.substring(0, 100)}{item.value?.length > 100 ? '...' : ''}
                                </span>
                            </td>
                            <td data-label="Length" className={`sf-col-length ${item.length === 0 ? 'sf-len-empty' :
                                item.length > 60 && type === 'title' ? 'sf-len-long' :
                                    item.length > 155 && type === 'meta' ? 'sf-len-long' :
                                        item.length > 70 && type === 'h1' ? 'sf-len-long' :
                                            ''
                                }`}>
                                {item.length}
                            </td>
                        </tr>
                    ))}
                </tbody>
            </table>
            <div className="sf-pager" onClick={(e) => e.stopPropagation()}>
                <Pager
                    page={currentPage}
                    pageSize={pageSize}
                    total={details.length}
                    onPage={goTo}
                    onPageSize={(size) => { setPageSize(size); goTo(1); }}
                />
            </div>
        </div>
    );
};

const ScreamingFrogAnalyzer = () => {
    const { user } = useAuth();
    const { project: selectedProject } = useProjectSelection();
    const [uploadedFiles, setUploadedFiles] = useState({});
    const uploadedFilesRef = useRef({});
    const [parsedData, setParsedData] = useState({});
    const [analysisResults, setAnalysisResults] = useState(null);
    const [isAnalyzing, setIsAnalyzing] = useState(false);
    const [expandedItems, setExpandedItems] = useState({});
    const [checkedItems, setCheckedItems] = useState({});
    const [showUploadSection, setShowUploadSection] = useState(true);
    const [urlPages, setUrlPages] = useState({}); // Pagination state per URL list
    const [tablePage, setTablePage] = useState({}); // Pagination state for detailed tables
    const [markedUrls, setMarkedUrls] = useState({}); // Track marked URLs per issue: { issueId: { url: true } }
    const [fileErrors, setFileErrors] = useState([]);
    const [persistenceMessage, setPersistenceMessage] = useState('');
    const [urlPageSizes, setUrlPageSizes] = useState({});
    const STORAGE_KEY = 'screaming_frog_analysis';

    // Load from localStorage on mount
    useEffect(() => {
        try {
            const saved = localStorage.getItem(STORAGE_KEY);
            if (saved) {
                const data = JSON.parse(saved);
                if (data.analysisResults) setAnalysisResults(data.analysisResults);
                if (data.checkedItems) setCheckedItems(data.checkedItems);
                if (data.markedUrls) setMarkedUrls(data.markedUrls);
                if (data.analysisResults) setShowUploadSection(false);
            }
        } catch (e) {
            console.error('Failed to load saved analysis:', e);
        }
    }, []);

    // Save to localStorage when data changes
    useEffect(() => {
        if (analysisResults) {
            try {
                localStorage.setItem(STORAGE_KEY, JSON.stringify({
                    analysisResults,
                    checkedItems,
                    markedUrls,
                    savedAt: new Date().toISOString()
                }));
            } catch (e) {
                console.error('Failed to save analysis:', e);
            }
        }
    }, [analysisResults, checkedItems, markedUrls]);

    // Toggle a single URL as marked
    const toggleUrlMark = useCallback((issueId, url) => {
        setMarkedUrls(prev => {
            const issueMarks = prev[issueId] || {};
            return {
                ...prev,
                [issueId]: {
                    ...issueMarks,
                    [url]: !issueMarks[url]
                }
            };
        });
    }, []);

    // Mark all URLs in an issue as done
    const markAllUrlsDone = useCallback((issueId, urls) => {
        setMarkedUrls(prev => {
            const newMarks = {};
            urls.forEach(url => { newMarks[url] = true; });
            return {
                ...prev,
                [issueId]: newMarks
            };
        });
    }, []);

    // Get count of marked URLs for an issue
    const getMarkedCount = useCallback((issueId) => {
        const marks = markedUrls[issueId] || {};
        return Object.values(marks).filter(Boolean).length;
    }, [markedUrls]);

    // Clear saved data
    const clearSavedData = useCallback(() => {
        localStorage.removeItem(STORAGE_KEY);
        setMarkedUrls({});
    }, []);

    const addFiles = useCallback(async (files) => {
        const completed = await Promise.all(files.map(readCsvFile));
        const failures = completed.filter((item) => item.error).map((item) => ({ name: item.name, reason: item.error }));
        const accepted = completed.filter((item) => !item.error);
        if (failures.length) setFileErrors((previous) => [...previous, ...failures]);
        if (!accepted.length) return;
        const next = { ...uploadedFilesRef.current };
        accepted.forEach((file) => { next[file.name] = file; });
        uploadedFilesRef.current = next;
        setUploadedFiles(next);
        setParsedData(mergeFilesIntoParsedData(next));
    }, []);

    const handleFileUpload = useCallback((event) => {
        void addFiles(Array.from(event.target.files || []));
        event.target.value = '';
    }, [addFiles]);

    const handleDrop = useCallback((event) => {
        event.preventDefault();
        void addFiles(Array.from(event.dataTransfer.files).filter(f => f.name.toLowerCase().endsWith('.csv')));
    }, [addFiles]);

    const handleDragOver = useCallback((event) => {
        event.preventDefault();
    }, []);

    const runAnalysis = useCallback(async () => {
        setIsAnalyzing(true);
        setPersistenceMessage('');
        try {
            const results = analyzeData(parsedData);
            setAnalysisResults(results);
            setShowUploadSection(false); // Collapse upload section after analysis
            const reports = buildUrlReports(parsedData, results);
            if (!selectedProject?.id) {
                setPersistenceMessage('Analysis completed, but select a project to save this URL report.');
            } else if (!user?.id) {
                setPersistenceMessage('Analysis completed, but sign in to save this URL report.');
            } else if (!reports.length) {
                setPersistenceMessage('Analysis completed; no valid URL-level records were available to save.');
            } else {
                const response = await fetch('/api/tech-seo/screaming-frog/url-reports', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${getSessionToken()}` },
                    body: JSON.stringify({ projectId: selectedProject.id, scanId: createScanId(), reports }),
                });
                const payload = await response.json().catch(() => ({}));
                if (!response.ok) throw new Error(payload.error || 'Could not save the Screaming Frog URL report.');
                setPersistenceMessage(`Saved ${payload.savedUrls} URL reports for scan ${payload.scanId}.`);
            }
        } catch (error) {
            console.error('Screaming Frog URL report persistence failed:', error);
            setPersistenceMessage(`Analysis completed, but database saving failed: ${error?.message || 'Unknown error'}`);
        } finally {
            setIsAnalyzing(false);
        }
    }, [parsedData, selectedProject?.id, user?.id]);

    const removeFile = useCallback((fileName) => {
        const fileInfo = uploadedFiles[fileName];
        const remaining = { ...uploadedFilesRef.current };
        delete remaining[fileName];
        uploadedFilesRef.current = remaining;
        setUploadedFiles(remaining);

        if (fileInfo) {
            setParsedData(mergeFilesIntoParsedData(remaining));
        }
    }, [uploadedFiles]);

    const clearAll = useCallback(() => {
        setUploadedFiles({});
        uploadedFilesRef.current = {};
        setParsedData({});
        setAnalysisResults(null);
        setCheckedItems({});
        setMarkedUrls({});
        setFileErrors([]);
        setPersistenceMessage('');
        clearSavedData();
    }, [clearSavedData]);

    const toggleExpand = useCallback((itemId) => {
        setExpandedItems(prev => ({
            ...prev,
            [itemId]: !prev[itemId]
        }));
    }, []);

    const toggleCheck = useCallback((itemId) => {
        setCheckedItems(prev => ({
            ...prev,
            [itemId]: !prev[itemId]
        }));
    }, []);

    const stats = useMemo(() => {
        if (!analysisResults) return null;

        let totalIssues = 0;
        let totalUrls = 0;

        CHECKLIST_CATEGORIES.forEach(cat => {
            cat.items.forEach(item => {
                const result = analysisResults[item.id];
                if (result && result.count > 0) {
                    totalIssues++;
                    totalUrls += result.count;
                }
            });
        });

        return { totalIssues, totalUrls };
    }, [analysisResults]);

    // Export CSV matching the reference image format with category headers and status column
    const exportCSV = useCallback(() => {
        if (!analysisResults) return;

        const rows = [];

        // Add title row
        rows.push(['Website Audit Checklist', '', '', '']);
        rows.push(['', '', '', '']);

        CHECKLIST_CATEGORIES.forEach(cat => {
            // Add category header row (matching reference: colored header row)
            rows.push([cat.name, '', 'Issues', 'Status']);

            // Add items under this category
            cat.items.forEach(item => {
                const result = analysisResults[item.id];
                rows.push([
                    item.name,
                    '',
                    result?.count || '',
                    checkedItems[item.id] ? 'Checked' : 'Not Checked'
                ]);
            });

            // Add empty row between categories
            rows.push(['', '', '', '']);
        });

        const csvContent = rows
            .map(row => row.map(cell => `"${String(cell).replace(/"/g, '""')}"`).join(','))
            .join('\n');

        const blob = new Blob([csvContent], { type: 'text/csv' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `website-audit-checklist-${new Date().toISOString().split('T')[0]}.csv`;
        a.click();
        URL.revokeObjectURL(url);
    }, [analysisResults, checkedItems]);

    // Export PDF similar to EEAT export
    const exportLegacyPDF = useCallback(() => {
        if (!analysisResults) return;

        const doc = new jsPDF();
        const totalChecks = CHECKLIST_CATEGORIES.reduce((sum, cat) => sum + cat.items.length, 0);
        const checkedCount = Object.values(checkedItems).filter(Boolean).length;
        const issuesFound = stats?.totalIssues || 0;
        const urlsAffected = stats?.totalUrls || 0;

        // Emerald gradient header
        doc.setFillColor(5, 150, 105); // emerald-600
        doc.rect(0, 0, 210, 45, 'F');
        doc.setFillColor(20, 184, 166); // teal-500
        doc.rect(100, 0, 110, 45, 'F');

        // Title
        doc.setTextColor(255, 255, 255);
        doc.setFontSize(22);
        doc.setFont('helvetica', 'bold');
        doc.text('Website Audit Checklist', 14, 18);

        // Subtitle
        doc.setFontSize(11);
        doc.setFont('helvetica', 'normal');
        doc.text('Screaming Frog Analysis Report', 14, 28);
        doc.text(`Generated: ${new Date().toLocaleDateString()}`, 14, 36);

        // Stats box on the right
        doc.setFillColor(255, 255, 255);
        doc.roundedRect(145, 8, 55, 30, 3, 3, 'F');
        doc.setTextColor(5, 150, 105);
        doc.setFontSize(20);
        doc.setFont('helvetica', 'bold');
        doc.text(`${issuesFound}`, 172, 20, { align: 'center' });
        doc.setFontSize(9);
        doc.setTextColor(100, 116, 139);
        doc.text('Issues Found', 172, 30, { align: 'center' });

        // Summary stats section
        doc.setTextColor(0, 0, 0);
        doc.setFontSize(12);
        doc.setFont('helvetica', 'bold');
        doc.text('Summary', 14, 58);

        // Stats boxes
        doc.setFillColor(5, 150, 105); // emerald
        doc.roundedRect(14, 62, 45, 20, 2, 2, 'F');
        doc.setFillColor(249, 115, 22); // orange
        doc.roundedRect(65, 62, 45, 20, 2, 2, 'F');
        doc.setFillColor(20, 184, 166); // teal
        doc.roundedRect(116, 62, 45, 20, 2, 2, 'F');
        doc.setFillColor(139, 92, 246); // violet
        doc.roundedRect(167, 62, 35, 20, 2, 2, 'F');

        doc.setTextColor(255, 255, 255);
        doc.setFontSize(10);
        doc.text(`${CHECKLIST_CATEGORIES.length} Categories`, 37, 75, { align: 'center' });
        doc.text(`${totalChecks} Checks`, 87, 75, { align: 'center' });
        doc.text(`${urlsAffected} URLs`, 138, 75, { align: 'center' });
        doc.text(`${checkedCount} Done`, 184, 75, { align: 'center' });

        // Build table data with category headers
        const tableData = [];
        CHECKLIST_CATEGORIES.forEach(cat => {
            // Category header row
            tableData.push([
                {
                    content: cat.name, colSpan: 3, styles: {
                        fillColor: cat.color === 'blue' ? [6, 182, 212] : [252, 211, 77],
                        textColor: cat.color === 'blue' ? [255, 255, 255] : [0, 0, 0],
                        fontStyle: 'bold',
                        halign: 'center'
                    }
                }
            ]);

            // Items
            cat.items.forEach(item => {
                const result = analysisResults[item.id];
                const hasIssues = result && result.count > 0;
                const isChecked = checkedItems[item.id];
                tableData.push([
                    item.name,
                    result?.count || 0,
                    isChecked ? 'Checked' : 'Not Checked'
                ]);
            });
        });

        autoTable(doc, {
            startY: 90,
            head: [['Check Item', 'Issues', 'Status']],
            body: tableData,
            theme: 'grid',
            headStyles: {
                fillColor: [5, 150, 105],
                textColor: 255,
                fontStyle: 'bold',
                fontSize: 10
            },
            bodyStyles: { fontSize: 9 },
            columnStyles: {
                0: { cellWidth: 'auto' },
                1: { cellWidth: 25, halign: 'center' },
                2: { cellWidth: 35, halign: 'center' }
            },
            didParseCell: (data) => {
                // Color Status column
                if (data.column.index === 2 && data.section === 'body') {
                    if (data.cell.raw === 'Checked') {
                        data.cell.styles.textColor = [16, 185, 129];
                    } else {
                        data.cell.styles.textColor = [156, 163, 175];
                    }
                }
                // Color Issues column if has issues
                if (data.column.index === 1 && data.section === 'body') {
                    const val = parseInt(data.cell.raw) || 0;
                    if (val > 0) {
                        data.cell.styles.textColor = [239, 68, 68]; // red
                        data.cell.styles.fontStyle = 'bold';
                    }
                }
            }
        });

        // Footer
        const pageCount = doc.internal.getNumberOfPages();
        for (let i = 1; i <= pageCount; i++) {
            doc.setPage(i);
            doc.setFontSize(8);
            doc.setTextColor(150, 150, 150);
            doc.text(`SemanticsX - Website Audit Report | Page ${i} of ${pageCount}`, 105, 290, { align: 'center' });
        }

        doc.save(`website-audit-report-${new Date().toISOString().slice(0, 10)}.pdf`);
    }, [analysisResults, checkedItems, stats]);

    const exportPDF = useCallback(() => {
        if (!analysisResults) return;
        try {
            downloadScreamingFrogPdf({
                analysisResults,
                categories: CHECKLIST_CATEGORIES,
                checkedItems,
                user
            });
        } catch (pdfError) {
            console.error('Professional Screaming Frog report failed; using compatibility exporter.', pdfError);
            exportLegacyPDF();
        }
    }, [analysisResults, checkedItems, user, exportLegacyPDF]);

    const fileCount = Object.keys(uploadedFiles).length;
    const hasData = Object.keys(parsedData).length > 0;

    // Helper to determine detail type for an item
    const getDetailType = (itemId) => {
        if (itemId.startsWith('title_')) return 'title';
        if (itemId.startsWith('meta_')) return 'meta';
        if (itemId.startsWith('h1_')) return 'h1';
        return null;
    };

    return (
        <div className="sf-page">
            {/* ─── Hero Header ─── */}
            <div className="sf-hero">
                <div className="sf-title flex items-center gap-3">
                    <FileSearch className="w-5 h-5" />
                    <div>
                        <h1 className="font-display">Screaming Frog Analyzer</h1>
                        <p className="sf-description">
                            Upload your Screaming Frog CSV exports to analyze SEO issues and generate a comprehensive audit report.
                        </p>
                    </div>
                </div>
            </div>

            <div className="mt-5">
                {/* Upload Section - Collapsible after analysis */}
                <div className={`sf-card mb-5 overflow-hidden ${analysisResults && !showUploadSection ? 'p-0' : ''}`}>
                    {/* Collapsible Header */}
                    <button
                        onClick={() => setShowUploadSection(!showUploadSection)}
                        className={`sf-card-header w-full flex items-center justify-between ${analysisResults ? 'cursor-pointer' : 'cursor-default'}`}
                    >
                        <div className="flex items-center gap-3">
                            <div className="sf-tile">
                                <Upload className="w-5 h-5" />
                            </div>
                            <div className="text-left">
                                <h2 className="sf-card-title">Upload CSV Files</h2>
                                {analysisResults && !showUploadSection && fileCount > 0 && (
                                    <p className="sf-card-note">{fileCount} file(s) uploaded • Click to expand</p>
                                )}
                            </div>
                        </div>
                        {analysisResults && (
                            <div className="flex items-center gap-2">
                                {fileCount > 0 && !showUploadSection && (
                                    <span className="admin-badge badge-professional">
                                        {fileCount} files
                                    </span>
                                )}
                                <div className="sf-chevron">
                                    {showUploadSection ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                                </div>
                            </div>
                        )}
                    </button>

                    {/* Upload Content - Hidden when collapsed after analysis */}
                    {(showUploadSection || !analysisResults) && (
                        <div className={analysisResults ? 'sf-upload-body sf-upload-body-divided' : 'sf-upload-body'}>
                            <div
                                className="sf-dropzone"
                                onDrop={handleDrop}
                                onDragOver={handleDragOver}
                                onClick={() => document.getElementById('csv-upload').click()}
                                role="button"
                                tabIndex={0}
                                onKeyDown={(e) => {
                                    if (e.key !== 'Enter' && e.key !== ' ') return;
                                    e.preventDefault();
                                    document.getElementById('csv-upload').click();
                                }}
                            >
                                <input
                                    type="file"
                                    id="csv-upload"
                                    accept=".csv"
                                    multiple
                                    onChange={handleFileUpload}
                                    className="hidden"
                                />
                                <div className="sf-dropzone-icon">
                                    <Upload className="w-6 h-6" />
                                </div>
                                <p className="sf-dropzone-title">Drag &amp; drop CSV files here, or click to browse</p>
                                <p>
                                    <span className="font-semibold">Required files:</span> issues_overview_report.csv, internal_html.csv, external_html.csv
                                </p>
                                <p>
                                    page_titles.csv, meta_description.csv, h1.csv, images.csv, canonicals.csv, structured_data.csv
                                </p>
                            </div>


                            {fileErrors.length > 0 && (
                                <div className="sf-notice sf-notice-warn mt-4">
                                    {fileErrors.map((file) => <p key={`${file.name}-${file.reason}`}>{file.name}: {file.reason}</p>)}
                                </div>
                            )}

                            {/* Uploaded Files List */}
                            {fileCount > 0 && (
                                <div className="mt-5">
                                    <div className="flex items-center justify-between gap-3 mb-3">
                                        <h3 className="sf-subheading">Uploaded Files ({fileCount})</h3>
                                        <button type="button" onClick={clearAll} className="ui-button ui-button-danger">
                                            <Trash2 className="w-4 h-4" />
                                            Clear All
                                        </button>
                                    </div>
                                    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                                        {Object.values(uploadedFiles).map(file => (
                                            <div key={file.name} className="sf-file">
                                                <FileText className="sf-file-icon w-4 h-4" />
                                                <div className="min-w-0 flex-1">
                                                    <p className="sf-file-name" title={file.name}>{file.name}</p>
                                                    <p className="sf-file-meta">
                                                        {file.type !== 'unknown' ? file.type.replace(/_/g, ' ') : 'Unknown format'} • {file.rowCount} rows
                                                    </p>
                                                </div>
                                                <button
                                                    type="button"
                                                    onClick={(e) => { e.stopPropagation(); removeFile(file.name); }}
                                                    className="sf-btn-icon"
                                                    aria-label={`Remove ${file.name}`}
                                                >
                                                    <X className="w-4 h-4" />
                                                </button>
                                            </div>
                                        ))}
                                    </div>

                                    {/* Analyze Button */}
                                    <button
                                        type="button"
                                        onClick={runAnalysis}
                                        disabled={!hasData || isAnalyzing}
                                        className="ui-button ui-button-primary sf-run"
                                    >
                                        {isAnalyzing ? (
                                            <>
                                                <RefreshCw className="w-4 h-4 animate-spin" />
                                                Analyzing...
                                            </>
                                        ) : (
                                            <>
                                                <Sparkles className="w-4 h-4" />
                                                Run Analysis
                                            </>
                                        )}
                                    </button>
                                </div>
                            )}
                        </div>
                    )}
                </div>

                {/* Results */}
                {analysisResults && (
                    <>
                        {persistenceMessage && (
                            <div className={`sf-notice mb-5 ${persistenceMessage.startsWith('Saved') ? 'sf-notice-ok' : 'sf-notice-warn'}`} role="status">
                                {persistenceMessage}
                            </div>
                        )}

                        <div className="sf-stats">
                            {[
                                { label: 'Total Categories', value: CHECKLIST_CATEGORIES.length, hint: 'Audit areas', Icon: ListChecks, tone: 'neutral' },
                                { label: 'Total Checks', value: CHECKLIST_CATEGORIES.reduce((sum, cat) => sum + cat.items.length, 0), hint: 'Across all categories', Icon: CheckCircle, tone: 'neutral' },
                                { label: 'Issues Found', value: stats?.totalIssues || 0, hint: 'Checks with issues', Icon: AlertTriangle, tone: stats?.totalIssues ? 'danger' : 'ok' },
                                { label: 'URLs Affected', value: stats?.totalUrls?.toLocaleString() || 0, hint: 'Summed over all checks', Icon: Target, tone: stats?.totalUrls ? 'warn' : 'ok' },
                            ].map(({ label, value, hint, Icon, tone }) => (
                                <div key={label} className={`sf-stat sf-stat-${tone}`}>
                                    <div className="sf-stat-head">
                                        <p className="sf-stat-label">{label}</p>
                                        <span className="sf-stat-icon"><Icon className="w-4 h-4" /></span>
                                    </div>
                                    <p className="sf-stat-value">{value}</p>
                                    <p className="sf-stat-hint">{hint}</p>
                                </div>
                            ))}
                        </div>

                        <div className="sf-toolbar">
                            <h2 className="sf-heading">
                                <FileSearch className="w-5 h-5" />
                                Audit Checklist
                            </h2>
                            <div className="sf-exports">
                                <button type="button" onClick={exportCSV} className="ui-button ui-button-secondary">
                                    <FileSpreadsheet className="w-4 h-4" />
                                    Export CSV
                                </button>
                                <button type="button" onClick={exportPDF} className="ui-button ui-button-primary">
                                    <Download className="w-4 h-4" />
                                    Export PDF
                                </button>
                            </div>
                        </div>

                        <div className="sf-categories">
                            {CHECKLIST_CATEGORIES.map((category) => {
                                const failing = category.items.filter(item => analysisResults[item.id]?.count > 0).length;
                                return (
                                    <section key={category.id} className="sf-category" aria-label={category.name}>
                                        <header className="sf-category-header">
                                            <h3>{category.name}</h3>
                                            <span className={`admin-badge ${failing ? 'badge-error' : 'badge-professional'}`}>
                                                {failing ? `${failing} of ${category.items.length} with issues` : 'No issues'}
                                            </span>
                                        </header>
                                        <table className="sf-table">
                                            <thead>
                                                <tr>
                                                    <th className="sf-col-check"><span className="sr-only">Reviewed</span></th>
                                                    <th>Check</th>
                                                    <th className="sf-col-count">Issues</th>
                                                </tr>
                                            </thead>
                                            <tbody>
                                                {category.items.map((item) => {
                                                    const result = analysisResults[item.id];
                                                    const hasIssues = result && result.count > 0;
                                                    const isExpanded = expandedItems[item.id];
                                                    const isChecked = checkedItems[item.id];
                                                    const detailType = getDetailType(item.id);
                                                    const hasDetails = item.showDetails && result?.details?.length > 0;

                                                    return (
                                                        <React.Fragment key={item.id}>
                                                            <tr className={`sf-row ${hasIssues ? 'sf-row-issue' : ''} ${isExpanded && hasIssues ? 'sf-row-open' : ''}`}>
                                                                <td className="sf-col-check">
                                                                    <button
                                                                        type="button"
                                                                        onClick={() => toggleCheck(item.id)}
                                                                        className={`sf-btn-check ${isChecked ? 'is-on' : ''}`}
                                                                        aria-pressed={Boolean(isChecked)}
                                                                        aria-label={`Mark "${item.name}" as reviewed`}
                                                                    >
                                                                        {isChecked && <Check className="w-3 h-3" />}
                                                                    </button>
                                                                </td>
                                                                <td
                                                                    className={`sf-name ${isChecked ? 'sf-name-done' : ''}`}
                                                                    onClick={() => hasIssues && toggleExpand(item.id)}
                                                                >
                                                                    {hasIssues ? (
                                                                        // The click bubbles to the cell, which toggles the row.
                                                                        <button type="button" className="sf-btn-row" aria-expanded={Boolean(isExpanded)}>
                                                                            {isExpanded ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
                                                                            <span>{item.name}</span>
                                                                        </button>
                                                                    ) : (
                                                                        <span className="sf-name-static">{item.name}</span>
                                                                    )}
                                                                </td>
                                                                <td className="sf-col-count">
                                                                    <span className={`sf-count ${hasIssues ? 'sf-count-issue' : ''}`}>{result?.count || 0}</span>
                                                                </td>
                                                            </tr>

                                                            {/* Expanded Details */}
                                                            {isExpanded && hasIssues && (
                                                                <tr className="sf-expanded">
                                                                    <td colSpan="3">
                                                                        <div className="sf-scroll">
                                                                            {hasDetails ? (
                                                                                <DetailedIssueTable
                                                                                    details={result.details}
                                                                                    type={detailType}
                                                                                    itemId={item.id}
                                                                                    tablePage={tablePage}
                                                                                    setTablePage={setTablePage}
                                                                                />
                                                                            ) : (
                                                                                <div>
                                                                                    <p className="sf-url-title">
                                                                                        Affected URLs ({result.urls.length}):
                                                                                    </p>
                                                                                    {(() => {
                                                                                        const pageSize = urlPageSizes[item.id] || DEFAULT_PAGE_SIZE;
                                                                                        const currentPage = Math.min(urlPages[item.id] || 1, Math.max(1, Math.ceil(result.urls.length / pageSize)));
                                                                                        const startIdx = (currentPage - 1) * pageSize;
                                                                                        const endIdx = startIdx + pageSize;
                                                                                        const paginatedUrls = result.urls.slice(startIdx, endIdx);

                                                                                        return (
                                                                                            <>
                                                                                                {/* Mark all done button */}
                                                                                                <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                                                                                                    <span className="sf-url-progress">
                                                                                                        {getMarkedCount(item.id)} of {result.urls.length} marked as done
                                                                                                    </span>
                                                                                                    <button
                                                                                                        type="button"
                                                                                                        onClick={(e) => {
                                                                                                            e.stopPropagation();
                                                                                                            markAllUrlsDone(item.id, result.urls);
                                                                                                        }}
                                                                                                        className="ui-button ui-button-secondary"
                                                                                                    >
                                                                                                        <Check className="w-3.5 h-3.5" /> Mark all done
                                                                                                    </button>
                                                                                                </div>
                                                                                                <ul className="sf-url-list">
                                                                                                    {paginatedUrls.map((url, idx) => {
                                                                                                        const isMarked = markedUrls[item.id]?.[url];
                                                                                                        return (
                                                                                                            <li key={idx} className={isMarked ? 'is-done' : ''}>
                                                                                                                <button
                                                                                                                    type="button"
                                                                                                                    onClick={(e) => {
                                                                                                                        e.stopPropagation();
                                                                                                                        toggleUrlMark(item.id, url);
                                                                                                                    }}
                                                                                                                    className={`sf-btn-check ${isMarked ? 'is-on' : ''}`}
                                                                                                                    aria-pressed={Boolean(isMarked)}
                                                                                                                    aria-label={`Mark ${url} as done`}
                                                                                                                >
                                                                                                                    {isMarked && <Check className="w-3 h-3" />}
                                                                                                                </button>
                                                                                                                <a href={url} target="_blank" rel="noopener noreferrer" className="sf-link">
                                                                                                                    <span>{url}</span>
                                                                                                                    <ExternalLink className="w-3 h-3 flex-shrink-0" />
                                                                                                                </a>
                                                                                                            </li>
                                                                                                        );
                                                                                                    })}
                                                                                                </ul>
                                                                                                <div className="sf-pager" onClick={(e) => e.stopPropagation()}>
                                                                                                    <Pager
                                                                                                        page={currentPage}
                                                                                                        pageSize={pageSize}
                                                                                                        total={result.urls.length}
                                                                                                        onPage={(page) => setUrlPages(prev => ({ ...prev, [item.id]: page }))}
                                                                                                        onPageSize={(size) => {
                                                                                                            setUrlPageSizes(prev => ({ ...prev, [item.id]: size }));
                                                                                                            setUrlPages(prev => ({ ...prev, [item.id]: 1 }));
                                                                                                        }}
                                                                                                    />
                                                                                                </div>
                                                                                            </>
                                                                                        );
                                                                                    })()}
                                                                                </div>
                                                                            )}
                                                                        </div>
                                                                    </td>
                                                                </tr>
                                                            )}
                                                        </React.Fragment>
                                                    );
                                                })}
                                            </tbody>
                                        </table>
                                    </section>
                                );
                            })}
                        </div>
                    </>
                )}

                {/* Empty State (not under restored results) */}
                {fileCount === 0 && !analysisResults && (
                    <div className="sf-card">
                        <div className="app-empty-state">
                            <FileSearch className="h-7 w-7" />
                            <h3 className="sf-card-title">No Files Uploaded</h3>
                            <p>
                                Upload your Screaming Frog CSV exports to begin the analysis.
                                You can upload multiple files at once.
                            </p>
                        </div>
                    </div>
                )}
            </div>
        </div>
    );
};

export default ScreamingFrogAnalyzer;
