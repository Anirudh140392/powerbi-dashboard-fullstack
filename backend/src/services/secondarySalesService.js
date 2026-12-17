// src/services/secondarySalesService.js
// Service for SECONDARY SUMMARY segment
// Data source: rb_secondary_olap table in ClickHouse

import { queryClickHouse, getCurrentDbName } from '../config/clickhouse.js';

const escapeCH = (str) => String(str || '').replace(/'/g, "''");

const buildMultiCondition = (value, column) => {
    if (!value || value === 'All') return '1=1';
    const values = String(value).split(',').map(v => v.trim()).filter(Boolean);
    if (values.length === 0) return '1=1';
    if (values.length === 1) {
        return `lower(toString(${column})) = lower('${escapeCH(values[0])}')`;
    }
    return `lower(toString(${column})) IN (${values.map(v => `lower('${escapeCH(v)}')`).join(',')})`;
};

const BRAND_COL_EXPR = `if(Brand IS NOT NULL AND toString(Brand) != '' AND toString(Brand) != '0', toString(Brand), toString(brand_name))`;

const EFFECTIVE_FY_EXPR = `if(FY IS NOT NULL AND trim(toString(FY)) != '' AND toString(FY) != '0' AND lower(trim(toString(FY))) != 'null', toString(FY), if(date IS NOT NULL, concat('fy', leftPad(toString(if(toMonth(toDate(date)) >= 4, toYear(toDate(date)), toYear(toDate(date)) - 1) % 100), 2, '0'), '-', leftPad(toString(if(toMonth(toDate(date)) >= 4, toYear(toDate(date)) + 1, toYear(toDate(date))) % 100), 2, '0')), ''))`;

const EFFECTIVE_QTR_EXPR = `if(Qtr IS NOT NULL AND trim(toString(Qtr)) != '' AND toString(Qtr) != '0' AND lower(trim(toString(Qtr))) != 'null', toString(Qtr), if(date IS NOT NULL, multiIf(toMonth(toDate(date)) IN (4, 5, 6), 'q1', toMonth(toDate(date)) IN (7, 8, 9), 'q2', toMonth(toDate(date)) IN (10, 11, 12), 'q3', 'q4'), ''))`;

const parseFiscalYearBounds = (fyStr) => {
    const match = String(fyStr || '').trim().match(/^(?:fy\s*)?(\d{2,4})\s*-\s*(\d{2,4})$/i);
    if (!match) return null;

    let startYear = parseInt(match[1], 10);
    if (startYear < 100) startYear += 2000;

    let endYear = parseInt(match[2], 10);
    if (endYear < 100) {
        const century = Math.floor(startYear / 100) * 100;
        endYear += century;
        if (endYear < startYear) endYear += 100;
    }

    return {
        startYear,
        endYear,
        startDate: `${startYear}-04-01`,
        endDate: `${endYear}-03-31`,
    };
};

const getQuarterDateRangeInFy = (fyBounds, quarterStr) => {
    const q = String(quarterStr || '').trim().toUpperCase();
    const { startYear, endYear } = fyBounds;
    if (q === 'Q1') return { startDate: `${startYear}-04-01`, endDate: `${startYear}-06-30` };
    if (q === 'Q2') return { startDate: `${startYear}-07-01`, endDate: `${startYear}-09-30` };
    if (q === 'Q3') return { startDate: `${startYear}-10-01`, endDate: `${startYear}-12-31` };
    if (q === 'Q4') return { startDate: `${endYear}-01-01`, endDate: `${endYear}-03-31` };
    return null;
};

const QUARTER_MONTHS = {
    Q1: [4, 5, 6],
    Q2: [7, 8, 9],
    Q3: [10, 11, 12],
    Q4: [1, 2, 3],
};

const dateRangeHasOverlapWithQuarter = (startDateStr, endDateStr, quarters) => {
    const start = new Date(`${startDateStr}T00:00:00Z`);
    const end = new Date(`${endDateStr}T00:00:00Z`);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return true;

    const allowedMonths = new Set();
    quarters.forEach((q) => {
        (QUARTER_MONTHS[String(q || '').trim().toUpperCase()] || []).forEach((m) => allowedMonths.add(m));
    });
    if (allowedMonths.size === 0) return true;

    // Walk month-by-month (up to 12 months is enough to cover every calendar month in any >=1yr span)
    const cur = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), 1));
    const endMonth = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), 1));
    for (let i = 0; i < 12 && cur <= endMonth; i++) {
        if (allowedMonths.has(cur.getUTCMonth() + 1)) return true;
        cur.setUTCMonth(cur.getUTCMonth() + 1);
    }
    return false;
};

const shouldApplyDateRangeWithFyQuarter = (filters) => {
    if (!filters.startDate || !filters.endDate) return false;

    const hasFy = Boolean(filters.fiscalYear && filters.fiscalYear !== 'All');
    const hasQtr = Boolean(filters.quarter && filters.quarter !== 'All');
    if (!hasFy && !hasQtr) return true;

    const quarters = hasQtr
        ? String(filters.quarter).split(',').map((q) => q.trim()).filter(Boolean)
        : [];

    if (hasFy) {
        const fys = String(filters.fiscalYear).split(',').map((f) => f.trim()).filter(Boolean);
        const ranges = [];
        for (const fy of fys) {
            const bounds = parseFiscalYearBounds(fy);
            if (!bounds) return true;
            if (quarters.length > 0) {
                for (const q of quarters) {
                    const qr = getQuarterDateRangeInFy(bounds, q);
                    if (qr) ranges.push(qr);
                }
            } else {
                ranges.push({ startDate: bounds.startDate, endDate: bounds.endDate });
            }
        }
        if (ranges.length === 0) return true;
        // Skip date filter when the selected period is completely outside the selected FY/Quarter window
        return ranges.some((r) => r.startDate <= filters.endDate && r.endDate >= filters.startDate);
    }

    return dateRangeHasOverlapWithQuarter(filters.startDate, filters.endDate, quarters);
};

const BUYMORE_PLATFORMS = ['amazon', 'pharmeasy', 'nykaa', 'myntra', 'jiomart', 'shopify', 'meesho', 'flipkart'];

const BUYMORE_VALID_STATUSES = [
    'shiplable generated', 'pickup_complete', 'pickup pending', 'payment success',
    'packed', 'ndr/npr', 'shipment_issue', 'out for delivery', 'in transit',
    'drs prepared', 'dispatched', 'delivered', 'created'
];

// Align DRL Buymore rows in rb_secondary_olap with Business Overview (drl.buymore_rb_pdp_olap)
const DRL_BUYMORE_FILTER_CLAUSE = `(
    lower(trim(ifNull(toString(Seller_name), ''))) != 'buymore'
    OR (
        lower(trim(ifNull(toString(pf_name), ''))) IN (${BUYMORE_PLATFORMS.map(p => `'${p}'`).join(', ')})
        AND lower(trim(ifNull(toString(status), ''))) IN (${BUYMORE_VALID_STATUSES.map(s => `'${s}'`).join(', ')})
    )
)`;

const buildFilterClause = (filters, ignoreDates = false) => {
    const conditions = [];

    if (String(getCurrentDbName() || '').toLowerCase() === 'drl') {
        conditions.push(DRL_BUYMORE_FILTER_CLAUSE);
    }

    if (filters.seller && filters.seller !== 'All') {
        conditions.push(buildMultiCondition(filters.seller, 'Seller_name'));
    }
    if (filters.platformName && filters.platformName !== 'All') {
        conditions.push(buildMultiCondition(filters.platformName, 'pf_name'));
    }
    if (filters.brand && filters.brand !== 'All') {
        conditions.push(`(${buildMultiCondition(filters.brand, BRAND_COL_EXPR)} OR ${buildMultiCondition(filters.brand, 'brand_name')})`);
    }
    if (filters.subBrand && filters.subBrand !== 'All') {
        conditions.push(buildMultiCondition(filters.subBrand, '`Sub Brand`'));
    }
    if (filters.sku && filters.sku !== 'All') {
        conditions.push(buildMultiCondition(filters.sku, 'SKU'));
    }
    if (filters.sapCode && filters.sapCode !== 'All') {
        conditions.push(buildMultiCondition(filters.sapCode, '`DRL Sap Code`'));
    }
    if (filters.fiscalYear && filters.fiscalYear !== 'All') {
        conditions.push(buildMultiCondition(filters.fiscalYear, EFFECTIVE_FY_EXPR));
    }
    if (filters.quarter && filters.quarter !== 'All') {
        conditions.push(buildMultiCondition(filters.quarter, EFFECTIVE_QTR_EXPR));
    }

    if (!ignoreDates && filters.startDate && filters.endDate && shouldApplyDateRangeWithFyQuarter(filters)) {
        conditions.push(`toDate(date) >= toDate('${escapeCH(filters.startDate)}') AND toDate(date) <= toDate('${escapeCH(filters.endDate)}')`);
    }

    return conditions.length > 0 ? conditions.join(' AND ') : '1=1';
};

const buildFilterClauseExcluding = (filters, excludeKey) => {
    const scoped = { ...filters };
    delete scoped[excludeKey];
    return buildFilterClause(scoped, true);
};

export const getSecondaryFilterOptions = async (filters = {}) => {
    const dbName = getCurrentDbName();
    const table = `${dbName}.rb_secondary_olap`;

    const sellerClause = buildFilterClauseExcluding(filters, 'seller');
    const platformClause = buildFilterClauseExcluding(filters, 'platformName');
    const brandClause = buildFilterClauseExcluding(filters, 'brand');
    const subBrandClause = buildFilterClauseExcluding(filters, 'subBrand');
    const skuClause = buildFilterClauseExcluding(filters, 'sku');
    const sapCodeClause = buildFilterClauseExcluding(filters, 'sapCode');
    const fyClause = buildFilterClauseExcluding(filters, 'fiscalYear');
    const quarterClause = buildFilterClauseExcluding(filters, 'quarter');

    const [sellers, platforms, brands, subBrands, skus, sapCodes, fys, qtrs] = await Promise.all([
        queryClickHouse(`SELECT DISTINCT toString(Seller_name) AS val FROM ${table} WHERE Seller_name IS NOT NULL AND toString(Seller_name) != '' AND toString(Seller_name) != '0' AND ${sellerClause} ORDER BY val`),
        queryClickHouse(`SELECT DISTINCT toString(pf_name) AS val FROM ${table} WHERE pf_name IS NOT NULL AND toString(pf_name) != '' AND toString(pf_name) != '0' AND ${platformClause} ORDER BY val`),
        queryClickHouse(`SELECT DISTINCT toString(${BRAND_COL_EXPR}) AS val FROM ${table} WHERE (${BRAND_COL_EXPR}) IS NOT NULL AND toString(${BRAND_COL_EXPR}) != '' AND toString(${BRAND_COL_EXPR}) != '0' AND ${brandClause} ORDER BY val`),
        queryClickHouse(`SELECT DISTINCT toString(\`Sub Brand\`) AS val FROM ${table} WHERE \`Sub Brand\` IS NOT NULL AND toString(\`Sub Brand\`) != '' AND toString(\`Sub Brand\`) != '0' AND ${subBrandClause} ORDER BY val`),
        queryClickHouse(`SELECT DISTINCT toString(SKU) AS val FROM ${table} WHERE SKU IS NOT NULL AND toString(SKU) != '' AND toString(SKU) != '0' AND ${skuClause} ORDER BY val`),
        queryClickHouse(`SELECT DISTINCT toString(\`DRL Sap Code\`) AS val FROM ${table} WHERE \`DRL Sap Code\` IS NOT NULL AND toString(\`DRL Sap Code\`) != '' AND toString(\`DRL Sap Code\`) != '0' AND ${sapCodeClause} ORDER BY val`),
        queryClickHouse(`SELECT DISTINCT toString(${EFFECTIVE_FY_EXPR}) AS val FROM ${table} WHERE (${EFFECTIVE_FY_EXPR}) != '' AND ${fyClause} ORDER BY val`),
        queryClickHouse(`SELECT DISTINCT toString(${EFFECTIVE_QTR_EXPR}) AS val FROM ${table} WHERE (${EFFECTIVE_QTR_EXPR}) != '' AND ${quarterClause} ORDER BY val`),
    ]);

    const formatList = (arr) => {
        const uniqueMap = new Map();
        arr.forEach(r => {
            if (!r.val) return;
            const str = String(r.val).trim();
            if (!str || str === '0' || str.toLowerCase() === 'null' || str.toLowerCase() === 'undefined') return;
            const formatted = str.split(' ').map(w => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(' ');
            if (!uniqueMap.has(formatted.toLowerCase())) {
                uniqueMap.set(formatted.toLowerCase(), formatted);
            }
        });
        return Array.from(uniqueMap.values()).sort();
    };

    return {
        seller: formatList(sellers),
        platformName: formatList(platforms),
        brand: formatList(brands),
        subBrand: formatList(subBrands),
        sku: formatList(skus),
        sapCode: formatList(sapCodes),
        fiscalYear: formatList(fys),
        quarter: formatList(qtrs),
    };
};

export const getSecondaryLatestDate = async () => {
    const dbName = getCurrentDbName();
    const table = `${dbName}.rb_secondary_olap`;
    const query = `
        SELECT
            formatDateTime(MAX(toDate(date)), '%Y-%m-%d') AS max_date,
            formatDateTime(MIN(toDate(date)), '%Y-%m-%d') AS min_date
        FROM ${table}
        WHERE date IS NOT NULL
    `;
    const rows = await queryClickHouse(query);
    const maxDate = rows[0]?.max_date || '2026-08-02';
    const minDate = rows[0]?.min_date || '2022-04-01';

    const defaultStartDate = maxDate.substring(0, 7) + '-01';
    const defaultEndDate = maxDate;

    return {
        maxDate,
        minDate,
        defaultStartDate,
        defaultEndDate,
    };
};

/**
 * Format a numeric rupee value into a human-readable label (L / CR)
 */
const formatRupeeLabel = (val) => {
    if (val >= 1e7) return `${(val / 1e7).toFixed(2)}CR`;
    if (val >= 1e5) return `${(val / 1e5).toFixed(2)}L`;
    if (val >= 1e3) return `${(val / 1e3).toFixed(2)}K`;
    return `${val.toFixed(2)}`;
};

/**
 * GET Seller Wise Sales — donut + table breakdown
 * Returns top sellers by MRP sales or units, sorted descending
 */
export const getSecondarySellerWise = async (filters = {}, metricType = 'MRP') => {
    const dbName = getCurrentDbName();
    const table = `${dbName}.rb_secondary_olap`;
    const filterClause = buildFilterClause(filters);
    const metricCol = metricType === 'Units' ? 'qty' : '`MRP Sales Final`';

    const query = `
        SELECT
            toString(Seller_name) AS seller,
            COALESCE(SUM(toFloat64OrZero(toString(${metricCol}))), 0) AS value
        FROM ${table}
        WHERE Seller_name IS NOT NULL
          AND toString(Seller_name) != ''
          AND toString(Seller_name) != '0'
          AND date IS NOT NULL
          AND ${filterClause}
        GROUP BY seller
        ORDER BY value DESC
        LIMIT 10
    `;

    const rows = await queryClickHouse(query);
    const COLORS = ['#1e40af', '#2563eb', '#3b82f6', '#60a5fa', '#93c5fd', '#a5b4fc', '#818cf8', '#6366f1', '#4f46e5', '#4338ca'];
    const total = rows.reduce((acc, r) => acc + parseFloat(r.value || 0), 0);
    const toTitle = (s) => String(s || '').split(' ').map(w => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(' ');

    return {
        total: formatRupeeLabel(total),
        totalRaw: total,
        items: rows.map((r, i) => ({
            name: toTitle(r.seller),
            value: parseFloat(r.value || 0),
            label: formatRupeeLabel(parseFloat(r.value || 0)),
            color: COLORS[i % COLORS.length],
        })),
    };
};

/**
 * GET Quarter Wise Sales — ranked list with QoQ growth and share %
 */
export const getSecondaryQuarterWise = async (filters = {}, metricType = 'MRP') => {
    const dbName = getCurrentDbName();
    const table = `${dbName}.rb_secondary_olap`;
    const filterClause = buildFilterClause(filters, true); // ignore date range — show all quarters
    const metricCol = metricType === 'Units' ? 'qty' : '`MRP Sales Final`';

    const query = `
        SELECT
            toString(${EFFECTIVE_FY_EXPR}) AS fy,
            toString(${EFFECTIVE_QTR_EXPR}) AS qtr,
            COALESCE(SUM(toFloat64OrZero(toString(${metricCol}))), 0) AS value
        FROM ${table}
        WHERE date IS NOT NULL
          AND (${EFFECTIVE_FY_EXPR}) != ''
          AND (${EFFECTIVE_QTR_EXPR}) != ''
          AND ${filterClause}
        GROUP BY fy, qtr
        ORDER BY fy ASC, qtr ASC
    `;

    const rows = await queryClickHouse(query);
    const fmtQtr = (qtr, fy) => `${String(qtr || '').toUpperCase()} ${String(fy || '').toUpperCase()}`;

    // Build chronological list for QoQ calculation
    const chronological = rows.map((r, i) => ({
        quarter: fmtQtr(r.qtr, r.fy),
        val: parseFloat(r.value || 0),
        prevVal: i > 0 ? parseFloat(rows[i - 1].value || 0) : null,
    }));

    const total = chronological.reduce((acc, r) => acc + r.val, 0);
    const maxVal = chronological.reduce((acc, r) => Math.max(acc, r.val), 0);

    // Build a map from quarter label -> QoQ so we can reference after sort
    const qoqMap = {};
    chronological.forEach(r => {
        const qoq = r.prevVal !== null && r.prevVal > 0
            ? (((r.val - r.prevVal) / r.prevVal) * 100).toFixed(1)
            : null;
        qoqMap[r.quarter] = qoq;
    });

    // Sort by value DESC for ranking
    const sorted = [...chronological].sort((a, b) => b.val - a.val);

    return {
        peak: formatRupeeLabel(maxVal),
        total: formatRupeeLabel(total),
        totalRaw: total,
        items: sorted.map((r, i) => {
            const qoq = qoqMap[r.quarter];
            const share = total > 0 ? ((r.val / total) * 100).toFixed(1) : '0.0';
            return {
                rank: `#${i + 1}`,
                quarter: r.quarter,
                val: r.val,
                label: formatRupeeLabel(r.val),
                qoq: qoq !== null ? `${parseFloat(qoq) >= 0 ? '+' : ''}${qoq}% QoQ` : null,
                qoqPositive: qoq !== null ? parseFloat(qoq) >= 0 : null,
                share: `${share}%`,
                shareRaw: parseFloat(share),
            };
        }),
        chronological: chronological.map(r => ({
            quarter: r.quarter,
            val: r.val,
            label: formatRupeeLabel(r.val),
        })),
    };
};

/**
 * GET Top 5 Brand Contribution — ranked list with share %
 */
export const getSecondaryTopBrands = async (filters = {}, metricType = 'MRP') => {
    const dbName = getCurrentDbName();
    const table = `${dbName}.rb_secondary_olap`;
    const filterClause = buildFilterClause(filters);
    const metricCol = metricType === 'Units' ? 'qty' : '`MRP Sales Final`';

    const query = `
        SELECT
            toString(${BRAND_COL_EXPR}) AS brand,
            COALESCE(SUM(toFloat64OrZero(toString(${metricCol}))), 0) AS value
        FROM ${table}
        WHERE (${BRAND_COL_EXPR}) IS NOT NULL
          AND toString(${BRAND_COL_EXPR}) != ''
          AND toString(${BRAND_COL_EXPR}) != '0'
          AND date IS NOT NULL
          AND ${filterClause}
        GROUP BY brand
        ORDER BY value DESC
        LIMIT 5
    `;

    const rows = await queryClickHouse(query);
    const total = rows.reduce((acc, r) => acc + parseFloat(r.value || 0), 0);
    const toTitle = (s) => String(s || '').split(' ').map(w => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(' ');

    return {
        total: formatRupeeLabel(total),
        totalRaw: total,
        items: rows.map((r, i) => {
            const val = parseFloat(r.value || 0);
            const pct = total > 0 ? ((val / total) * 100).toFixed(1) : '0.0';
            return {
                rank: `#${i + 1}`,
                name: toTitle(r.brand),
                val,
                label: `₹${formatRupeeLabel(val)}`,
                pct: `${pct}%`,
                tag: `+${pct}% Share`,
            };
        }),
    };
};

const getTimelinePeriodClauses = (granularity = 'monthly') => {
    if (granularity === 'daily') {
        return {
            selectPeriod: `
                toDate(date) AS period_start,
                formatDateTime(toDate(date), '%d %b') AS period_label`,
            groupBy: `period_start, period_label`,
            orderBy: `period_start ASC`,
        };
    }
    if (granularity === 'weekly') {
        return {
            selectPeriod: `
                toStartOfMonth(toDate(date)) AS m_start,
                intDiv(toDayOfMonth(toDate(date)) - 1, 7) + 1 AS wk_num,
                concat(formatDateTime(toStartOfMonth(toDate(date)), '%b'), ' Wk ', toString(wk_num)) AS period_label,
                min(toDate(date)) AS period_start`,
            groupBy: `m_start, wk_num, period_label`,
            orderBy: `m_start ASC, wk_num ASC`,
        };
    }
    return {
        selectPeriod: `
            toStartOfMonth(toDate(date)) AS period_start,
            formatDateTime(toStartOfMonth(toDate(date)), '%b-%y') AS period_label`,
        groupBy: `period_start, period_label`,
        orderBy: `period_start ASC`,
    };
};

const formatPlatformLabel = (raw) => {
    const clean = String(raw || '').replace(/_/g, ' ').trim();
    if (!clean) return '';
    return clean
        .split(/\s+/)
        .map((w) => {
            const upper = w.toUpperCase();
            if (upper === 'B2B' || upper === 'D2C') return upper;
            return w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
        })
        .join(' ');
};

/**
 * GET MRP Sales / Units Timeline — supports daily / weekly / monthly granularity
 * granularity: 'daily' | 'weekly' | 'monthly' (default)
 */
export const getSecondarySalesTimeline = async (filters = {}, metricType = 'MRP', granularity = 'monthly') => {
    const dbName = getCurrentDbName();
    const table = `${dbName}.rb_secondary_olap`;
    const filterClause = buildFilterClause(filters);
    const metricCol = metricType === 'Units' ? 'qty' : '`MRP Sales Final`';

    console.log('[getSecondarySalesTimeline] Filters:', filters, '| granularity:', granularity);
    console.log('[getSecondarySalesTimeline] Filter clause:', filterClause);

    const { selectPeriod, groupBy, orderBy } = getTimelinePeriodClauses(granularity);

    const query = `
        SELECT
            ${selectPeriod},
            COALESCE(SUM(toFloat64OrZero(toString(${metricCol}))), 0) AS value
        FROM ${table}
        WHERE date IS NOT NULL
          AND ${filterClause}
        GROUP BY ${groupBy}
        ORDER BY ${orderBy}
    `;

    console.log('[getSecondarySalesTimeline] Query:', query);

    const rows = await queryClickHouse(query);
    console.log('[getSecondarySalesTimeline] Rows returned:', rows.length);

    return rows.map(r => ({
        month: r.period_label,
        value: parseFloat(r.value || 0),
        label: formatRupeeLabel(parseFloat(r.value || 0)),
    }));
};

/**
 * GET Platform-wise Sales Timeline — real ClickHouse series per platform
 */
export const getSecondaryPlatformTrend = async (filters = {}, metricType = 'MRP', granularity = 'monthly') => {
    const dbName = getCurrentDbName();
    const table = `${dbName}.rb_secondary_olap`;
    const filterClause = buildFilterClause(filters);
    const metricCol = metricType === 'Units' ? 'qty' : '`MRP Sales Final`';
    const { selectPeriod, groupBy, orderBy } = getTimelinePeriodClauses(granularity);

    const query = `
        SELECT
            ${selectPeriod},
            lower(replaceAll(trim(toString(pf_name)), '_', ' ')) AS platform_key,
            COALESCE(SUM(toFloat64OrZero(toString(${metricCol}))), 0) AS value
        FROM ${table}
        WHERE date IS NOT NULL
          AND pf_name IS NOT NULL
          AND trim(toString(pf_name)) != ''
          AND toString(pf_name) != '0'
          AND ${filterClause}
        GROUP BY ${groupBy}, platform_key
        ORDER BY ${orderBy}, value DESC
    `;

    const rows = await queryClickHouse(query);
    const platformTotals = new Map();
    const periodMap = new Map();

    for (const r of rows) {
        const pfLabel = formatPlatformLabel(r.platform_key);
        if (!pfLabel) continue;
        const val = parseFloat(r.value || 0);
        platformTotals.set(pfLabel, (platformTotals.get(pfLabel) || 0) + val);

        const sortKey = granularity === 'weekly'
            ? `${r.m_start || ''}-${String(r.wk_num || '').padStart(2, '0')}`
            : String(r.period_start || r.period_label || '');
        if (!periodMap.has(sortKey)) {
            periodMap.set(sortKey, { month: r.period_label });
        }
        const entry = periodMap.get(sortKey);
        entry[pfLabel] = (entry[pfLabel] || 0) + val;
    }

    const platforms = Array.from(platformTotals.entries())
        .sort((a, b) => b[1] - a[1])
        .map(([name, total]) => ({
            name,
            total,
            label: formatRupeeLabel(total),
        }));

    const platformNames = platforms.map((p) => p.name);
    const timeline = Array.from(periodMap.values()).map((row) => {
        const out = { month: row.month };
        for (const name of platformNames) {
            out[name] = row[name] !== undefined ? row[name] : 0;
        }
        return out;
    });

    return {
        platforms,
        timeline,
    };
};
