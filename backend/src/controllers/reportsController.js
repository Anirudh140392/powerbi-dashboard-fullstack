import { queryClickHouse, streamClickHouse, getCurrentDbName, buildPmConversionSql } from '../config/clickhouse.js';
import { generateCacheKey, getCachedOrCompute, CACHE_TTL } from '../utils/cacheHelper.js';
import { getTableColumns, resolveColumn } from '../utils/schemaHelper.js';
import dayjs from 'dayjs';
import * as XLSX from 'xlsx';
import ExcelJS from 'exceljs';
import http from 'http';
import { URL } from 'url';
import { applyQcDateFilter } from '../helper/qcDateHelper.js';
import { buildContentOlapExportQuery, buildProductVerifyExportQuery } from '../services/contentAnalysisService.js';
import { buildReviewOlapExportQuery, REVIEW_OLAP_TABLES } from '../services/reviewExportService.js';
import { isTabPermitted } from '../helper/permissionMiddleware.js';

const REPORT_SERVICE_URL = process.env.REPORT_SERVICE_URL || 'http://localhost:5001';

const proxyToReportService = (req, res) => {
    return new Promise((resolve) => {
        try {
            const targetUrl = new URL(req.originalUrl || req.url, REPORT_SERVICE_URL);

            const options = {
                hostname: targetUrl.hostname,
                port: targetUrl.port || 5001,
                path: targetUrl.pathname + targetUrl.search,
                method: req.method,
                headers: {
                    ...req.headers,
                    host: `${targetUrl.hostname}:${targetUrl.port || 5001}`
                },
                timeout: 600000
            };

            const proxyReq = http.request(options, (proxyRes) => {
                res.status(proxyRes.statusCode);
                Object.keys(proxyRes.headers).forEach((key) => {
                    res.setHeader(key, proxyRes.headers[key]);
                });
                proxyRes.pipe(res);
                proxyRes.on('end', () => resolve(true));
                proxyRes.on('error', (err) => {
                    console.error('[ReportProxy] Proxy response error:', err.message);
                    if (!res.headersSent) {
                        res.status(502).json({ error: 'Report service error' });
                    }
                    resolve(true);
                });
            });

            proxyReq.on('error', (err) => {
                console.warn('[ReportProxy] Could not connect to report_backend service:', err.message);
                resolve(false);
            });

            proxyReq.on('timeout', () => {
                proxyReq.destroy();
                console.error('[ReportProxy] Request to report_backend timed out');
                if (!res.headersSent) {
                    res.status(504).json({ error: 'Report service timeout' });
                }
                resolve(true);
            });

            if (req.body && Object.keys(req.body).length > 0) {
                proxyReq.write(JSON.stringify(req.body));
            }
            proxyReq.end();
        } catch (err) {
            console.error('[ReportProxy] Setup error:', err.message);
            resolve(false);
        }
    });
};


const UPPERCASE_WEB_PID_TARGETS = [
    'amazon',
    'flipkart',
    'flipkart minutes',
    'fk minutes',
    'flipkart_minutes',
    'fk_minutes',
    'amazon now',
    'amazon_now',
    'amz now',
    'amz_now',
    'instamart',
    'swiggy instamart',
    'swiggy_instamart'
];

function shouldUppercaseWebPid(platformStr) {
    if (!platformStr) return false;
    const lower = String(platformStr).trim().toLowerCase();
    return UPPERCASE_WEB_PID_TARGETS.some(target => lower.includes(target) || target.includes(lower));
}

function processWebPidUppercase(row) {
    if (!row) return row;
    const platformVal = row.Platform || row.platform || row["Platform Name"] || row.platform_name || '';
    if (shouldUppercaseWebPid(platformVal)) {
        const keys = ['Web_Pid', 'Web Pid', 'Web PID', 'web_pid', 'Web_pid'];
        for (const key of keys) {
            if (row[key] !== undefined && row[key] !== null) {
                row[key] = String(row[key]).toUpperCase();
            }
        }
    }
    return row;
}

const isDoiMetricRequested = (metricsParam) => {
    if (!metricsParam) return true;
    const tags = String(metricsParam).split(',').map((t) => t.trim().toLowerCase()).filter(Boolean);
    return tags.includes('doi') || tags.includes('days on hand');
};

const SALES_AND_QTY_KPI_TAGS = new Set([
    'offtake',
    'sales',
    'sales value',
    'quantity sold',
    'units sold',
    'qty sold',
]);

// Only split and expose Reseller_Name when Sales or Quantity Sold KPIs are selected
const shouldIncludeResellerColumn = (requestedMetricsList, isOnlyPm) => {
    if (isOnlyPm) return false;
    if (!requestedMetricsList || requestedMetricsList.length === 0) return true;
    return requestedMetricsList.some((tag) => SALES_AND_QTY_KPI_TAGS.has(tag.toLowerCase()));
};

/**
 * Build ClickHouse CTE + LEFT JOIN fragments matching the Availability dashboard DOI logic:
 * - For each (DATE, grouping dimensions) starting 29 days before startDate, aggregate Inventory & Qty_Sold.
 * - Compute 30-day rolling Qty_Sold [d - 29 days, d] across each dimension partition.
 * - For each (bucket DATE, dimensions) in [startDate, endDate], pick the latest day with Inventory > 0
 *   (argMax for inventory and matching 30-day Qty_Sold) and compute:
 *   DOI = round(if(latest_pos_date > '1970-01-01' AND latest_qty_30d > 0, (latest_inventory / latest_qty_30d) * 30, 0), 2).
 */
const buildDashboardDoiQueryParts = ({
    col,
    nonDateConditionsT = [],
    startDate,
    endDate,
    isQcUser,
    maxAllowedDate,
    timeBucketExpr = 'd',
    outerTimeExpr,
    dimensions = [],
}) => {
    const colOrZero = (name) => {
        const resolved = col(name);
        return resolved === '0' ? '0' : `t.${resolved}`;
    };

    const dimDailySelects = dimensions.map(
        (dim) => `ifNull(toString(${dim.expr}), '') AS k_${dim.key}`
    );
    const dimKeyList = dimensions.map((dim) => `k_${dim.key}`);
    const dimGroupSuffix = dimKeyList.length > 0 ? `, ${dimKeyList.join(', ')}` : '';
    const dimPartitionClause = dimKeyList.length > 0 ? `PARTITION BY ${dimKeyList.join(', ')} ` : '';

    const qcMaxCond = !isQcUser ? ` AND toDate(t.${col('DATE')}) <= '${maxAllowedDate}'` : '';
    const nonDatePrefix = nonDateConditionsT.length > 0
        ? `WHERE ${nonDateConditionsT.join(' AND ')} AND `
        : 'WHERE ';

    const latestKeyExpr = `if(inv_day > 0, d, toDate('1970-01-01'))`;

    const ctes = `
        doi_daily_stats AS (
            SELECT
                toDate(t.${col('DATE')}) AS d${dimDailySelects.length > 0 ? `, ${dimDailySelects.join(', ')}` : ''},
                SUM(ifNull(toFloat64OrZero(toString(${colOrZero('Inventory')})), 0)) AS inv_day,
                SUM(ifNull(toFloat64OrZero(toString(${colOrZero('Qty_Sold')})), 0)) AS qty_day
            FROM rb_pdp_olap t
            ${nonDatePrefix}toDate(t.${col('DATE')}) BETWEEN dateSub(DAY, 29, toDate('${startDate}')) AND toDate('${endDate}')${qcMaxCond}
            GROUP BY d${dimGroupSuffix}
        ),
        doi_rolling_stats AS (
            SELECT
                d,
                ${timeBucketExpr} AS date_bucket${dimGroupSuffix},
                inv_day,
                SUM(qty_day) OVER (
                    ${dimPartitionClause}ORDER BY toInt32(toRelativeDayNum(d)) ASC
                    RANGE BETWEEN 29 PRECEDING AND CURRENT ROW
                ) AS qty_30d
            FROM doi_daily_stats
        ),
        doi_stats AS (
            SELECT
                date_bucket AS doi_bucket_date${dimGroupSuffix},
                round(
                    if(
                        max(${latestKeyExpr}) > toDate('1970-01-01')
                            AND argMax(qty_30d, ${latestKeyExpr}) > 0,
                        (argMax(inv_day, ${latestKeyExpr}) / argMax(qty_30d, ${latestKeyExpr})) * 30,
                        0
                    ),
                    2
                ) AS DOI
            FROM doi_rolling_stats
            WHERE d BETWEEN toDate('${startDate}') AND toDate('${endDate}')
            GROUP BY date_bucket${dimGroupSuffix}
        )`;

    const joinConditions = [
        `${outerTimeExpr} = doi_s.doi_bucket_date`,
        ...dimensions.map((dim) => `ifNull(toString(${dim.expr}), '') = doi_s.k_${dim.key}`),
    ];

    return {
        ctes,
        joinClause: `LEFT JOIN doi_stats doi_s ON ${joinConditions.join(' AND ')}`,
        doiExpr: `ifNull(any(doi_s.DOI), 0)`,
    };
};

/**
 * Check if a table exists in the current ClickHouse database
 */
const checkTableExists = async (tableName) => {
    try {
        const result = await queryClickHouse(`EXISTS TABLE ${tableName}`);
        const exists = Boolean(result && result[0] && (result[0].result == 1 || Object.values(result[0])[0] == 1));
        console.log(`[checkTableExists] ${tableName} -> raw: ${JSON.stringify(result?.[0])} -> exists: ${exists}`);
        return exists;
    } catch (error) {
        console.warn(`[Reports] Table existence check failed for ${tableName}:`, error.message);
        return false;
    }
};

/**
 * Returns the table behind the Report Builder's "Content Data" export, or null:
 * rb_content_olap where it exists, else rb_product_verify (accounts like mars only have the latter).
 */
const resolveContentTable = async () => {
    if (await checkTableExists('rb_content_olap')) return 'rb_content_olap';
    if (await checkTableExists('rb_product_verify')) return 'rb_product_verify';
    return null;
};

/**
 * Returns the review OLAP table (Review Rating page data) present in the current database, or null.
 */
const resolveReviewTable = async () => {
    for (const table of REVIEW_OLAP_TABLES) {
        if (await checkTableExists(table)) return table;
    }
    return null;
};

/**
 * Streams a ClickHouse query as CSV directly to the HTTP response.
 * Avoids loading millions of rows into memory (which caused OOM / Docker crashes).
 */
const csvEscape = (val) => {
    if (val === null || val === undefined) return '';
    const str = String(val);
    if (str.includes(',') || str.includes('"') || str.includes('\n') || str.includes('\r')) {
        return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
};

const streamCsvResponse = async (res, query, fileName, label) => {
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename=${fileName}`);
    res.setHeader('Transfer-Encoding', 'chunked');

    const stream = await streamClickHouse(query);

    let headerWritten = false;
    let rowCount = 0;

    // The ClickHouse client stream() emits arrays of Row objects.
    // Each Row has .json() → parsed object, .text → raw string.
    stream.on('data', (rows) => {
        const rowArray = Array.isArray(rows) ? rows : [rows];
        let needsDrain = false;
        for (const rowObj of rowArray) {
            const row = (typeof rowObj.json === 'function') ? rowObj.json()
                : (Buffer.isBuffer(rowObj)) ? JSON.parse(rowObj.toString())
                : (typeof rowObj === 'string') ? JSON.parse(rowObj)
                : rowObj;

            processWebPidUppercase(row);

            if (!headerWritten) {
                res.write(Object.keys(row).map(csvEscape).join(',') + '\n');
                headerWritten = true;
            }
            if (!res.write(Object.values(row).map(csvEscape).join(',') + '\n')) needsDrain = true;
            rowCount++;
        }
        // Backpressure: pause after the whole batch is written, resume once the socket drains
        if (needsDrain) {
            stream.pause();
            res.once('drain', () => stream.resume());
        }
    });

    stream.on('end', () => {
        console.log(`[downloadReport] Streamed ${rowCount} ${label} CSV rows`);
        if (rowCount === 0 && !res.headersSent) {
            // No rows: 204 lets the frontend show "No data found" instead of saving an empty file
            res.removeHeader('Content-Type');
            res.removeHeader('Content-Disposition');
            res.removeHeader('Transfer-Encoding');
            return res.status(204).end();
        }
        res.end();
    });

    stream.on('error', (err) => {
        console.error(`[downloadReport] ${label} stream error:`, err);
        if (!res.headersSent) {
            res.status(500).json({ error: 'Stream failed' });
        } else {
            res.end();
        }
    });
};

/**
 * Helper to resolve the main full PDP raw data table, prioritizing full tables over week/summary tables.
 */
async function resolvePdpTable() {
    const currentDb = getCurrentDbName() || 'emami';

    // 1. Check full rb_pdp tables first
    if (await checkTableExists(`${currentDb}.rb_pdp`)) return `${currentDb}.rb_pdp`;
    if (await checkTableExists('rb_pdp')) return 'rb_pdp';
    if (await checkTableExists('emami.rb_pdp')) return 'emami.rb_pdp';

    // 2. Check full olap tables
    if (await checkTableExists(`${currentDb}.rb_pdp_olap`)) return `${currentDb}.rb_pdp_olap`;
    if (await checkTableExists('rb_pdp_olap')) return 'rb_pdp_olap';

    // 3. Weekly tables only if no full raw tables exist
    if (await checkTableExists(`${currentDb}.rb_pdp_week`)) return `${currentDb}.rb_pdp_week`;
    if (await checkTableExists('rb_pdp_week')) return 'rb_pdp_week';

    return 'emami.rb_pdp';
}

/**
 * Report Studio runs only in report_backend; this forwards to it (e.g. in local
 * dev, where every /api call reaches this server).
 */
export const proxyReportStudio = async (req, res) => {
    const proxied = await proxyToReportService(req, res);
    if (!proxied) res.status(503).json({ error: 'Report service unavailable' });
};

/**
 * Get filter options for Scheduled Reports
 */
export const getReportFilterOptions = async (req, res) => {
    try {
        const qcFilters = applyQcDateFilter(req.query, req);
        const { isQcUser, maxAllowedDate } = qcFilters;
        const { platform, brand, city, format } = req.query;
        const cacheKey = generateCacheKey(`report_filter_options_ch_v3_${isQcUser ? 'qc' : `nonqc_${maxAllowedDate}`}`, req.query);

        // Dynamically determine the Category column to avoid hardcoding "Product_type"
        const pdpCols = await getTableColumns('rb_pdp_olap');
        let catCol = 'Product_type';
        if (pdpCols.has('sub_category')) catCol = pdpCols.get('sub_category');
        else if (pdpCols.has('category')) catCol = pdpCols.get('category');
        else if (pdpCols.has('sub_category')) catCol = pdpCols.get('sub_category'); // For specific casing fallback if mapped

        const data = await getCachedOrCompute(cacheKey, async () => {
            const buildWhere = (excludeField) => {
                const conditions = [];

                const addInClause = (column, value) => {
                    if (!value || value === 'All' || value.startsWith('All ') || value === 'All Platforms' || value.trim() === '') return;
                    const items = value.split(',').map(v => `'${v.trim().replace(/'/g, "''").toLowerCase()}'`).join(', ');
                    conditions.push(`lower(${column}) IN (${items})`);
                };

                if (excludeField !== 'Platform') addInClause('Platform', platform);
                if (excludeField !== 'Brand') addInClause('Brand', brand);
                if (excludeField !== 'Location') addInClause('Location', city);
                if (excludeField !== catCol) addInClause(catCol, format);
                if (!isQcUser) conditions.push(`toDate(DATE) <= '${maxAllowedDate}'`);

                return conditions.length > 0 ? ' AND ' + conditions.join(' AND ') : '';
            };

            let platformQuery = `SELECT DISTINCT Platform FROM rb_pdp_olap WHERE Platform != '' AND Platform IS NOT NULL ${buildWhere('Platform')} ORDER BY Platform`;

            let brandQuery = `SELECT DISTINCT Brand FROM rb_pdp_olap WHERE Brand != '' AND Brand IS NOT NULL AND toString(Comp_flag) = '0' ${buildWhere('Brand')} ORDER BY Brand`;

            let locationQuery = `SELECT DISTINCT Location FROM rb_pdp_olap WHERE Location != '' AND Location IS NOT NULL ${buildWhere('Location')} ORDER BY Location`;

            let formatQuery = `SELECT DISTINCT ${catCol} as CatLabel FROM rb_pdp_olap WHERE ${catCol} != '' AND ${catCol} IS NOT NULL ${buildWhere(catCol)} ORDER BY CatLabel`;

            let skuQuery = `SELECT DISTINCT Product FROM rb_pdp_olap WHERE Product != '' AND Product IS NOT NULL ${buildWhere('Product')} ORDER BY Product`;

            const monthDateCond = !isQcUser ? `AND toDate(DATE) <= '${maxAllowedDate}'` : '';
            let monthsQuery = `SELECT DISTINCT formatDateTime(DATE, '%Y-%m') as Month FROM rb_pdp_olap WHERE DATE IS NOT NULL ${monthDateCond} ORDER BY Month DESC`;

            const [platforms, brands, locations, formats, skus, months] = await Promise.all([
                queryClickHouse(platformQuery),
                queryClickHouse(brandQuery),
                queryClickHouse(locationQuery),
                queryClickHouse(formatQuery),
                queryClickHouse(skuQuery),
                queryClickHouse(monthsQuery)
            ]);

            const capitalize = (str) => {
                if (!str) return str;
                return str.toString().split(' ').map(w => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(' ');
            };

            // Safely get the first value of the object regardless of what casing ClickHouse assigned the key
            const getColVal = (row) => row ? Object.values(row)[0] : null;

            // Deduplicate options if case variations exist (e.g. 'amazon', 'Amazon')
            const uniqueMap = (arr) => [...new Set(arr.map(getColVal).filter(Boolean).map(capitalize))];

            return {
                platforms: uniqueMap(platforms),
                brands: uniqueMap(brands),
                cities: uniqueMap(locations),
                formats: uniqueMap(formats),
                skus: uniqueMap(skus),
                months: months.map(getColVal).filter(Boolean),
                maxAllowedDate,
                isQcUser
            };
        }, CACHE_TTL.METRICS);

        res.json(data);
    } catch (error) {
        console.error('[getReportFilterOptions] Error:', error);
        res.status(500).json({ error: 'Internal Server Error' });
    }
};

/**
 * Get builder-specific options for the Report Builder wizard.
 * Returns all dynamic select/toggle options needed by the wizard steps.
 */
export const getReportBuilderOptions = async (req, res) => {
    try {
        const qcFilters = applyQcDateFilter(req.query, req);
        const { isQcUser, maxAllowedDate } = qcFilters;
        const currentDb = getCurrentDbName() || 'boat';
        const cacheKey = generateCacheKey(`report_builder_options_v7_${currentDb}_${isQcUser ? 'qc' : `nonqc_${maxAllowedDate}`}`, {});
        const pdpCols = await getTableColumns('rb_pdp_olap');

        // Resolve the category column dynamically
        let catCol = 'Product_type';
        if (pdpCols.has('sub_category')) catCol = pdpCols.get('sub_category');
        else if (pdpCols.has('category')) catCol = pdpCols.get('category');

        const col = (name) => resolveColumn(pdpCols, name, '0');
        const hasRegion = pdpCols.has('region');
        const hasSubCategory = pdpCols.has('sub_category') || pdpCols.has('subcategory');
        const subCatCol = pdpCols.has('sub_category') ? pdpCols.get('sub_category')
            : pdpCols.has('subcategory') ? pdpCols.get('subcategory')
                : null;

        const data = await getCachedOrCompute(cacheKey, async () => {
            const queries = {
                platforms: `SELECT DISTINCT Platform FROM rb_pdp_olap WHERE Platform != '' AND Platform IS NOT NULL ORDER BY Platform`,
                categories: `SELECT DISTINCT ${catCol} as val FROM rb_pdp_olap WHERE ${catCol} != '' AND ${catCol} IS NOT NULL ORDER BY val`,
                brandsOwn: `SELECT DISTINCT Brand FROM rb_pdp_olap WHERE Brand != '' AND Brand IS NOT NULL AND toString(Comp_flag) = '0' ORDER BY Brand`,
                brandsAll: `SELECT DISTINCT Brand FROM rb_pdp_olap WHERE Brand != '' AND Brand IS NOT NULL ORDER BY Brand`,
                skuOwn: `SELECT DISTINCT Product FROM rb_pdp_olap WHERE Product != '' AND Product IS NOT NULL AND toString(Comp_flag) = '0' ORDER BY Product`,
                skuAll: `SELECT DISTINCT Product FROM rb_pdp_olap WHERE Product != '' AND Product IS NOT NULL ORDER BY Product`,
                cities: `SELECT DISTINCT Location FROM rb_pdp_olap WHERE Location != '' AND Location IS NOT NULL ORDER BY Location`,
            };

            if (hasSubCategory && subCatCol) {
                queries.subCategories = `SELECT DISTINCT ${subCatCol} as val FROM rb_pdp_olap WHERE ${subCatCol} != '' AND ${subCatCol} IS NOT NULL ORDER BY val`;
            }
            if (hasRegion) {
                queries.regions = `SELECT DISTINCT ${pdpCols.get('region')} as val FROM rb_pdp_olap WHERE ${pdpCols.get('region')} != '' AND ${pdpCols.get('region')} IS NOT NULL ORDER BY val`;
            }

            const keys = Object.keys(queries);
            const results = await Promise.all(keys.map(k => queryClickHouse(queries[k])));

            const out = {};
            keys.forEach((k, i) => {
                const rows = results[i] || [];
                if (k === 'platforms') out.platforms = rows.map(r => r.Platform).filter(Boolean);
                else if (k === 'categories') out.categories = rows.map(r => r.val).filter(Boolean);
                else if (k === 'subCategories') out.subCategories = rows.map(r => r.val).filter(Boolean);
                else if (k === 'brandsOwn') out.brandsOwn = rows.map(r => r.Brand).filter(Boolean);
                else if (k === 'brandsAll') out.brandsAll = rows.map(r => r.Brand).filter(Boolean);
                else if (k === 'skuOwn') out.skuOwn = rows.map(r => r.Product).filter(Boolean);
                else if (k === 'skuAll') out.skuAll = rows.map(r => r.Product).filter(Boolean);
                else if (k === 'cities') out.cities = rows.map(r => r.Location).filter(Boolean);
                else if (k === 'regions') out.regions = rows.map(r => r.val).filter(Boolean);
            });

            // Provide defaults so frontend never gets undefined
            if (!out.subCategories) out.subCategories = [];
            if (!out.regions) out.regions = [];

            try {
                const hasLocalDarkstore = await checkTableExists(`${currentDb}.rb_pdp_week`) || await checkTableExists('rb_pdp_week');
                const darkstoreTable = hasLocalDarkstore ? (await checkTableExists(`${currentDb}.rb_pdp_week`) ? `${currentDb}.rb_pdp_week` : 'rb_pdp_week') : 'drl.rb_pdp_week';
                const dates = await queryClickHouse(`SELECT MIN(toDate(created_on)) as minDate, MAX(toDate(created_on)) as maxDate FROM ${darkstoreTable} WHERE created_on IS NOT NULL`).catch(() => null);
                if (dates && dates[0] && dates[0].minDate) {
                    out.darkstoreDateRange = {
                        minDate: dayjs(dates[0].minDate).format('YYYY-MM-DD'),
                        maxDate: dayjs(dates[0].maxDate).format('YYYY-MM-DD'),
                    };
                }
            } catch (err) {
                console.error('[getReportBuilderOptions] Error checking darkstoreDateRange:', err);
            }

            try {
                // Only accounts with Content Analysis data (rb_content_olap, else rb_product_verify) get a contentDateRange;
                // the frontend hides the "Content Data" button when it is missing
                const contentTable = await resolveContentTable();
                if (contentTable) {
                    const contentCond = !isQcUser ? `WHERE toDate(created_on) <= '${maxAllowedDate}'` : '';
                    const dates = await queryClickHouse(`SELECT MIN(toDate(created_on)) as minDate, MAX(toDate(created_on)) as maxDate FROM ${contentTable} ${contentCond}`).catch(() => null);
                    if (dates && dates[0] && dates[0].minDate && !String(dates[0].minDate).startsWith('1970')) {
                        out.contentDateRange = {
                            minDate: dayjs(dates[0].minDate).format('YYYY-MM-DD'),
                            maxDate: dayjs(dates[0].maxDate).format('YYYY-MM-DD'),
                        };
                    }
                }
            } catch (err) {
                console.error('[getReportBuilderOptions] Error checking contentDateRange:', err);
            }

            try {
                // Only accounts with Review Rating data get a reviewDateRange;
                // the frontend hides the "Review Rating Data" button when it is missing
                const reviewTable = await resolveReviewTable();
                if (reviewTable) {
                    const reviewCond = !isQcUser ? `WHERE review_date <= toDate('${maxAllowedDate}')` : '';
                    const dates = await queryClickHouse(`SELECT MIN(review_date) as minDate, MAX(review_date) as maxDate FROM ${reviewTable} ${reviewCond}`).catch(() => null);
                    if (dates && dates[0] && dates[0].minDate && !String(dates[0].minDate).startsWith('1970')) {
                        out.reviewDateRange = {
                            minDate: dayjs(dates[0].minDate).format('YYYY-MM-DD'),
                            maxDate: dayjs(dates[0].maxDate).format('YYYY-MM-DD'),
                        };
                    }
                    // Fetch distinct platforms that have review data
                    // Use AND instead of WHERE since the query already has a WHERE clause for platform filtering
                    const platformQuery = `SELECT DISTINCT platform FROM ${reviewTable} WHERE platform != '' AND platform IS NOT NULL ${reviewCond.replace('WHERE', 'AND')} ORDER BY platform`;
                    const platformRows = await queryClickHouse(platformQuery).catch(() => []);
                    out.reviewPlatforms = platformRows.map(r => r.platform).filter(Boolean);
                }
            } catch (err) {
                console.error('[getReportBuilderOptions] Error checking reviewDateRange:', err);
            }

            out.maxAllowedDate = maxAllowedDate;
            out.isQcUser = isQcUser;

            return out;
        }, CACHE_TTL.METRICS);

        res.json(data);
    } catch (error) {
        console.error('[getReportBuilderOptions] Error:', error);
        res.status(500).json({ error: 'Internal Server Error' });
    }
};

/**
 * Download Report as Excel
 */
export const downloadReport = async (req, res) => {
    // Checked here (fresh tb_user.tab_permissions via platformPermissionMiddleware) before proxying to report_backend
    // On mars the same data sits behind its "Content Score" tab, so that permission counts too
    const isContentExport = req.query.dataMode === 'content' || req.query.reportType === 'Content Data';
    const tabPerms = req.user?.tabPermissions || {};
    const hasContentPermission = tabPerms['Content Analysis'] === true
        || (getCurrentDbName()?.toLowerCase() === 'mars' && tabPerms['Content Score'] === true);
    if (isContentExport && !hasContentPermission) {
        return res.status(403).json({ error: 'Content Analysis is not enabled for this account' });
    }
    // Same rule as the sidebar's Review Rating tab ("Rating" is its alias in tab_permissions)
    const isReviewExport = req.query.dataMode === 'review' || req.query.reportType === 'Review Rating Data';
    if (isReviewExport && !isTabPermitted(req.user?.tabPermissions, ['Review Rating', 'Rating'])) {
        return res.status(403).json({ error: 'Review Rating is not enabled for this account' });
    }

    const proxied = await proxyToReportService(req, res);
    if (proxied) return;

    try {
        const qcFilters = applyQcDateFilter(req.query, req);
        const { isQcUser, currentDate, maxAllowedDate } = qcFilters;
        const { platform, brand, city, format, timePeriod, reportType, dataMode, startDate: qStart, endDate: qEnd } = req.query;

        const PM_TAGS = new Set([
            "impressions", "clicks", "spend", "inorganic sales",
            "roas", "conversion rate", "cpm", "cpc", "aov"
        ]);
        const requestedMetricsList = req.query.metrics 
            ? req.query.metrics.split(',').map(t => t.trim()).filter(Boolean) 
            : [];
        const isOnlyPm = (requestedMetricsList.length > 0 && requestedMetricsList.every(t => PM_TAGS.has(t.toLowerCase()))) || reportType === "Performance Marketing";
        const includeResellerColumn = shouldIncludeResellerColumn(requestedMetricsList, isOnlyPm);

        // Discover actual column names for rb_pdp_olap (handles case-sensitivity differences)
        const pdpCols = await getTableColumns('rb_pdp_olap');
        // Provide '0' as fallback so queries don't crash if optional columns (like DIH, Ad_Sales) are missing
        const col = (name) => resolveColumn(pdpCols, name, '0');

        const rawResellerCol = pdpCols.has('reseller_name') ? pdpCols.get('reseller_name')
            : pdpCols.has('reseller') ? pdpCols.get('reseller')
                : null;
        const resellerCol = includeResellerColumn ? rawResellerCol : null;
        const resellerParam = req.query.resellerName || req.query.reseller;

        // Dynamically determine Category column
        let catCol = 'Product_type';
        if (pdpCols.has('sub_category')) catCol = pdpCols.get('sub_category');
        else if (pdpCols.has('category')) catCol = pdpCols.get('category');
        else if (pdpCols.has('sub_category')) catCol = pdpCols.get('sub_category');

        const isDarkstoreMode = dataMode === 'darkstore' || reportType === 'Darkstore Data';

        // 1. Determine Date Range from timePeriod
        // QC User: can download up to max(DATE) (currentDate)
        // Non-QC User: can download strictly up to max(DATE) < currentDate (maxAllowedDate = currentDate - 1)
        let startDate, endDate;
        const refDate = isQcUser ? dayjs(currentDate) : dayjs(maxAllowedDate);

        if (((timePeriod === "Custom Range" || isDarkstoreMode) || (qStart && qEnd)) && qStart && qEnd) {
            startDate = qStart;
            endDate = qEnd;
        } else if (timePeriod === "Last 7 Days") {
            startDate = refDate.subtract(7, 'day').format('YYYY-MM-DD');
            endDate = refDate.format('YYYY-MM-DD');
        } else if (timePeriod === "Last 30 Days") {
            startDate = refDate.subtract(30, 'day').format('YYYY-MM-DD');
            endDate = refDate.format('YYYY-MM-DD');
        } else if (timePeriod === "Last 90 Days") {
            startDate = refDate.subtract(90, 'day').format('YYYY-MM-DD');
            endDate = refDate.format('YYYY-MM-DD');
        } else if (timePeriod === "Last 6 Months") {
            startDate = refDate.subtract(6, 'month').format('YYYY-MM-DD');
            endDate = refDate.format('YYYY-MM-DD');
        } else if (timePeriod === "Last Year") {
            startDate = refDate.subtract(1, 'year').format('YYYY-MM-DD');
            endDate = refDate.format('YYYY-MM-DD');
        } else if (/^\d{4}-\d{2}$/.test(timePeriod)) {
            // Specific month format YYYY-MM
            startDate = dayjs(timePeriod).startOf('month').format('YYYY-MM-DD');
            endDate = dayjs(timePeriod).endOf('month').format('YYYY-MM-DD');
        } else {
            // Default to last 30 days
            startDate = refDate.subtract(30, 'day').format('YYYY-MM-DD');
            endDate = refDate.format('YYYY-MM-DD');
        }

        // Clamp dates to maxAllowedDate for non-QC user, or currentDate for QC user (aggregated reports only)
        if (!isDarkstoreMode) {
            if (dayjs(endDate).isAfter(refDate)) {
                endDate = refDate.format('YYYY-MM-DD');
            }
            if (dayjs(startDate).isAfter(refDate)) {
                startDate = refDate.format('YYYY-MM-DD');
            }
        }

        const buildInClause = (column, value) => {
            if (!value || value === 'All' || value.startsWith('All ') || value.trim() === '') return null;
            const items = value.split(',').map(v => `'${v.trim().replace(/'/g, "''").toLowerCase()}'`).join(', ');
            return `lower(${column}) IN (${items})`;
        };

        // ── CONTENT DATA EXPORT (rb_content_olap / rb_product_verify) — Streaming CSV ──
        // Content Analysis KPIs per SKU per day; only for accounts with "Content Analysis" enabled in tb_user.tab_permissions
        if (isContentExport) {
            if (![startDate, endDate].every(d => /^\d{4}-\d{2}-\d{2}$/.test(String(d)))) {
                return res.status(400).json({ error: 'Invalid date range' });
            }
            const contentTable = await resolveContentTable();
            if (!contentTable) {
                return res.status(404).json({ error: 'Content data is not available for this account' });
            }
            const buildContentQuery = contentTable === 'rb_content_olap' ? buildContentOlapExportQuery : buildProductVerifyExportQuery;
            const contentQuery = buildContentQuery({
                platform,
                brand,
                category: format,
                startDate,
                endDate: !isQcUser && dayjs(endDate).isAfter(maxAllowedDate) ? dayjs(maxAllowedDate).format('YYYY-MM-DD') : endDate,
            });
            console.log(`[downloadReport] Streaming Content Data CSV from ${contentTable}`);
            return streamCsvResponse(res, contentQuery, `Content_Data_${dayjs().format('YYYYMMDD')}.csv`, 'Content Data');
        }

        // ── REVIEW RATING DATA EXPORT (rb_review_olap / rb_reviews_olap) — Streaming CSV ──
        // One row per review, as shown on the Review Rating page; only where the Review Rating tab is available
        if (isReviewExport) {
            if (![startDate, endDate].every(d => /^\d{4}-\d{2}-\d{2}$/.test(String(d)))) {
                return res.status(400).json({ error: 'Invalid date range' });
            }
            const reviewTable = await resolveReviewTable();
            if (!reviewTable) {
                return res.status(404).json({ error: 'Review Rating data is not available for this account' });
            }
            const reviewQuery = buildReviewOlapExportQuery({
                table: reviewTable,
                platform,
                brand,
                category: format,
                startDate,
                endDate: !isQcUser && dayjs(endDate).isAfter(maxAllowedDate) ? dayjs(maxAllowedDate).format('YYYY-MM-DD') : endDate,
            });
            console.log(`[downloadReport] Streaming Review Rating Data CSV from ${reviewTable}`);
            return streamCsvResponse(res, reviewQuery, `Review_Rating_Data_${dayjs().format('YYYYMMDD')}.csv`, 'Review Rating Data');
        }

        // ── DARKSTORE DATA EXPORT (rb_pdp_week) — Streaming CSV ──
        // Streams rows directly from ClickHouse → CSV → HTTP response.
        // This avoids loading millions of rows into memory (which caused OOM / Docker crashes).
        if (isDarkstoreMode) {
            const currentDb = getCurrentDbName() || 'drl';
            const hasLocalWeekTable = await checkTableExists('rb_pdp_week');
            const weekTable = hasLocalWeekTable ? `${currentDb}.rb_pdp_week` : 'drl.rb_pdp_week';
            const hasLocationDarkstoreTable = await checkTableExists('rb_location_darkstore');

            const darkstoreConds = [];
            const pCond = buildInClause('platform_name', platform);
            if (pCond) darkstoreConds.push(pCond);
            const bCond = buildInClause('brand_name', brand);
            if (bCond) darkstoreConds.push(bCond);
            const lCond = buildInClause('location_name', city);
            if (lCond) darkstoreConds.push(lCond);
            const cCond = buildInClause('brand_category_name', format);
            if (cCond) darkstoreConds.push(cCond);

            // Filter strictly by date portion of created_on without time
            darkstoreConds.push(`toDate(created_on) >= toDate('${startDate}') AND toDate(created_on) <= toDate('${endDate}')`);
            darkstoreConds.push(`created_on IS NOT NULL`);

            const darkstoreWhere = darkstoreConds.length > 0 ? `WHERE ${darkstoreConds.join(' AND ')}` : '';

            // Build state_map CTE and join if rb_location_darkstore table exists
            const stateMapCTE = hasLocationDarkstoreTable
                ? `,
                state_map AS
                (
                    SELECT DISTINCT
                        toString(location_id) AS loc_id,
                        location_state
                    FROM rb_location_darkstore
                    WHERE location_id IS NOT NULL AND toString(location_id) != '' AND toString(location_id) != '0'
                )`
                : '';
            const stateJoin = hasLocationDarkstoreTable
                ? `LEFT JOIN state_map sm
                    ON toString(b.location_id) = sm.loc_id`
                : '';
            const stateCol = hasLocationDarkstoreTable
                ? `sm.location_state AS State,`
                : `'' AS State,`;

            const darkstoreQuery = `
                WITH base AS
                (
                    SELECT
                        toDate(created_on) AS created_date,
                        platform_name,
                        brand_name,
                        brand_category_name,
                        location_name,
                        pincode,
                        pincode_area,
                        web_pid,
                        sku_name,
                        pdp_page_url,
                        osa,
                        osa_remark,
                        location_id
                    FROM ${weekTable}
                    ${darkstoreWhere}
                ),
                platform_count AS
                (
                    SELECT
                        created_date,
                        platform_name,
                        COUNT(DISTINCT location_id) AS total_platform_darkstores
                    FROM base
                    GROUP BY
                        created_date,
                        platform_name
                ),
                city_count AS
                (
                    SELECT
                        created_date,
                        platform_name,
                        location_name,
                        COUNT(DISTINCT location_id) AS total_darkstore_cities
                    FROM base
                    GROUP BY
                        created_date,
                        platform_name,
                        location_name
                ),
                sku_city_listing AS
                (
                    SELECT
                        created_date,
                        platform_name,
                        web_pid,
                        location_name,
                        COUNT(DISTINCT
                            CASE
                                WHEN lower(osa_remark) IN ('instock', 'oos')
                                THEN location_id
                            END
                        ) AS listed_darkstore_cities
                    FROM base
                    GROUP BY
                        created_date,
                        platform_name,
                        web_pid,
                        location_name
                )${stateMapCTE}
                SELECT
                    toString(b.created_date) AS DATE,
                    b.platform_name AS platform,
                    b.brand_name AS brand,
                    b.brand_category_name AS category,
                    b.location_name AS location,
                    ${stateCol}
                    b.pincode AS Pincode,
                    b.pincode_area,
                    IF(
                        lower(b.platform_name) IN (
                            'flipkart', 'flipkart_minutes', 'flipkart minutes', 'fk_minutes', 'fk minutes',
                            'amazon', 'amazon_now', 'amazon now', 'amazon_fresh', 'amazon fresh', 'amz_now', 'amz now',
                            'instamart', 'swiggy_instamart', 'swiggy instamart'
                        ),
                        upper(toString(b.web_pid)),
                        b.web_pid
                    ) AS web_pid,
                    b.sku_name AS sku,
                    b.pdp_page_url AS pdp_page,
                    b.osa,
                    b.osa_remark,
                    b.location_id,
                    pc.total_platform_darkstores AS \`Total Dark store on platform\`,
                    cc.total_darkstore_cities AS \`Total City Dark Store\`,
                    scl.listed_darkstore_cities AS \`Listed City Dark Store\`,
                    ROUND(
                        scl.listed_darkstore_cities * 100.0
                        / NULLIF(cc.total_darkstore_cities, 0),
                        2
                    ) AS \`City Listing %\`
                FROM base b
                LEFT JOIN platform_count pc
                    ON b.created_date = pc.created_date
                    AND b.platform_name = pc.platform_name
                LEFT JOIN city_count cc
                    ON b.created_date = cc.created_date
                    AND b.platform_name = cc.platform_name
                    AND b.location_name = cc.location_name
                LEFT JOIN sku_city_listing scl
                    ON b.created_date = scl.created_date
                    AND b.platform_name = scl.platform_name
                    AND b.web_pid = scl.web_pid
                    AND b.location_name = scl.location_name
                ${stateJoin}
                ORDER BY b.created_date DESC
            `;

            console.log(`[downloadReport] Streaming Darkstore CSV from ${weekTable}`);

            return streamCsvResponse(res, darkstoreQuery, `Darkstore_Data_${dayjs().format('YYYYMMDD')}.csv`, 'Darkstore');
        }


        let query = '';
        const conditions = [];
        const nonDateConditionsT = [];

        const pushFilterCond = (columnName, value) => {
            if (!columnName || columnName === '0') return;
            const c = buildInClause(columnName, value);
            if (c) conditions.push(c);
            const ct = buildInClause(`t.${columnName}`, value);
            if (ct) nonDateConditionsT.push(ct);
        };

        pushFilterCond(col('Platform'), platform);
        pushFilterCond(col('Brand'), brand);
        pushFilterCond(col('Location'), city);
        pushFilterCond(catCol, format);
        if (rawResellerCol && resellerParam) {
            pushFilterCond(rawResellerCol, resellerParam);
        }

        conditions.push(`toDate(${col('DATE')}) BETWEEN '${startDate}' AND '${endDate}'`);
        if (!isQcUser) {
            conditions.push(`toDate(${col('DATE')}) <= '${maxAllowedDate}'`);
        }

        // Handle Granularity constraints
        const granularitySku = req.query.granularitySku || '';
        if (granularitySku.includes('(Own)') && !granularitySku.includes('Comp')) {
            // Filter to proprietary explicitly
            conditions.push(`toString(Comp_flag) = '0'`);
            nonDateConditionsT.push(`toString(t.${col('Comp_flag')}) = '0'`);
        }

        const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
        const whereConditionsT = [
            ...nonDateConditionsT,
            `toDate(t.${col('DATE')}) BETWEEN '${startDate}' AND '${endDate}'`,
            ...(!isQcUser ? [`toDate(t.${col('DATE')}) <= '${maxAllowedDate}'`] : []),
        ];
        const whereClauseT = whereConditionsT.length > 0 ? `WHERE ${whereConditionsT.join(' AND ')}` : '';

        // Standard reseller fragments for rb_pdp_olap queries
        const resellerSelect = resellerCol ? `, ${resellerCol} as Reseller_Name` : '';
        const resellerSelectT = resellerCol ? `, t.${resellerCol} as Reseller_Name` : '';
        const resellerGroup = resellerCol ? `, ${resellerCol}` : '';
        const resellerGroupT = resellerCol ? `, t.${resellerCol}` : '';

        const granTime = req.query.granularityTime || 'Daily';
        const daysInGran = granTime === 'Monthly' ? 30.0 : (granTime === 'Weekly' ? 7.0 : 1.0);
        const includeDoi = isDoiMetricRequested(req.query.metrics);

        // Check which optional tables exist for conditional JOINs
        const [hasKwOlap, hasLocationDarkstore] = await Promise.all([
            checkTableExists('rb_kw_olap'),
            checkTableExists('rb_location_darkstore'),
        ]);

        if (reportType === "Availability Analysis") {
            // Build optional CTEs/JOINs based on table existence
            const sosCte = hasKwOlap ? `
                WITH sos_stats AS (
                    SELECT 
                        toDate(DATE) as DATE, platform_name as Platform, brand as Brand, keyword_category as Category,
                        count() as brand_kw_count
                    FROM rb_kw_olap
                    WHERE toDate(DATE) BETWEEN '${startDate}' AND '${endDate}'
                    GROUP BY DATE, Platform, Brand, Category
                ),
                total_kw_stats AS (
                    SELECT 
                        toDate(DATE) as DATE, platform_name as Platform, keyword_category as Category,
                        count() as total_kw_count
                    FROM rb_kw_olap
                    WHERE toDate(DATE) BETWEEN '${startDate}' AND '${endDate}'
                    GROUP BY DATE, Platform, Category
                )` : '';

            const sosJoin = hasKwOlap ? `
                LEFT JOIN sos_stats s ON toDate(t.DATE) = s.DATE AND t.Platform = s.Platform AND t.Brand = s.Brand AND t.${catCol} = s.Category
                LEFT JOIN total_kw_stats tot ON toDate(t.DATE) = tot.DATE AND t.Platform = tot.Platform AND t.${catCol} = tot.Category` : '';

            const metroJoin = hasLocationDarkstore ? `
                LEFT JOIN (
                    SELECT DISTINCT LOWER(location) as location, 1 as is_metro
                    FROM rb_location_darkstore
                    WHERE tier = 'Tier 1'
                ) m ON LOWER(t.Location) = m.location` : '';

            const sosCol = hasKwOlap ? `round(any(s.brand_kw_count) / nullIf(any(tot.total_kw_count), 0) * 100, 2) as SOS_Percentage,` : '';
            const metroCol = hasLocationDarkstore ? `round(SUM(if(m.is_metro = 1, toFloat64(t.${col('neno_osa')}), 0)) / nullIf(SUM(if(m.is_metro = 1, toFloat64(t.${col('deno_osa')}), 0)), 0) * 100, 2) as Metro_City_Stock_Availability` : `0 as Metro_City_Stock_Availability`;

            const hasWebPidInAvail = (req.query.granularitySku || '').includes('SKU');
            const webPidSelectInAvail = hasWebPidInAvail ? `, t.${col('Web_Pid')} as Web_Pid` : '';
            const webPidGroupInAvail = hasWebPidInAvail ? `, t.${col('Web_Pid')}` : '';

            const availDoiDims = [
                { key: 'Platform', expr: `t.${col('Platform')}` },
                { key: 'Brand', expr: `t.${col('Brand')}` },
                { key: 'City', expr: `t.${col('Location')}` },
                { key: 'Format', expr: `t.${catCol}` },
                { key: 'Product', expr: `t.${col('Product')}` },
                ...(resellerCol ? [{ key: 'Reseller_Name', expr: `t.${resellerCol}` }] : []),
                ...(hasWebPidInAvail ? [{ key: 'Web_Pid', expr: `t.${col('Web_Pid')}` }] : []),
            ];
            const availDoi = includeDoi ? buildDashboardDoiQueryParts({
                col,
                nonDateConditionsT,
                startDate,
                endDate,
                isQcUser,
                maxAllowedDate,
                timeBucketExpr: 'd',
                outerTimeExpr: `toDate(t.${col('DATE')})`,
                dimensions: availDoiDims,
            }) : null;
            const availCte = availDoi
                ? (sosCte ? `${sosCte}, ${availDoi.ctes}` : `WITH ${availDoi.ctes}`)
                : sosCte;
            const availDoiJoin = availDoi ? availDoi.joinClause : '';
            const availDoiExpr = availDoi ? availDoi.doiExpr : '0';

            query = `
                ${availCte}
                SELECT 
                    t.${col('DATE')} as DATE, t.${col('Platform')} as Platform, t.${col('Brand')} as Brand, t.${col('Location')} as City, t.${catCol} as Format, t.${col('Product')} as Product${resellerSelectT}${webPidSelectInAvail},
                    round(SUM(toFloat64(t.${col('neno_osa')})) / nullIf(SUM(toFloat64(t.${col('deno_osa')})), 0) * 100, 2) as OSA_Percentage,
                    round(SUM(toFloat64(t.${col('buy_box_neno_osa')})) / nullIf(SUM(toFloat64(t.${col('deno_osa')})), 0) * 100, 2) as Buy_Box_Percentage,
                    round(100 - (SUM(toFloat64(t.${col('neno_osa')})) / nullIf(SUM(toFloat64(t.${col('deno_osa')})), 0) * 100), 2) as Stock_Out_Percentage,
                    ${availDoiExpr} as DOI,
                    SUM(toFloat64(t.${col('Inventory')})) as SOH,
                    round(SUM(assumeNotNull(t.${col('Qty_Sold')})) / ${daysInGran}, 2) as DRR,
                    round(SUM(toFloat64(t.${col('buy_box_neno_osa')})) / nullIf(SUM(toFloat64(t.${col('deno_osa')})), 0) * 100, 2) as Fillrate_Percentage,
                    ${sosCol}
                    round(SUM(toFloat64(t.${col('Inventory')})) / nullIf(SUM(toFloat64(t.${col('MSL')})), 0) * 100, 2) as PSL,
                    COUNT(DISTINCT t.${col('Web_Pid')}) as Assortment,
                    ${metroCol}
                FROM rb_pdp_olap t
                ${sosJoin}
                ${metroJoin}
                ${availDoiJoin}
                ${whereClauseT}
                GROUP BY t.DATE, t.Platform, t.Brand, t.Location, t.${catCol}, t.Product${resellerGroupT}${webPidGroupInAvail}
                ORDER BY t.DATE DESC
            `;
        } else if (reportType === "Visibility Analysis") {
            query = `
                SELECT 
                    toDate(t.DATE) as DATE, t.platform_name as Platform, t.brand as Brand, t.keyword_category as Keyword_Category, t.keyword_type as Keyword_Type,
                    round(sumIf(toFloat64OrZero(toString(t.overall)), toString(t.flag) = '1' OR t.flag = 1) * 100.0 / nullIf(sumIf(toFloat64OrZero(toString(t.overall)), 1=1), 0), 2) as Overall_SOS_Percentage,
                    round(sumIf(toFloat64OrZero(toString(t.spons)), toString(t.flag) = '1' OR t.flag = 1) * 100.0 / nullIf(sumIf(toFloat64OrZero(toString(t.spons)), 1=1), 0), 2) as Sponsored_SOS_Percentage,
                    round(sumIf(toFloat64OrZero(toString(t.organic)), toString(t.flag) = '1' OR t.flag = 1) * 100.0 / nullIf(sumIf(toFloat64OrZero(toString(t.organic)), 1=1), 0), 2) as Organic_SOS_Percentage,
                    round(avgIf(toInt64OrZero(toString(t.POSITION)), toInt32(t.spons) = 1), 2) as Ad_POS,
                    round(avgIf(toInt64OrZero(toString(t.POSITION)), toInt32(t.spons) != 1), 2) as Org_Pos
                FROM rb_kw_olap t
                WHERE toDate(t.DATE) BETWEEN '${startDate}' AND '${endDate}'
                ${!isQcUser ? `AND toDate(t.DATE) <= '${maxAllowedDate}'` : ''}
                ${buildInClause('t.platform_name', platform) ? `AND ${buildInClause('t.platform_name', platform)}` : ''}
                ${buildInClause('t.brand', brand) ? `AND ${buildInClause('t.brand', brand)}` : ''}
                GROUP BY DATE, Platform, Brand, t.keyword_category, t.keyword_type
                ORDER BY DATE DESC
            `;
        } else if (reportType === "Market Share") {
            // Use rb_brand_ms if it exists, otherwise fall back to rb_ms_olap
            const hasBrandMs = await checkTableExists('rb_brand_ms');
            const msTable = hasBrandMs ? 'rb_brand_ms' : 'rb_ms_olap';
            const msDateCol = hasBrandMs ? 'created_on' : 'created_on';
            const msBrandCol = hasBrandMs ? 'brand' : 'group_brand';

            // Filter for only 12 specific cities as requested
            const allowedCities = ['Ahmedabad', 'Mumbai', 'Pune', 'Hyderabad', 'Bengaluru', 'Chennai', 'Kolkata', 'Lucknow', 'Delhi', 'Gurgaon', 'Faridabad', 'Chandigarh'];
            const cityFilter = `AND location IN ('${allowedCities.join("','")}')`;

            query = `
                SELECT 
                    toDate(${msDateCol}) as DATE, ${msBrandCol} as Brand, category as Category, location as City,
                    SUM(sales) as Sales_Value,
                    ROUND(SUM(sales) / nullIf(SUM(SUM(sales)) OVER (PARTITION BY DATE, category, location), 0) * 100, 2) as Market_Share_Percentage
                FROM ${msTable}
                WHERE toDate(${msDateCol}) BETWEEN '${startDate}' AND '${endDate}'
                ${!isQcUser ? `AND toDate(${msDateCol}) <= '${maxAllowedDate}'` : ''}
                ${buildInClause(msBrandCol, brand) ? `AND ${buildInClause(msBrandCol, brand)}` : ''}
                ${buildInClause('location', city) ? `AND ${buildInClause('location', city)}` : ''}
                ${cityFilter}
                GROUP BY DATE, ${msBrandCol}, category, location
                ORDER BY DATE DESC
            `;
        } else if (reportType === "Sales Data") {
            // To calculate historical comparisons, we fetch a wider range (up to 13 months back)
            const widerStartDate = dayjs(startDate).subtract(13, 'month').format('YYYY-MM-DD');
            query = `
                WITH daily_agg AS (
                    SELECT 
                        toDate(DATE) as DATE, Platform, Brand, Location as City, ${catCol} as Format, Product${resellerSelect},
                        SUM(toFloat64(Sales)) as daily_sales,
                        SUM(assumeNotNull(Qty_Sold)) as daily_orders
                    FROM rb_pdp_olap
                    WHERE toDate(DATE) BETWEEN '${widerStartDate}' AND '${endDate}'
                    ${!isQcUser ? `AND toDate(DATE) <= '${maxAllowedDate}'` : ''}
                    ${buildInClause('Platform', platform) ? `AND ${buildInClause('Platform', platform)}` : ''}
                    ${buildInClause('Brand', brand) ? `AND ${buildInClause('Brand', brand)}` : ''}
                    ${buildInClause('Location', city) ? `AND ${buildInClause('Location', city)}` : ''}
                    ${buildInClause(catCol, format) ? `AND ${buildInClause(catCol, format)}` : ''}
                    ${resellerCol && resellerParam && buildInClause(resellerCol, resellerParam) ? `AND ${buildInClause(resellerCol, resellerParam)}` : ''}
                    GROUP BY DATE, Platform, Brand, City, Format, Product${resellerGroup}
                ),
                running_metrics AS (
                    SELECT 
                        *,
                        SUM(daily_sales) OVER (PARTITION BY Platform, Brand, City, Format, Product${resellerGroup}, toStartOfMonth(DATE) ORDER BY DATE) as MTD_Sales,
                        SUM(daily_sales) OVER (PARTITION BY Platform, Brand, City, Format, Product${resellerGroup}, toStartOfYear(DATE) ORDER BY DATE) as YTD_Sales
                    FROM daily_agg
                )
                SELECT 
                    t.DATE as DATE, t.Platform as Platform, t.Brand as Brand, t.City as City, t.Format as Format, t.Product as Product${resellerSelectT},
                    round(t.daily_sales, 2) as Overall_Sales,
                    t.daily_orders as Orders,
                    round(t.daily_sales / nullIf(t.daily_orders, 0), 2) as ASP,
                    round(t.MTD_Sales, 2) as MTD_Sales,
                    round(pm.MTD_Sales, 2) as PREV_MONTH_MTD,
                    round(t.YTD_Sales, 2) as YTD_Sales,
                    round(ly.daily_sales, 2) as LAST_YEAR_SALES,
                    
                    round(t.MTD_Sales / nullIf(toDayOfMonth(t.DATE), 0), 2) as Current_DRR,
                    -- Projected Sales: DRR * Total days in month
                    round(Current_DRR * toDayOfMonth(date_add(month, 1, toStartOfMonth(t.DATE)) - 1), 2) as Projected_Sales,
                    
                    round(t.daily_sales / nullIf(SUM(t.daily_sales) OVER (PARTITION BY t.DATE, t.Platform, t.City), 0) * 100, 2) as Revenue_Share
                FROM running_metrics t
                LEFT JOIN daily_agg ly ON 
                    t.Platform = ly.Platform AND t.Brand = ly.Brand AND t.City = ly.City AND t.Format = ly.Format AND t.Product = ly.Product${resellerCol ? ` AND t.${resellerCol} = ly.${resellerCol}` : ''}
                    AND t.DATE = date_add(year, 1, ly.DATE)
                LEFT JOIN running_metrics pm ON 
                    t.Platform = pm.Platform AND t.Brand = pm.Brand AND t.City = pm.City AND t.Format = pm.Format AND t.Product = pm.Product${resellerCol ? ` AND t.${resellerCol} = pm.${resellerCol}` : ''}
                    AND t.DATE = date_add(month, 1, pm.DATE)
                WHERE t.DATE BETWEEN '${startDate}' AND '${endDate}'
                ${!isQcUser ? `AND toDate(t.DATE) <= '${maxAllowedDate}'` : ''}
                ORDER BY t.DATE DESC
            `;
        } else if (reportType === "Master Dump") {
            const [hasKwOlap, hasLocationDarkstore, hasBrandMs, hasPmOlap] = await Promise.all([
                checkTableExists('rb_kw_olap'),
                checkTableExists('rb_location_darkstore'),
                checkTableExists('rb_brand_ms'),
                checkTableExists('rb_pm_olap')
            ]);
            const msTable = hasBrandMs ? 'rb_brand_ms' : 'rb_ms_olap';
            const msDateCol = hasBrandMs ? 'created_on' : 'created_on';
            const msBrandCol = hasBrandMs ? 'brand' : 'group_brand';

            // 1. Time Granularity handling
            let timeAgg = `toDate(t.DATE)`;
            let cteTimeAgg = `toDate(DATE)`;
            let cteMsDateAgg = `toDate(${msDateCol})`;
            if (granTime === "Weekly") {
                timeAgg = `toStartOfWeek(toDate(t.DATE))`;
                cteTimeAgg = `toStartOfWeek(toDate(DATE))`;
                cteMsDateAgg = `toStartOfWeek(toDate(${msDateCol}))`;
            }
            if (granTime === "Monthly") {
                timeAgg = `toStartOfMonth(toDate(t.DATE))`;
                cteTimeAgg = `toStartOfMonth(toDate(DATE))`;
                cteMsDateAgg = `toStartOfMonth(toDate(${msDateCol}))`;
            }

            // 2. Geography / Location Granularity handling
            let reqDimensions = req.query.dimensions ? req.query.dimensions.split(',') : ['Platform', 'Brand', 'City', 'Category', 'Product'];
            if (req.query.granularityGeo === "Pan India" || isOnlyPm) {
                reqDimensions = reqDimensions.filter(d => d !== 'City' && d !== 'Location');
            }

            const granSku = req.query.granularitySku || '';
            const isOwnOnly = granSku.includes('(Own)') && !granSku.includes('Comp');

            const [msCols, kwCols, pmCols] = await Promise.all([
                getTableColumns(msTable).catch(() => new Map()),
                getTableColumns('rb_kw_olap').catch(() => new Map()),
                (hasPmOlap ? getTableColumns('rb_pm_olap').catch(() => new Map()) : new Map()),
            ]);

            let kwFlagCond = "";
            if (isOwnOnly) {
                if (kwCols.has('flag')) kwFlagCond = " AND toString(flag) = '1'";
                else if (kwCols.has('comp_flag')) kwFlagCond = " AND comp_flag = 0";
                else if (kwCols.has('Comp_flag')) kwFlagCond = " AND Comp_flag = 0";
            }

            let msFlagCond = "";
            if (isOwnOnly) {
                if (msCols.has('flag')) msFlagCond = " AND toString(flag) = '1'";
                else if (msCols.has('comp_flag')) msFlagCond = " AND comp_flag = 0";
                else if (msCols.has('Comp_flag')) msFlagCond = " AND Comp_flag = 0";
            }

            let hasPlatform = true; // Platform is ALWAYS included in exported report!
            let hasBrand = reqDimensions.includes('Brand');
            let hasCity = !isOnlyPm && (reqDimensions.includes('City') || reqDimensions.includes('Location'));
            let hasFormat = reqDimensions.includes('Category') || reqDimensions.includes('Format');
            let hasProduct = !isOnlyPm && (reqDimensions.includes('Product') || reqDimensions.includes('SKU'));

            // Force override dimensions based on explicit SKU constraints
            if (!isOnlyPm) {
                if (granSku.includes('SKU')) {
                    hasProduct = true;
                    hasBrand = true;
                } else if (granSku.includes('Brand')) {
                    hasBrand = true;
                } else if (granSku.includes('Category')) {
                    hasFormat = true;
                }
            }

            // Detect if Product (SKU) or Location (City) filter/dimension is applied
            const hasLocationFilter = Boolean(
                (city && city !== 'All' && !city.startsWith('All ')) ||
                (req.query.location && req.query.location !== 'All' && !req.query.location.startsWith('All '))
            );
            const hasProductFilter = Boolean(
                (req.query.product && req.query.product !== 'All' && !req.query.product.startsWith('All ')) ||
                (req.query.sku && req.query.sku !== 'All' && !req.query.sku.startsWith('All '))
            );
            const hasLocationDim = hasCity;
            const hasProductDim = hasProduct;

            // When Product or Location is present, fetch PM from rb_pdp_olap;
            // otherwise (up to channel, platform, Brand, Category, keyword, keyword_type), fetch PM from rb_pm_olap.
            const usePdpForPm = !hasPmOlap || hasLocationFilter || hasProductFilter || hasLocationDim || hasProductDim;

            const dimSelects = [];
            const dimGroups = [];
            if (hasPlatform) { dimSelects.push(`t.${col('Platform')} as Platform`); dimGroups.push(`Platform`); }
            if (hasBrand) { dimSelects.push(`t.${col('Brand')} as Brand`); dimGroups.push(`Brand`); }
            if (hasCity) { dimSelects.push(`t.${col('Location')} as City`); dimGroups.push(`City`); }
            if (hasFormat) { dimSelects.push(`t.${catCol} as Format`); dimGroups.push(`Format`); }
            if (hasProduct) { dimSelects.push(`t.${col('Product')} as Product`); dimGroups.push(`Product`); }
            if (granSku.includes('SKU')) { dimSelects.push(`t.${col('Web_Pid')} as Web_Pid`); dimGroups.push(`Web_Pid`); }
            if (resellerCol) { dimSelects.push(`t.${resellerCol} as Reseller_Name`); dimGroups.push(`Reseller_Name`); }

            const dimGroupStr = dimGroups.length > 0 ? ', ' + dimGroups.join(', ') : '';

            if (isOnlyPm && hasPmOlap && !usePdpForPm) {
                const pmPlatformCol = resolveColumn(pmCols, 'Platform', 'Platform');
                const pmBrandCol = resolveColumn(pmCols, 'brand', 'brand');
                const pmCatCol = resolveColumn(pmCols, 'category', 'category');
                const pmChannelCol = pmCols.has('channel') ? resolveColumn(pmCols, 'channel', 'channel') : null;
                const pmKeywordCol = pmCols.has('keyword') ? resolveColumn(pmCols, 'keyword', 'keyword') : null;
                const pmKeywordTypeCol = pmCols.has('keyword_type') ? resolveColumn(pmCols, 'keyword_type', 'keyword_type') : null;
                const pmDateCol = resolveColumn(pmCols, 'DATE', 'DATE');

                const pmSpendCol = resolveColumn(pmCols, 'ad_spend', 'ad_spend');
                const pmSalesCol = resolveColumn(pmCols, 'Ad_sales', 'Ad_sales');
                const pmClicksCol = resolveColumn(pmCols, 'ad_click', 'ad_click');
                const pmImpCol = resolveColumn(pmCols, 'impressions', 'impressions');
                const pmQtyCol = resolveColumn(pmCols, 'ad_quantity_sold', 'ad_quantity_sold');

                const pmConds = [];
                pmConds.push(`toDate(${pmDateCol}) BETWEEN '${startDate}' AND '${endDate}'`);
                if (!isQcUser) pmConds.push(`toDate(${pmDateCol}) <= '${maxAllowedDate}'`);
                const platCond = buildInClause(pmPlatformCol, platform);
                if (platCond) pmConds.push(platCond);
                const bCond = buildInClause(pmBrandCol, brand);
                if (bCond) pmConds.push(bCond);
                const cCond = buildInClause(pmCatCol, format);
                if (cCond) pmConds.push(cCond);
                if (pmChannelCol && req.query.channel) {
                    const chanCond = buildInClause(pmChannelCol, req.query.channel);
                    if (chanCond) pmConds.push(chanCond);
                }
                if (pmKeywordCol && req.query.keyword) {
                    const kwCond = buildInClause(pmKeywordCol, req.query.keyword);
                    if (kwCond) pmConds.push(kwCond);
                }
                if (pmKeywordTypeCol && req.query.keyword_type) {
                    const kwtCond = buildInClause(pmKeywordTypeCol, req.query.keyword_type);
                    if (kwtCond) pmConds.push(kwtCond);
                }

                const pmWhere = pmConds.length > 0 ? `WHERE ${pmConds.join(' AND ')}` : '';

                const pmDateAgg = cteTimeAgg.replace(/\bDATE\b/g, pmDateCol);
                const pmDimsSelect = [`${pmDateAgg} as DATE`, `${pmPlatformCol} as Platform`];
                const pmDimsGroup = [`DATE`, `${pmPlatformCol}`];
                const pmOuterDims = [`DATE`, `Platform`];

                if (hasBrand) {
                    pmDimsSelect.push(`${pmBrandCol} as Brand`);
                    pmDimsGroup.push(`${pmBrandCol}`);
                    pmOuterDims.push(`Brand`);
                }
                if (hasFormat) {
                    pmDimsSelect.push(`${pmCatCol} as Format`);
                    pmDimsGroup.push(`${pmCatCol}`);
                    pmOuterDims.push(`Format`);
                }
                if (pmChannelCol && (reqDimensions.includes('Channel') || req.query.channel)) {
                    pmDimsSelect.push(`${pmChannelCol} as Channel`);
                    pmDimsGroup.push(`${pmChannelCol}`);
                    pmOuterDims.push(`Channel`);
                }
                if (pmKeywordCol && (reqDimensions.includes('Keyword') || req.query.keyword)) {
                    pmDimsSelect.push(`${pmKeywordCol} as Keyword`);
                    pmDimsGroup.push(`${pmKeywordCol}`);
                    pmOuterDims.push(`Keyword`);
                }
                if (pmKeywordTypeCol && (reqDimensions.includes('Keyword Type') || reqDimensions.includes('keyword_type') || req.query.keyword_type)) {
                    pmDimsSelect.push(`${pmKeywordTypeCol} as Keyword_Type`);
                    pmDimsGroup.push(`${pmKeywordTypeCol}`);
                    pmOuterDims.push(`Keyword_Type`);
                }

                query = `
                    WITH base_metrics AS (
                        SELECT 
                            ${pmDimsSelect.join(', ')},
                            SUM(ifNull(toFloat64OrZero(toString(${pmSpendCol})), 0)) as total_spend,
                            SUM(ifNull(toFloat64OrZero(toString(${pmSalesCol})), 0)) as total_inorganic_sales,
                            SUM(ifNull(toFloat64OrZero(toString(${pmImpCol})), 0)) as total_impressions,
                            SUM(ifNull(toFloat64OrZero(toString(${pmClicksCol})), 0)) as total_clicks,
                            SUM(ifNull(toFloat64OrZero(toString(${pmQtyCol})), 0)) as total_orders
                        FROM rb_pm_olap
                        ${pmWhere}
                        GROUP BY ${pmDimsGroup.join(', ')}
                    )
                    SELECT 
                        ${pmOuterDims.join(', ')},
                        round(total_spend, 2) as Spend,
                        round(total_inorganic_sales, 2) as Inorganic_Sales,
                        total_impressions as Impressions,
                        total_clicks as Clicks,
                        total_orders as Orders,
                        round(${buildPmConversionSql({ ordersExpr: 'total_orders', impressionsExpr: 'total_impressions', clicksExpr: 'total_clicks', platformExpr: 'Platform', platformFilter: platform, table: 'rb_pm_olap' })}, 2) as Conversion_Rate,
                        round(if(total_spend > 0, total_inorganic_sales / total_spend, 0), 2) as ROAS,
                        round(if(total_clicks > 0, total_spend / total_clicks, 0), 2) as CPC,
                        round(if(total_impressions > 0, (total_spend / total_impressions) * 1000, 0), 2) as CPM,
                        round(if(total_orders > 0, total_inorganic_sales / total_orders, 0), 2) as AOV
                    FROM base_metrics
                    ORDER BY DATE DESC
                `;
            } else {
            // Handle CTE mappings tightly aligned to base query
            // SOS = this brand's share of the whole platform/category shelf (top 10 positions), as on the dashboard.
            // The denominator sums across every brand, so it must not be split by Brand.
            const sosPartition = ['DATE', 'Platform', ...(hasFormat ? ['Category'] : [])].join(', ');
            const sosTop10 = 'toInt64OrZero(toString(POSITION)) <= 10';
            const sosNumCond = hasBrand ? sosTop10 : `(toString(flag) = '1' OR flag = 1) AND ${sosTop10}`;
            const sosPct = (c) => `round(sumIf(toFloat64OrZero(toString(${c})), ${sosNumCond}) * 100.0 / nullIf(sum(sumIf(toFloat64OrZero(toString(${c})), ${sosTop10})) OVER (PARTITION BY ${sosPartition}), 0), 2)`;

            let sosGroupCols = ['DATE'];
            let sosSelectCols = [`${cteTimeAgg} as DATE`];
            let sosJoinOn = [`${timeAgg} = s.DATE`];

            let totGroupCols = ['DATE'];
            let totSelectCols = [`${cteTimeAgg} as DATE`];
            let totJoinOn = [`${timeAgg} = tot.DATE`];

            if (hasPlatform) {
                sosGroupCols.push('Platform'); sosSelectCols.push('platform_name as Platform'); sosJoinOn.push('t.Platform = s.Platform');
                totGroupCols.push('Platform'); totSelectCols.push('platform_name as Platform'); totJoinOn.push('t.Platform = tot.Platform');
            }
            if (hasBrand) {
                sosGroupCols.push('Brand'); sosSelectCols.push('brand as Brand'); sosJoinOn.push('t.Brand = s.Brand');
            }
            if (hasFormat) {
                sosGroupCols.push('Category'); sosSelectCols.push('keyword_category as Category'); sosJoinOn.push(`t.${catCol} = s.Category`);
                totGroupCols.push('Category'); totSelectCols.push('keyword_category as Category'); totJoinOn.push(`t.${catCol} = tot.Category`);
            }

            const sosCte = hasKwOlap ? `
                WITH sos_stats AS (
                    SELECT 
                        ${sosSelectCols.join(', ')},
                        ${sosPct('overall')} as overall_sos_pct,
                        ${sosPct('spons')} as spons_sos_pct,
                        ${sosPct('organic')} as org_sos_pct,
                        avgIf(toInt64OrZero(toString(POSITION)), toInt32(spons) = 1) as ad_pos,
                        avgIf(toInt64OrZero(toString(POSITION)), toInt32(spons) != 1) as org_pos
                    FROM rb_kw_olap
                    WHERE toDate(DATE) BETWEEN '${startDate}' AND '${endDate}'
                    ${!isQcUser ? `AND toDate(DATE) <= '${maxAllowedDate}'` : ''}
                    GROUP BY ${sosGroupCols.join(', ')}
                ),` : 'WITH ';

            const pricingCte = '';
            const pricingJoin = '';

            const msSelectLoc = hasCity ? ", location as Location" : "";
            const msGroupLoc = hasCity ? ", Location" : "";
            const msJoinLoc = hasCity ? " AND t.Location = ms.Location" : "";
            const cmsJoinLoc = hasCity ? " AND t.Location = cms.Location" : "";

            const msCte = `
                ms_stats AS (
                    SELECT 
                        ${cteMsDateAgg} as DATE, ${msBrandCol} as Brand, category as Category${msSelectLoc},
                        SUM(ifNull(toFloat64OrZero(toString(sales)), 0)) as brand_sales
                    FROM ${msTable}
                    WHERE toDate(${msDateCol}) BETWEEN '${startDate}' AND '${endDate}'${msFlagCond}
                      ${!isQcUser ? `AND toDate(${msDateCol}) <= '${maxAllowedDate}'` : ''}
                      AND sales IS NOT NULL
                    GROUP BY DATE, Brand, Category${msGroupLoc}
                ),
                -- Category total spans every brand (own + comp); applying msFlagCond here would inflate share to ~100%
                cat_ms_stats AS (
                    SELECT 
                        ${cteMsDateAgg} as DATE, category as Category${msSelectLoc},
                        SUM(ifNull(toFloat64OrZero(toString(sales)), 0)) as cat_sales
                    FROM ${msTable}
                    WHERE toDate(${msDateCol}) BETWEEN '${startDate}' AND '${endDate}'
                      ${!isQcUser ? `AND toDate(${msDateCol}) <= '${maxAllowedDate}'` : ''}
                      AND sales IS NOT NULL
                    GROUP BY DATE, Category${msGroupLoc}
                ),`;

            const catSizeSelectLoc = hasCity ? ", Location" : "";
            const catSizeGroupLoc = hasCity ? ", Location" : "";
            const catSizeJoinLoc = hasCity ? " AND t.Location = cs.Location" : "";

            const catSizeCte = `
                cat_size_stats AS (
                    SELECT 
                        ${cteTimeAgg} as DATE, Platform${catSizeSelectLoc},
                        SUM(toFloat64(Sales)) as Cat_Size
                    FROM rb_pdp_olap
                    WHERE toDate(DATE) BETWEEN '${startDate}' AND '${endDate}'
                    ${!isQcUser ? `AND toDate(DATE) <= '${maxAllowedDate}'` : ''}
                    GROUP BY DATE, Platform${catSizeGroupLoc}
                )`;

            const metroJoin = hasLocationDarkstore ? `
                LEFT JOIN (
                    SELECT DISTINCT LOWER(location) as location, 1 as is_metro
                    FROM rb_location_darkstore
                    WHERE tier = 'Tier 1'
                ) m ON LOWER(t.Location) = m.location` : '';

            const sosJoin = hasKwOlap ? `
                LEFT JOIN sos_stats s ON ${sosJoinOn.join(' AND ')}` : '';



            const msJoin = `
                LEFT JOIN ms_stats ms ON ${timeAgg} = ms.DATE AND t.Brand = ms.Brand AND t.${catCol} = ms.Category${msJoinLoc}
                LEFT JOIN cat_ms_stats cms ON ${timeAgg} = cms.DATE AND t.${catCol} = cms.Category${cmsJoinLoc}`;

            const catSizeJoin = `
                LEFT JOIN cat_size_stats cs ON ${timeAgg} = cs.DATE AND t.Platform = cs.Platform${catSizeJoinLoc}`;

            const pmPlatformCol = resolveColumn(pmCols, 'Platform', 'Platform');
            const pmBrandCol = resolveColumn(pmCols, 'brand', 'brand');
            const pmCategoryCol = resolveColumn(pmCols, 'category', 'category');
            const pmChannelCol = pmCols.has('channel') ? resolveColumn(pmCols, 'channel', 'channel') : null;
            const pmDateCol = resolveColumn(pmCols, 'DATE', 'DATE');
            const pmKeywordCol = pmCols.has('keyword') ? resolveColumn(pmCols, 'keyword', 'keyword') : null;
            const pmKeywordTypeCol = pmCols.has('keyword_type') ? resolveColumn(pmCols, 'keyword_type', 'keyword_type') : null;

            const pmSpendCol = resolveColumn(pmCols, 'ad_spend', 'ad_spend');
            const pmSalesCol = resolveColumn(pmCols, 'Ad_sales', 'Ad_sales');
            const pmClicksCol = resolveColumn(pmCols, 'ad_click', 'ad_click');
            const pmImpCol = resolveColumn(pmCols, 'impressions', 'impressions');
            const pmQtyCol = resolveColumn(pmCols, 'ad_quantity_sold', 'ad_quantity_sold');

            let pmGroupCols = ['DATE'];
            let pmSelectCols = [`${cteTimeAgg} as DATE`];
            let pmJoinOn = [`${timeAgg} = pm.DATE`];

            if (hasPlatform) {
                pmGroupCols.push('Platform');
                pmSelectCols.push(`${pmPlatformCol} as Platform`);
                pmJoinOn.push(`lower(t.${col('Platform')}) = lower(pm.Platform)`);
            }
            if (hasBrand) {
                pmGroupCols.push('Brand');
                pmSelectCols.push(`${pmBrandCol} as Brand`);
                pmJoinOn.push(`lower(t.${col('Brand')}) = lower(pm.Brand)`);
            }
            if (hasFormat) {
                pmGroupCols.push('Category');
                pmSelectCols.push(`${pmCategoryCol} as Category`);
                pmJoinOn.push(`lower(t.${catCol}) = lower(pm.Category)`);
            }
            if (reqDimensions.includes('Channel') && pmChannelCol) {
                pmGroupCols.push('Channel');
                pmSelectCols.push(`${pmChannelCol} as Channel`);
                pmJoinOn.push(`lower(t.${col('channel')}) = lower(pm.Channel)`);
            }

            const pmConditions = [];
            pmConditions.push(`toDate(${pmDateCol}) BETWEEN '${startDate}' AND '${endDate}'`);
            if (!isQcUser) {
                pmConditions.push(`toDate(${pmDateCol}) <= '${maxAllowedDate}'`);
            }
            const pmPlatCond = buildInClause(pmPlatformCol, platform);
            if (pmPlatCond) pmConditions.push(pmPlatCond);

            const pmBrandCond = buildInClause(pmBrandCol, brand);
            if (pmBrandCond) pmConditions.push(pmBrandCond);

            const pmFormatCond = buildInClause(pmCategoryCol, format);
            if (pmFormatCond) pmConditions.push(pmFormatCond);

            const channelParam = req.query.channel;
            if (channelParam && pmChannelCol) {
                const pmChanCond = buildInClause(pmChannelCol, channelParam);
                if (pmChanCond) pmConditions.push(pmChanCond);
            }
            if (req.query.keyword && pmKeywordCol) {
                const pmKwCond = buildInClause(pmKeywordCol, req.query.keyword);
                if (pmKwCond) pmConditions.push(pmKwCond);
            }
            if (req.query.keyword_type && pmKeywordTypeCol) {
                const pmKwTypeCond = buildInClause(pmKeywordTypeCol, req.query.keyword_type);
                if (pmKwTypeCond) pmConditions.push(pmKwTypeCond);
            }

            const pmCte = !usePdpForPm ? `,
                pm_stats AS (
                    SELECT 
                        ${pmSelectCols.join(', ')},
                        SUM(ifNull(toFloat64OrZero(toString(${pmImpCol})), 0)) as total_impressions,
                        SUM(ifNull(toFloat64OrZero(toString(${pmClicksCol})), 0)) as total_clicks,
                        round(SUM(ifNull(toFloat64OrZero(toString(${pmSpendCol})), 0)), 2) as total_spend,
                        round(SUM(ifNull(toFloat64OrZero(toString(${pmSalesCol})), 0)), 2) as total_inorganic_sales,
                        SUM(ifNull(toFloat64OrZero(toString(${pmQtyCol})), 0)) as total_orders
                    FROM rb_pm_olap
                    WHERE ${pmConditions.join(' AND ')}
                    GROUP BY ${pmGroupCols.join(', ')}
                )` : '';

            const pmJoin = !usePdpForPm ? `
                LEFT JOIN pm_stats pm ON ${pmJoinOn.join(' AND ')}` : '';

            const sosCol = hasKwOlap ? `
                    any(s.overall_sos_pct) as SOS_Percentage,
                    any(s.overall_sos_pct) as Overall_SOS_Percentage,
                    any(s.spons_sos_pct) as Sponsored_SOS_Percentage,
                    any(s.org_sos_pct) as Organic_SOS_Percentage,
                    round(any(s.ad_pos), 2) as Ad_POS,
                    round(any(s.org_pos), 2) as Org_Pos,
            ` : '';

            const metroCol = hasLocationDarkstore ? `round(SUM(if(m.is_metro = 1, toFloat64(t.${col('neno_osa')}), 0)) / nullIf(SUM(if(m.is_metro = 1, toFloat64(t.${col('deno_osa')}), 0)), 0) * 100, 2) as Metro_City_Stock_Availability,` : `0 as Metro_City_Stock_Availability,`;

            // If sosCte is empty, we must ensure the CTE starts properly with WITH
            const masterDoiDims = [];
            if (hasPlatform) masterDoiDims.push({ key: 'Platform', expr: `t.${col('Platform')}` });
            if (hasBrand) masterDoiDims.push({ key: 'Brand', expr: `t.${col('Brand')}` });
            if (hasCity) masterDoiDims.push({ key: 'City', expr: `t.${col('Location')}` });
            if (hasFormat) masterDoiDims.push({ key: 'Format', expr: `t.${catCol}` });
            if (hasProduct) masterDoiDims.push({ key: 'Product', expr: `t.${col('Product')}` });
            if (granSku.includes('SKU')) masterDoiDims.push({ key: 'Web_Pid', expr: `t.${col('Web_Pid')}` });
            if (resellerCol) masterDoiDims.push({ key: 'Reseller_Name', expr: `t.${resellerCol}` });

            const masterDoiBucket = granTime === 'Monthly'
                ? 'toStartOfMonth(d)'
                : (granTime === 'Weekly' ? 'toStartOfWeek(d)' : 'd');
            const masterDoi = includeDoi ? buildDashboardDoiQueryParts({
                col,
                nonDateConditionsT,
                startDate,
                endDate,
                isQcUser,
                maxAllowedDate,
                timeBucketExpr: masterDoiBucket,
                outerTimeExpr: timeAgg,
                dimensions: masterDoiDims,
            }) : null;
            const fullCte = (hasKwOlap ? sosCte : 'WITH ') + pricingCte + msCte + catSizeCte + pmCte + (masterDoi ? `, ${masterDoi.ctes}` : '');
            const masterDoiJoin = masterDoi ? masterDoi.joinClause : '';
            const masterDoiExpr = masterDoi ? masterDoi.doiExpr : '0';

            query = `
                ${fullCte}
                SELECT 
                    ${timeAgg} as DATE${dimSelects.length > 0 ? ', ' + dimSelects.join(', ') : ''},
                    -- Sales / Basics
                    SUM(toFloat64(t.${col('Sales')})) as Offtake,
                    SUM(assumeNotNull(t.${col('Qty_Sold')})) as Units_Sold,
                    SUM(assumeNotNull(t.${col('Qty_Sold')})) as Orders,
                    round(SUM(toFloat64(t.${col('Sales')})) / nullIf(SUM(assumeNotNull(t.${col('Qty_Sold')})), 0), 2) as ASP,

                    -- Availability
                    round(SUM(toFloat64(t.${col('neno_osa')})) / nullIf(SUM(toFloat64(t.${col('deno_osa')})), 0) * 100, 2) as Stock_Availability,
                    ${masterDoiExpr} as DOI,
                    round(avg(ifNull(toFloat64OrZero(toString(t.${col('listing_percent')})), 0)), 2) as Listing_Percentage,

                    -- PM (${!usePdpForPm ? 'from rb_pm_olap' : 'from rb_pdp_olap'})
                    ${!usePdpForPm ? `
                    any(pm.total_impressions) as Impressions,
                    any(pm.total_clicks) as Clicks,
                    round(any(pm.total_spend), 2) as Spend,
                    round(any(pm.total_inorganic_sales), 2) as Inorganic_Sales,
                    round(if(any(pm.total_spend) > 0, any(pm.total_inorganic_sales) / any(pm.total_spend), 0), 2) as ROAS,
                    round(${buildPmConversionSql({ ordersExpr: 'any(pm.total_orders)', impressionsExpr: 'any(pm.total_impressions)', clicksExpr: 'any(pm.total_clicks)', platformExpr: hasPlatform ? 'Platform' : null, platformFilter: platform, table: 'rb_pm_olap' })}, 2) as Conversion_Rate,
                    round(if(any(pm.total_impressions) > 0, (any(pm.total_spend) / any(pm.total_impressions)) * 1000, 0), 2) as CPM,
                    round(if(any(pm.total_clicks) > 0, any(pm.total_spend) / any(pm.total_clicks), 0), 2) as CPC,
                    round(if(any(pm.total_orders) > 0, any(pm.total_inorganic_sales) / any(pm.total_orders), 0), 2) as AOV,
                    ` : `
                    SUM(ifNull(toFloat64OrZero(toString(t.${col('Ad_Impressions')})), 0)) as Impressions,
                    SUM(ifNull(toFloat64OrZero(toString(t.${col('Ad_Clicks')})), 0)) as Clicks,
                    round(SUM(ifNull(toFloat64OrZero(toString(t.${col('Ad_Spend')})), 0)), 2) as Spend,
                    round(SUM(ifNull(toFloat64OrZero(toString(t.${col('Ad_Sales')})), 0)), 2) as Inorganic_Sales,
                    round(if(SUM(ifNull(toFloat64OrZero(toString(t.${col('Ad_Spend')})), 0)) > 0, SUM(ifNull(toFloat64OrZero(toString(t.${col('Ad_Sales')})), 0)) / SUM(ifNull(toFloat64OrZero(toString(t.${col('Ad_Spend')})), 0)), 0), 2) as ROAS,
                    round(if(SUM(ifNull(toFloat64OrZero(toString(t.${col('Ad_Clicks')})), 0)) > 0, (SUM(ifNull(toFloat64OrZero(toString(t.${col('Ad_Quantity_sold')})), 0)) / SUM(ifNull(toFloat64OrZero(toString(t.${col('Ad_Clicks')})), 0))) * 100, 0), 2) as Conversion_Rate,
                    round(if(SUM(ifNull(toFloat64OrZero(toString(t.${col('Ad_Impressions')})), 0)) > 0, (SUM(ifNull(toFloat64OrZero(toString(t.${col('Ad_Spend')})), 0)) / SUM(ifNull(toFloat64OrZero(toString(t.${col('Ad_Impressions')})), 0))) * 1000, 0), 2) as CPM,
                    round(if(SUM(ifNull(toFloat64OrZero(toString(t.${col('Ad_Clicks')})), 0)) > 0, SUM(ifNull(toFloat64OrZero(toString(t.${col('Ad_Spend')})), 0)) / SUM(ifNull(toFloat64OrZero(toString(t.${col('Ad_Clicks')})), 0)), 0), 2) as CPC,
                    round(if(SUM(ifNull(toFloat64OrZero(toString(t.${col('Ad_Quantity_sold')})), 0)) > 0, SUM(ifNull(toFloat64OrZero(toString(t.${col('Ad_Sales')})), 0)) / SUM(ifNull(toFloat64OrZero(toString(t.${col('Ad_Quantity_sold')})), 0)), 0), 2) as AOV,
                    `}

                    -- Inventory
                    SUM(toFloat64(t.${col('Inventory')})) as Current_Inventory,
                    SUM(toFloat64(t.${col('Inventory')})) as SOH,
                    round(SUM(assumeNotNull(t.${col('Qty_Sold')})) / ${daysInGran}, 2) as DRR,
                    SUM(toFloat64(t.${col('MSL')})) as Target_Inventory,
                    ${masterDoiExpr} as Days_Inventory_on_Hand,

                    -- Pricing
                    round(avg(toFloat64(t.${col('Selling_Price')})), 2) as Selling_Price,
                    round(avg(toFloat64(t.${col('Selling_Price')})), 2) as ECP,
                    round(avg(toFloat64(t.${col('MRP')})), 2) as MRP,
                    round(avg((toFloat64(t.${col('MRP')}) - toFloat64(t.${col('Selling_Price')})) / nullIf(toFloat64(t.${col('MRP')}), 0) * 100), 2) as Discount_Percentage,
                    
                    ${sosCol}
                    
                    ${!usePdpForPm ? `round((any(pm.total_spend) / nullIf(SUM(toFloat64(t.${col('Sales')})), 0)) * 100, 2) as BMI_Sales_Ratio,` : `round((SUM(toFloat64(t.${col('Ad_Spend')})) / nullIf(SUM(toFloat64(t.${col('Sales')})), 0)) * 100, 2) as BMI_Sales_Ratio,`}
                    round(avg(toFloat64(t.${col('Discount')})), 2) as Promo_Percentage,

                    -- Additional Availability KPIs
                    round(SUM(toFloat64(t.${col('neno_osa')})) / nullIf(SUM(toFloat64(t.${col('deno_osa')})), 0) * 100, 2) as OSA_Percentage,
                    round(SUM(toFloat64(t.${col('buy_box_neno_osa')})) / nullIf(SUM(toFloat64(t.${col('deno_osa')})), 0) * 100, 2) as Buy_Box_Percentage,
                    round(100 - (SUM(toFloat64(t.${col('neno_osa')})) / nullIf(SUM(toFloat64(t.${col('deno_osa')})), 0) * 100), 2) as Stock_Out_Percentage,
                    
                    round(SUM(toFloat64(t.${col('Inventory')})) / nullIf(SUM(toFloat64(t.${col('MSL')})), 0) * 100, 2) as PSL,
                    COUNT(DISTINCT t.${col('Web_Pid')}) as Assortment,
                    ${metroCol}

                    -- New Pricing, Sales, Category KPIs
                    any(ms.brand_sales) as Sales_Value,
                    round(any(ms.brand_sales) / nullIf(any(cms.cat_sales), 0) * 100, 2) as Market_Share_Percentage,
                    any(cs.Cat_Size) as Cat_Size
                    
                FROM rb_pdp_olap t
                ${metroJoin}
                ${sosJoin}
                ${pricingJoin}
                ${msJoin}
                ${catSizeJoin}
                ${pmJoin}
                ${masterDoiJoin}
                ${whereClauseT}
                GROUP BY DATE${dimGroupStr}
                ORDER BY DATE DESC
            `;
            }
        } else if (reportType === "Pricing Analysis") {
            query = `
                SELECT 
                    toDate(t.${col('DATE')}) as DATE, t.${col('Platform')} as Platform, t.${col('Brand')} as Brand, t.${col('Location')} as City, t.${catCol} as Format, t.${col('Product')} as Product${resellerSelectT},
                    round(avg(toFloat64(t.${col('Selling_Price')})), 2) as Selling_Price,
                    round(avg(toFloat64(t.${col('MRP')})), 2) as MRP,
                    round(avg((toFloat64(t.${col('MRP')}) - toFloat64(t.${col('Selling_Price')})) / nullIf(toFloat64(t.${col('MRP')}), 0) * 100), 2) as Discount_Percentage
                FROM rb_pdp_olap t
                ${whereClause.replace(/\b(Platform|Brand|Location|Category|DATE)\b/g, (m) => m === 'Category' ? catCol : 't.' + col(m))}
                GROUP BY DATE, Platform, Brand, City, Format, Product${resellerGroupT}
                ORDER BY DATE DESC
            `;
        } else if (reportType === "Performance Marketing") {
            const hasPmOlap = await checkTableExists('rb_pm_olap');
            const hasLocationFilter = Boolean(
                (city && city !== 'All' && !city.startsWith('All ')) ||
                (req.query.location && req.query.location !== 'All' && !req.query.location.startsWith('All '))
            );
            const hasProductFilter = Boolean(
                (req.query.product && req.query.product !== 'All' && !req.query.product.startsWith('All ')) ||
                (req.query.sku && req.query.sku !== 'All' && !req.query.sku.startsWith('All '))
            );
            const reqDims = req.query.dimensions ? req.query.dimensions.split(',') : [];
            const hasLocationDim = !isOnlyPm && (reqDims.includes('City') || reqDims.includes('Location'));
            const hasProductDim = !isOnlyPm && (reqDims.includes('Product') || reqDims.includes('SKU'));

            const usePdp = !hasPmOlap || hasLocationFilter || hasProductFilter || hasLocationDim || hasProductDim;
            const pmTable = usePdp ? 'rb_pdp_olap' : 'rb_pm_olap';
            const pmCols = await getTableColumns(pmTable).catch(() => new Map());

            if (usePdp) {
                // User filtered or selected Product or Location -> fetch from rb_pdp_olap
                const pmResellerCol = includeResellerColumn
                    ? (pmCols.has('reseller_name') ? pmCols.get('reseller_name')
                        : pmCols.has('reseller') ? pmCols.get('reseller')
                            : null)
                    : null;
                const pmResellerSelect = pmResellerCol ? `, ${pmResellerCol} as Reseller_Name` : '';
                const pmResellerGroup = pmResellerCol ? `, ${pmResellerCol}` : '';
                const pmResellerSelectBase = pmResellerCol ? `, Reseller_Name` : '';

                const spendCol = col('Ad_Spend');
                const salesCol = col('Ad_Sales');
                const impCol = col('Ad_Impressions');
                const clicksCol = col('Ad_Clicks');
                const qtyCol = col('Ad_Quantity_sold');

                query = `
                    WITH base_metrics AS (
                        SELECT 
                            ${col('DATE')} as DATE, ${col('Platform')} as Platform, ${col('Brand')} as Brand, ${col('Location')} as City, ${col(catCol)} as Format, ${col('Product')} as Product${pmResellerSelect},
                            SUM(ifNull(toFloat64OrZero(toString(${spendCol})), 0)) as total_spend,
                            SUM(ifNull(toFloat64OrZero(toString(${salesCol})), 0)) as total_inorganic_sales,
                            SUM(ifNull(toFloat64OrZero(toString(${impCol})), 0)) as total_impressions,
                            SUM(ifNull(toFloat64OrZero(toString(${clicksCol})), 0)) as total_clicks,
                            SUM(ifNull(toFloat64OrZero(toString(${qtyCol})), 0)) as total_orders
                        FROM rb_pdp_olap
                        ${whereClause.replace(/\b(Platform|Brand|Location|Category|DATE)\b/g, (match) => match === 'Category' ? col(catCol) : col(match))}
                        GROUP BY DATE, Platform, Brand, Location, ${catCol}, Product${pmResellerGroup}
                    )
                    SELECT 
                        DATE, Platform, Brand, City, Format, Product${pmResellerSelectBase},
                        round(total_spend, 2) as Spend,
                        round(total_inorganic_sales, 2) as Inorganic_Sales,
                        total_impressions as Impressions,
                        total_clicks as Clicks,
                        total_orders as Orders,
                        round(if(total_clicks > 0, (total_orders / total_clicks) * 100, 0), 2) as Conversion_Rate,
                        round(if(total_spend > 0, total_inorganic_sales / total_spend, 0), 2) as ROAS,
                        round(if(total_clicks > 0, total_spend / total_clicks, 0), 2) as CPC,
                        round(if(total_impressions > 0, (total_spend / total_impressions) * 1000, 0), 2) as CPM,
                        round(if(total_orders > 0, total_inorganic_sales / total_orders, 0), 2) as AOV
                    FROM base_metrics
                    ORDER BY DATE DESC
                `;
            } else {
                // Up to channel, platform, Brand, Category, keyword, keyword_type -> fetch from rb_pm_olap
                const pmPlatformCol = resolveColumn(pmCols, 'Platform', 'Platform');
                const pmBrandCol = resolveColumn(pmCols, 'brand', 'brand');
                const pmCatCol = resolveColumn(pmCols, 'category', 'category');
                const pmChannelCol = pmCols.has('channel') ? resolveColumn(pmCols, 'channel', 'channel') : null;
                const pmKeywordCol = pmCols.has('keyword') ? resolveColumn(pmCols, 'keyword', 'keyword') : null;
                const pmKeywordTypeCol = pmCols.has('keyword_type') ? resolveColumn(pmCols, 'keyword_type', 'keyword_type') : null;
                const pmDateCol = resolveColumn(pmCols, 'DATE', 'DATE');

                const pmSpendCol = resolveColumn(pmCols, 'ad_spend', 'ad_spend');
                const pmSalesCol = resolveColumn(pmCols, 'Ad_sales', 'Ad_sales');
                const pmClicksCol = resolveColumn(pmCols, 'ad_click', 'ad_click');
                const pmImpCol = resolveColumn(pmCols, 'impressions', 'impressions');
                const pmQtyCol = resolveColumn(pmCols, 'ad_quantity_sold', 'ad_quantity_sold');

                const pmConds = [];
                pmConds.push(`toDate(${pmDateCol}) BETWEEN '${startDate}' AND '${endDate}'`);
                if (!isQcUser) pmConds.push(`toDate(${pmDateCol}) <= '${maxAllowedDate}'`);
                const platCond = buildInClause(pmPlatformCol, platform);
                if (platCond) pmConds.push(platCond);
                const bCond = buildInClause(pmBrandCol, brand);
                if (bCond) pmConds.push(bCond);
                const cCond = buildInClause(pmCatCol, format);
                if (cCond) pmConds.push(cCond);
                if (pmChannelCol && req.query.channel) {
                    const chanCond = buildInClause(pmChannelCol, req.query.channel);
                    if (chanCond) pmConds.push(chanCond);
                }
                if (pmKeywordCol && req.query.keyword) {
                    const kwCond = buildInClause(pmKeywordCol, req.query.keyword);
                    if (kwCond) pmConds.push(kwCond);
                }
                if (pmKeywordTypeCol && req.query.keyword_type) {
                    const kwtCond = buildInClause(pmKeywordTypeCol, req.query.keyword_type);
                    if (kwtCond) pmConds.push(kwtCond);
                }

                const pmWhere = pmConds.length > 0 ? `WHERE ${pmConds.join(' AND ')}` : '';

                const extraDimsSelect = [];
                const extraDimsGroup = [];
                if (pmChannelCol && (reqDims.includes('Channel') || req.query.channel)) {
                    extraDimsSelect.push(`${pmChannelCol} as Channel`);
                    extraDimsGroup.push(pmChannelCol);
                }
                if (pmKeywordCol && (reqDims.includes('Keyword') || req.query.keyword)) {
                    extraDimsSelect.push(`${pmKeywordCol} as Keyword`);
                    extraDimsGroup.push(pmKeywordCol);
                }
                if (pmKeywordTypeCol && (reqDims.includes('Keyword Type') || reqDims.includes('keyword_type') || req.query.keyword_type)) {
                    extraDimsSelect.push(`${pmKeywordTypeCol} as Keyword_Type`);
                    extraDimsGroup.push(pmKeywordTypeCol);
                }

                const extraSelectStr = extraDimsSelect.length > 0 ? ', ' + extraDimsSelect.join(', ') : '';
                const extraGroupStr = extraDimsGroup.length > 0 ? ', ' + extraDimsGroup.join(', ') : '';

                query = `
                    WITH base_metrics AS (
                        SELECT 
                            ${pmDateCol} as DATE, ${pmPlatformCol} as Platform, ${pmBrandCol} as Brand, ${pmCatCol} as Format${extraSelectStr},
                            SUM(ifNull(toFloat64OrZero(toString(${pmSpendCol})), 0)) as total_spend,
                            SUM(ifNull(toFloat64OrZero(toString(${pmSalesCol})), 0)) as total_inorganic_sales,
                            SUM(ifNull(toFloat64OrZero(toString(${pmImpCol})), 0)) as total_impressions,
                            SUM(ifNull(toFloat64OrZero(toString(${pmClicksCol})), 0)) as total_clicks,
                            SUM(ifNull(toFloat64OrZero(toString(${pmQtyCol})), 0)) as total_orders
                        FROM rb_pm_olap
                        ${pmWhere}
                        GROUP BY DATE, ${pmPlatformCol}, ${pmBrandCol}, ${pmCatCol}${extraGroupStr}
                    )
                    SELECT 
                        DATE, Platform, Brand, Format${extraSelectStr},
                        round(total_spend, 2) as Spend,
                        round(total_inorganic_sales, 2) as Inorganic_Sales,
                        total_impressions as Impressions,
                        total_clicks as Clicks,
                        total_orders as Orders,
                        round(${buildPmConversionSql({ ordersExpr: 'total_orders', impressionsExpr: 'total_impressions', clicksExpr: 'total_clicks', platformExpr: 'Platform', platformFilter: platform, table: 'rb_pm_olap' })}, 2) as Conversion_Rate,
                        round(if(total_spend > 0, total_inorganic_sales / total_spend, 0), 2) as ROAS,
                        round(if(total_clicks > 0, total_spend / total_clicks, 0), 2) as CPC,
                        round(if(total_impressions > 0, (total_spend / total_impressions) * 1000, 0), 2) as CPM,
                        round(if(total_orders > 0, total_inorganic_sales / total_orders, 0), 2) as AOV
                    FROM base_metrics
                    ORDER BY DATE DESC
                `;
            }
        } else if (reportType === "Content Analysis") {
            // Use tb_content_score_data without hardcoded DB prefix — resolves to user's current DB
            const hasContentTable = await checkTableExists('tb_content_score_data');
            if (!hasContentTable) {
                return res.status(404).json({ error: 'Content Analysis is not available for this database. The table tb_content_score_data does not exist.' });
            }
            query = `
                SELECT 
                    toDate(extraction_timestamp) as DATE, brand_name as Brand, title as Product, url as URL,
                    product_platform_total as Overall_Content_Score,
                    title_length_score as Title_Score,
                    thumbnail_media_score as Image_Score,
                    prod_desc_score as Description_Score,
                    title_char_count as Title_Length,
                    description_char_count as Word_Count
                FROM tb_content_score_data
                WHERE toDate(${col('extraction_timestamp')}) BETWEEN '${startDate}' AND '${endDate}'
                ${!isQcUser ? `AND toDate(${col('extraction_timestamp')}) <= '${maxAllowedDate}'` : ''}
                ${buildInClause(col('brand_name'), brand) ? `AND ${buildInClause(col('brand_name'), brand)}` : ''}
                ORDER BY DATE DESC
            `;
        } else if (reportType === "Inventory Analysis") {
            const invDoiDims = [
                { key: 'Platform', expr: `t.${col('Platform')}` },
                { key: 'Brand', expr: `t.${col('Brand')}` },
                { key: 'City', expr: `t.${col('Location')}` },
                { key: 'Format', expr: `t.${catCol}` },
                { key: 'Product', expr: `t.${col('Product')}` },
                ...(resellerCol ? [{ key: 'Reseller_Name', expr: `t.${resellerCol}` }] : []),
            ];
            const invDoi = includeDoi ? buildDashboardDoiQueryParts({
                col,
                nonDateConditionsT,
                startDate,
                endDate,
                isQcUser,
                maxAllowedDate,
                timeBucketExpr: 'd',
                outerTimeExpr: `toDate(t.${col('DATE')})`,
                dimensions: invDoiDims,
            }) : null;
            query = `
                ${invDoi ? `WITH ${invDoi.ctes}` : ''}
                SELECT 
                    t.${col('DATE')} as DATE, t.${col('Platform')} as Platform, t.${col('Brand')} as Brand, t.${col('Location')} as City, t.${catCol} as Format, t.${col('Product')} as Product${resellerSelectT},
                    SUM(toFloat64(t.${col('Inventory')})) as Current_Inventory,
                    SUM(toFloat64(t.${col('Inventory')})) as SOH,
                    round(SUM(assumeNotNull(t.${col('Qty_Sold')})) / ${daysInGran}, 2) as DRR,
                    SUM(toFloat64(t.${col('MSL')})) as Target_Inventory,
                    round(SUM(toFloat64(t.${col('Inventory')})) / nullIf(SUM(toFloat64(t.${col('MSL')})), 0) * 100, 2) as Inventory_Health_Percentage,
                    ${invDoi ? invDoi.doiExpr : '0'} as Days_Inventory_on_Hand
                FROM rb_pdp_olap t
                ${invDoi ? invDoi.joinClause : ''}
                ${whereClauseT}
                GROUP BY DATE, Platform, Brand, City, Format, Product${resellerCol ? ', Reseller_Name' : ''}
                ORDER BY DATE DESC
            `;
        } else if (reportType === "Category RCA") {
            query = `
                SELECT 
                    ${col('DATE')} as DATE, ${col('Platform')} as Platform, ${col(catCol)} as Format, ${col('Location')} as City,
                    SUM(toFloat64(${col('Sales')})) as Offtake_Sales,
                    SUM(assumeNotNull(${col('Qty_Sold')})) as Units,
                    round(SUM(toFloat64(${col('Sales')})) / nullIf(SUM(SUM(toFloat64(${col('Sales')}))) OVER (PARTITION BY ${col('DATE')}, ${col('Platform')}, ${col('Location')}), 0) * 100, 2) as Category_Share,
                    SUM(SUM(toFloat64(${col('Sales')}))) OVER (PARTITION BY ${col('DATE')}, ${col('Platform')}, ${col('Location')}) as Cat_Size
                FROM rb_pdp_olap
                ${whereClause.replace(/\bCategory\b/g, catCol)}
                GROUP BY DATE, Platform, ${catCol}, Location
                ORDER BY DATE DESC
            `;
        } else if (reportType === "Portfolio Analysis") {
            query = `
                SELECT 
                    ${col('DATE')} as DATE, ${col('Platform')} as Platform, ${col('Brand')} as Brand, ${col('Location')} as City, ${col(catCol)} as Format, ${col('Product')} as Product${resellerSelect},
                    round(SUM(toFloat64(${col('Sales')})) / nullIf(SUM(assumeNotNull(${col('Qty_Sold')})), 0), 2) as ASP,
                    round((1 - (SUM(toFloat64(${col('Sales')})) / nullIf(SUM(toFloat64(${col('MRP')}) * assumeNotNull(${col('Qty_Sold')})), 0))) * 100, 2) as Discount_Percentage,
                    SUM(assumeNotNull(${col('Qty_Sold')})) as Volume,
                    SUM(if(toFloat64(${col('Discount')}) > 0, assumeNotNull(${col('Qty_Sold')}), 0)) as Promo_Volume,
                    round(Promo_Volume / nullIf(Volume, 0) * 100, 2) as Promo_Volume_Percentage
                FROM rb_pdp_olap
                ${whereClause.replace(/\bCategory\b/g, catCol)}
                GROUP BY DATE, Platform, Brand, Location, ${catCol}, Product${resellerGroup}
                ORDER BY DATE DESC
            `;
        } else if (reportType === "Business Overview") {
            const boDoiDims = [
                { key: 'Platform', expr: `t.${col('Platform')}` },
                { key: 'Brand', expr: `t.${col('Brand')}` },
                { key: 'City', expr: `t.${col('Location')}` },
                { key: 'Format', expr: `t.${catCol}` },
                { key: 'Product', expr: `t.${col('Product')}` },
                ...(resellerCol ? [{ key: 'Reseller_Name', expr: `t.${resellerCol}` }] : []),
            ];
            const boDoi = includeDoi ? buildDashboardDoiQueryParts({
                col,
                nonDateConditionsT,
                startDate,
                endDate,
                isQcUser,
                maxAllowedDate,
                timeBucketExpr: 'd',
                outerTimeExpr: `toDate(t.${col('DATE')})`,
                dimensions: boDoiDims,
            }) : null;
            query = `
                ${boDoi ? `WITH ${boDoi.ctes}` : ''}
                SELECT 
                    t.${col('DATE')} as DATE, t.${col('Platform')} as Platform, t.${col('Brand')} as Brand, t.${col('Location')} as City, t.${catCol} as Format, t.${col('Product')} as Product${resellerSelectT},
                    -- Core Metrics
                    SUM(toFloat64(t.${col('Sales')})) as Offtake,
                    SUM(assumeNotNull(t.${col('Qty_Sold')})) as Units_Sold,
                    round(SUM(toFloat64(t.${col('neno_osa')})) / nullIf(SUM(toFloat64(t.${col('deno_osa')})), 0) * 100, 2) as Stock_Availability,
                    ${boDoi ? boDoi.doiExpr : '0'} as DOI,
                    round(avg(ifNull(toFloat64OrZero(toString(t.${col('listing_percent')})), 0)), 2) as listing_percentage,
                    SUM(toFloat64(t.${col('Inventory')})) as SOH,
                    round(SUM(assumeNotNull(t.${col('Qty_Sold')})) / ${daysInGran}, 2) as DRR,
                    
                    -- Performance Marketing Metrics
                    SUM(toFloat64(t.${col('Ad_Sales')})) as Inorganic_Sales,
                    SUM(toFloat64(t.${col('Ad_Spend')})) as Spend,
                    round(SUM(toFloat64(t.${col('Ad_Sales')})) / nullIf(SUM(toFloat64(t.${col('Ad_Spend')})), 0), 2) as ROAS,
                    round((SUM(toFloat64(t.${col('Ad_Quantity_sold')})) / nullIf(SUM(toFloat64(t.${col('Ad_Clicks')})), 0)) * 100, 2) as Conversion,
                    round((SUM(toFloat64(t.${col('Ad_Spend')})) / nullIf(SUM(toFloat64(t.${col('Ad_Impressions')})), 0)) * 1000, 2) as CPM,
                    round(SUM(toFloat64(t.${col('Ad_Spend')})) / nullIf(SUM(toFloat64(t.${col('Ad_Clicks')})), 0), 2) as CPC,
                    
                    -- Ad Spend over Sales
                    round((SUM(toFloat64(t.${col('Ad_Spend')})) / nullIf(SUM(toFloat64(t.${col('Sales')})), 0)) * 100, 2) as BMI_Sales_Ratio,
                    
                    -- Promo Metrics
                    round(avg(toFloat64(t.${col('Discount')})), 2) as Promo_Percentage
                FROM rb_pdp_olap t
                ${boDoi ? boDoi.joinClause : ''}
                ${whereClauseT}
                GROUP BY DATE, Platform, Brand, City, Format, Product${resellerCol ? ', Reseller_Name' : ''}
                ORDER BY DATE DESC
            `;
        } else {
            // Default generic query for other report types (Category RCA, Portfolio, Play it You)
            const defDoiDims = [
                { key: 'Platform', expr: `t.${col('Platform')}` },
                { key: 'Brand', expr: `t.${col('Brand')}` },
                { key: 'City', expr: `t.${col('Location')}` },
                { key: 'Format', expr: `t.${catCol}` },
                { key: 'Product', expr: `t.${col('Product')}` },
                ...(resellerCol ? [{ key: 'Reseller_Name', expr: `t.${resellerCol}` }] : []),
            ];
            const defDoi = includeDoi ? buildDashboardDoiQueryParts({
                col,
                nonDateConditionsT,
                startDate,
                endDate,
                isQcUser,
                maxAllowedDate,
                timeBucketExpr: 'd',
                outerTimeExpr: `toDate(t.${col('DATE')})`,
                dimensions: defDoiDims,
            }) : null;
            query = `
                ${defDoi ? `WITH ${defDoi.ctes}` : ''}
                SELECT 
                    t.${col('DATE')} as DATE, t.${col('Platform')} as Platform, t.${col('Brand')} as Brand, t.${col('Location')} as City, t.${catCol} as Format, t.${col('Product')} as Product${resellerSelectT},
                    SUM(toFloat64(t.${col('Sales')})) as Sales,
                    SUM(assumeNotNull(t.${col('Qty_Sold')})) as Qty,
                    round(SUM(toFloat64(t.${col('neno_osa')})) / nullIf(SUM(toFloat64(t.${col('deno_osa')})), 0) * 100, 2) as OSA,
                    ${defDoi ? defDoi.doiExpr : '0'} as DOI
                FROM rb_pdp_olap t
                ${defDoi ? defDoi.joinClause : ''}
                ${whereClauseT}
                GROUP BY DATE, Platform, Brand, City, Format, Product${resellerCol ? ', Reseller_Name' : ''}
                ORDER BY DATE DESC
            `;
        }

        // 3. Execute Query
        console.log(`[downloadReport] Executing query for ${reportType}:`, query);
        const rawData = await queryClickHouse(query);
        console.log(`[downloadReport] Fetched ${rawData?.length || 0} rows`);

        if (!rawData || rawData.length === 0) {
            // Return 204 No Content so browser doesn't log a 404 network error in console
            return res.status(204).send();
        }

        // 4. Filter columns by requested tags if metrics query param is provided
        let finalData = rawData;
        if (req.query.metrics) {
            const requestedTags = req.query.metrics.split(',');

            // Map tag names to exact backend column aliases
            const TAG_MAP = {
                // Sales / Basics
                "Offtake": "Offtake",
                "Units Sold": "Units_Sold",
                "Quantity Sold": "Units_Sold",
                "Orders": "Orders",
                "ASP": "ASP",

                // Availability
                "Stock Availability": "Stock_Availability",
                "OSA %": "OSA_Percentage",
                "Buy Box %": "Buy_Box_Percentage",
                "Stock Out %": "Stock_Out_Percentage",
                "DOI": "DOI",
                "Listing %": "Listing_Percentage",
                "PSL": "PSL",
                "Assortment": "Assortment",
                "Metro City Stock Availability": "Metro_City_Stock_Availability",
                "SOH": "SOH",
                "Stock On Hand": "SOH",
                "DRR": "DRR",
                "Current DRR": "DRR",
                "Daily Run Rate": "DRR",

                // Performance Marketing
                "Impressions": "Impressions",
                "Clicks": "Clicks",
                "Spend": "Spend",
                "Inorganic Sales": "Inorganic_Sales",
                "ROAS": "ROAS",
                "Conversion Rate": "Conversion_Rate",
                "CPM": "CPM",
                "CPC": "CPC",
                "AOV": "AOV",
                "BMI Sales Ratio": "BMI_Sales_Ratio",

                // Inventory
                "Current Inventory": "Current_Inventory",
                "Target Inventory": "Target_Inventory",
                "Days on Hand": "Days_Inventory_on_Hand",

                // Pricing
                "Selling Price": "Selling_Price",
                "ECP": "Selling_Price",
                "MRP": "MRP",
                "Discount %": "Discount_Percentage",
                "RPI": "RPI",

                // Visibility / SOS
                "SOS %": "SOS_Percentage",
                "Overall SOS %": "Overall_SOS_Percentage",
                "Sponsored SOS %": "Sponsored_SOS_Percentage",
                "Organic SOS %": "Organic_SOS_Percentage",
                "Ad Position": "Ad_POS",
                "Org Position": "Org_Pos",

                // Promo
                "Promo %": "Promo_Percentage",

                // Market Share & Category
                "Sales Value": "Sales_Value",
                "Market Share %": "Market_Share_Percentage",
                "Category Size": "Cat_Size"
            };

            // Map requested tags to their clean UI names inside Excel!
            finalData = rawData.map(row => {
                const newRow = { DATE: row.DATE };
                if (row.Platform !== undefined) newRow.Platform = row.Platform;
                if (row.Brand !== undefined) newRow.Brand = row.Brand;
                if (row.City !== undefined && !isOnlyPm) newRow.City = row.City;
                if (row.Format !== undefined) newRow.Format = row.Format;
                if (row.Product !== undefined && !isOnlyPm) newRow.Product = row.Product;
                if (row.Web_Pid !== undefined && !isOnlyPm) newRow["Web Pid"] = row.Web_Pid;
                if (row.Channel !== undefined) newRow.Channel = row.Channel;
                if (row.Keyword !== undefined) newRow.Keyword = row.Keyword;
                if (row.Keyword_Type !== undefined) newRow["Keyword Type"] = row.Keyword_Type;
                if (row.Reseller_Name !== undefined && includeResellerColumn) newRow["Reseller Name"] = row.Reseller_Name;
                else if (row.reseller_name !== undefined && includeResellerColumn) newRow["Reseller Name"] = row.reseller_name;

                requestedTags.forEach(tag => {
                    const alias = TAG_MAP[tag];
                    if (alias && row[alias] !== undefined) {
                        newRow[tag] = row[alias];  // Use the human-readable tag as Excel header
                    }
                });
                return newRow;
            });
        }

        if (isOnlyPm) {
            finalData = finalData.map(row => {
                const copy = { ...row };
                delete copy.City;
                delete copy.city;
                delete copy.Location;
                delete copy.location;
                delete copy.Product;
                delete copy.product;
                delete copy["Web Pid"];
                delete copy.Web_Pid;
                delete copy["Reseller Name"];
                delete copy.Reseller_Name;
                delete copy.reseller_name;
                return copy;
            });
        }

        // Process Web_Pid uppercase for specified platforms (Amazon, Flipkart, Flipkart Minutes, Amazon Now, Instamart)
        finalData = finalData.map(row => processWebPidUppercase({ ...row }));

        // Check if date range is > 31 days or format is csv
        const totalDays = dayjs(endDate).diff(dayjs(startDate), 'day') + 1;
        const isMoreThan31Days = totalDays > 31;

        if (isMoreThan31Days || req.query.format === 'csv') {
            if (!finalData || finalData.length === 0) {
                return res.status(204).send();
            }

            const headers = Object.keys(finalData[0] || {});
            const csvRows = [headers.join(',')];

            for (const row of finalData) {
                const values = headers.map(header => {
                    const val = row[header];
                    if (val === null || val === undefined) return '""';
                    const str = String(val).replace(/"/g, '""');
                    return `"${str}"`;
                });
                csvRows.push(values.join(','));
            }

            const csvString = csvRows.join('\n');
            const fileName = `${reportType.replace(/\s+/g, '_')}_${dayjs().format('YYYYMMDD_HHmmss')}.csv`;

            res.setHeader('Content-Type', 'text/csv; charset=utf-8');
            res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
            return res.send(csvString);
        }

        // 5. Stream Excel (.xlsx) using ExcelJS WorkbookWriter (low memory overhead, streams rows directly)
        const fileName = `${reportType.replace(/\s+/g, '_')}_${dayjs().format('YYYYMMDD_HHmmss')}.xlsx`;
        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);

        const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({
            stream: res,
            useStyles: false,
            useSharedStrings: false
        });

        const worksheet = workbook.addWorksheet("Report Data");

        if (finalData && finalData.length > 0) {
            const headers = Object.keys(finalData[0]);
            worksheet.addRow(headers).commit();

            for (const row of finalData) {
                const values = headers.map(h => (row[h] !== undefined && row[h] !== null) ? row[h] : '');
                worksheet.addRow(values).commit();
            }
        }

        await workbook.commit();

    } catch (error) {
        console.error('[downloadReport] Error:', error);
        res.status(500).json({ error: 'Internal Server Error' });
    }
};

/**
 * Get available report types based on which tables exist in the current DB
 */
export const getAvailableReportTypes = async (req, res) => {
    try {
        const cacheKey = generateCacheKey('available_report_types', {});

        const data = await getCachedOrCompute(cacheKey, async () => {
            // Define report types and their candidate tables (at least one table must exist)
            const pdpCandidateTables = ['rb_pdp_olap', 'rb_pdp', 'rb_pdp_week', 'rca_sku_dim', 'rb_sales_olap'];
            const reportTableMap = [
                { type: 'Business Overview', tables: pdpCandidateTables },
                { type: 'Availability Analysis', tables: pdpCandidateTables },
                { type: 'Visibility Analysis', tables: ['rb_kw_olap'] },
                { type: 'Sales Data', tables: pdpCandidateTables },
                { type: 'Pricing Analysis', tables: pdpCandidateTables },
                { type: 'Performance Marketing', tables: pdpCandidateTables },
                { type: 'Inventory Analysis', tables: pdpCandidateTables },
                { type: 'Market Share', tables: ['rb_brand_ms', 'rb_ms_olap'] },  // either works
                { type: 'Content Analysis', tables: ['tb_content_score_data'] },
                { type: 'Category RCA', tables: pdpCandidateTables },
                { type: 'Portfolio Analysis', tables: pdpCandidateTables },
            ];

            const results = [];
            for (const entry of reportTableMap) {
                // If any candidate table exists for the report type, include it
                const checks = await Promise.all(entry.tables.map(t => checkTableExists(t)));
                if (checks.some(Boolean)) {
                    results.push(entry.type);
                }
            }
            return results;
        }, CACHE_TTL.METRICS);

        console.log('[getAvailableReportTypes] Returning:', JSON.stringify(data));
        res.json({ reportTypes: data });
    } catch (error) {
        console.error('[getAvailableReportTypes] Error:', error);
        res.status(500).json({ error: 'Internal Server Error' });
    }
};

/**
 * Get filter options for Download PDP Report page
 */
export const getPdpReportFilters = async (req, res) => {
    try {
        const pdpTable = await resolvePdpTable();
        if (!pdpTable) {
            return res.status(400).json({ error: 'No PDP data table exists for this database.' });
        }

        applyQcDateFilter(req.query, req);
        const { isQcUser: isQc, maxAllowedDate } = req.query;

        const pdpCols = await getTableColumns(pdpTable).catch(() => new Map());
        const dateCol = pdpCols.has('created_on') ? 'created_on' : 'pdp_crawl_date';

        const { skuType, isCompetitor, platform, location, brand, brandCategory, pincode, sku, webPid, date, startDate, endDate } = req.query;
        let competitorVal = null;
        if (skuType === 'our' || isCompetitor === '0' || isCompetitor === 0) {
            competitorVal = 0;
        } else if (skuType === 'competition' || isCompetitor === '1' || isCompetitor === 1) {
            competitorVal = 1;
        }

        const skuPlatCols = await getTableColumns('rb_sku_platform').catch(() => new Map());
        const hasIsCompetitor = skuPlatCols.has('is_competitor');

        const cacheKey = generateCacheKey(`pdp_report_filters_v7_${pdpTable}_${isQc ? 'qc' : 'nonqc_' + maxAllowedDate}`, req.query);

        const data = await getCachedOrCompute(cacheKey, async () => {
            const buildWhere = (excludeField) => {
                const conditions = [];

                if (hasIsCompetitor && competitorVal !== null) {
                    conditions.push(`(pf_id, lower(web_pid)) IN (SELECT pf_id, lower(web_pid) FROM rb_sku_platform WHERE is_competitor = ${competitorVal})`);
                }

                if (!isQc && maxAllowedDate) {
                    conditions.push(`toDate(${dateCol}) <= '${maxAllowedDate}'`);
                }

                const addStringInClause = (column, value, targetField) => {
                    if (excludeField === targetField) return;
                    if (!value || value === 'All' || value.startsWith('All ') || value.trim() === '') return;
                    const items = value.split(',').map(v => `'${v.trim().replace(/'/g, "''").toLowerCase()}'`).join(', ');
                    conditions.push(`lower(${column}) IN (${items})`);
                };

                const addNumericInClause = (column, value, targetField) => {
                    if (excludeField === targetField) return;
                    if (!value || value === 'All' || value.startsWith('All ') || value.trim() === '') return;
                    const items = value.split(',').map(v => parseInt(v.trim(), 10)).filter(v => !isNaN(v)).join(', ');
                    if (items) {
                        conditions.push(`${column} IN (${items})`);
                    }
                };

                const addDateInClause = (column, value, targetField) => {
                    if (excludeField === targetField) return;

                    if (startDate && endDate) {
                        conditions.push(`toDate(${column}) >= '${startDate}' AND toDate(${column}) <= '${endDate}'`);
                        return;
                    }

                    if (!value || value === 'All' || value.startsWith('All ') || value.trim() === '') return;
                    const items = value.split(',').map(d => `'${d.trim()}'`).join(', ');
                    conditions.push(`toDate(${column}) IN (${items})`);
                };

                addStringInClause('platform_name', platform, 'platform');
                addStringInClause('location_name', location, 'location');
                addNumericInClause('pincode', pincode, 'pincode');
                addStringInClause('brand_name', brand, 'brand');
                addStringInClause('brand_category_name', brandCategory, 'brandCategory');
                addStringInClause('sku_name', sku, 'sku');
                addStringInClause('web_pid', webPid, 'webPid');
                addDateInClause(dateCol, date, 'date');

                return conditions.length > 0 ? ' AND ' + conditions.join(' AND ') : '';
            };

            const platformQuery = `SELECT DISTINCT platform_name FROM ${pdpTable} WHERE platform_name != '' AND platform_name IS NOT NULL ${buildWhere('platform')} ORDER BY platform_name`;
            const locationQuery = `SELECT DISTINCT location_name FROM ${pdpTable} WHERE location_name != '' AND location_name IS NOT NULL ${buildWhere('location')} ORDER BY location_name`;
            const pincodeQuery = `SELECT DISTINCT pincode FROM ${pdpTable} WHERE pincode IS NOT NULL ${buildWhere('pincode')} ORDER BY pincode`;
            const brandQuery = `SELECT DISTINCT brand_name FROM ${pdpTable} WHERE brand_name != '' AND brand_name IS NOT NULL ${buildWhere('brand')} ORDER BY brand_name`;
            const categoryQuery = `SELECT DISTINCT brand_category_name FROM ${pdpTable} WHERE brand_category_name != '' AND brand_category_name IS NOT NULL ${buildWhere('brandCategory')} ORDER BY brand_category_name`;
            const skuQuery = `SELECT DISTINCT sku_name FROM ${pdpTable} WHERE sku_name != '' AND sku_name IS NOT NULL ${buildWhere('sku')} ORDER BY sku_name LIMIT 1000000`;
            const webPidQuery = `SELECT DISTINCT web_pid FROM ${pdpTable} WHERE web_pid != '' AND web_pid IS NOT NULL ${buildWhere('webPid')} ORDER BY web_pid LIMIT 1000000`;
            const dateQuery = `SELECT DISTINCT toDate(${dateCol}) as DateStr FROM ${pdpTable} WHERE ${dateCol} IS NOT NULL ${buildWhere('date')} ORDER BY DateStr DESC`;
            const platformMaxDatesWhere = !isQc && maxAllowedDate
                ? `WHERE platform_name != '' AND platform_name IS NOT NULL AND toDate(${dateCol}) <= '${maxAllowedDate}'`
                : `WHERE platform_name != '' AND platform_name IS NOT NULL`;
            const platformMaxDatesQuery = `SELECT platform_name, formatDateTime(max(${dateCol}), '%Y-%m-%d') as maxDate FROM ${pdpTable} ${platformMaxDatesWhere} GROUP BY platform_name`;

            const [platforms, locations, pincodes, brands, categories, skus, webPids, dates, platformMaxDates] = await Promise.all([
                queryClickHouse(platformQuery),
                queryClickHouse(locationQuery),
                queryClickHouse(pincodeQuery),
                queryClickHouse(brandQuery),
                queryClickHouse(categoryQuery),
                queryClickHouse(skuQuery),
                queryClickHouse(webPidQuery),
                queryClickHouse(dateQuery),
                queryClickHouse(platformMaxDatesQuery)
            ]);

            const getColVal = (row) => row ? Object.values(row)[0] : null;
            const uniqueMap = (arr) => [...new Set(arr.map(getColVal).filter(v => v !== null && v !== ''))];
            const formatDate = (dateStr) => {
                if (!dateStr) return '';
                return dayjs(dateStr).format('YYYY-MM-DD');
            };

            const maxDatesMap = {};
            if (platformMaxDates && platformMaxDates.length > 0) {
                platformMaxDates.forEach(row => {
                    if (row.platform_name && row.maxDate) {
                        maxDatesMap[row.platform_name] = row.maxDate;
                    }
                });
            }

            return {
                platforms: uniqueMap(platforms),
                locations: uniqueMap(locations),
                pincodes: uniqueMap(pincodes),
                brands: uniqueMap(brands),
                categories: uniqueMap(categories),
                skus: uniqueMap(skus),
                webPids: uniqueMap(webPids),
                dates: [...new Set(dates.map(getColVal).filter(Boolean).map(formatDate))],
                platformMaxDates: maxDatesMap,
                maxAllowedDate,
                isQcUser: isQc
            };
        }, CACHE_TTL.METRICS);

        res.json(data);
    } catch (error) {
        console.error('[getPdpReportFilters] Error:', error);
        res.status(500).json({ error: 'Internal Server Error' });
    }
};

/**
 * Download PDP Report Excel
 */
export const downloadPdpReport = async (req, res) => {
    const proxied = await proxyToReportService(req, res);
    if (proxied) return;

    try {
        const pdpTable = await resolvePdpTable();
        if (!pdpTable) {
            return res.status(400).json({ error: 'No PDP data table exists for this database.' });
        }

        applyQcDateFilter(req.query, req);
        const { isQcUser: isQc, maxAllowedDate } = req.query;

        const skuPlatCols = await getTableColumns('rb_sku_platform').catch(() => new Map());
        const hasPortfolio = skuPlatCols.has('portfolio');
        const hasIsCompetitor = skuPlatCols.has('is_competitor');

        const pdpRawCols = await getTableColumns(pdpTable).catch(() => new Map());
        const pdpResellerCol = pdpRawCols.has('reseller_name') ? pdpRawCols.get('reseller_name')
            : pdpRawCols.has('reseller') ? pdpRawCols.get('reseller')
                : null;
        const dateCol = pdpRawCols.has('created_on') ? 'created_on' : 'pdp_crawl_date';

        const { skuType, isCompetitor, platforms, locations, pincodes, brands, categories, skus, webPids, dates, startDate, endDate } = req.query;
        let competitorVal = null;
        if (skuType === 'our' || isCompetitor === '0' || isCompetitor === 0) {
            competitorVal = 0;
        } else if (skuType === 'competition' || isCompetitor === '1' || isCompetitor === 1) {
            competitorVal = 1;
        }

        const conditions = [];

        if (hasIsCompetitor && competitorVal !== null) {
            conditions.push(`(pdp.pf_id, lower(pdp.web_pid)) IN (SELECT pf_id, lower(web_pid) FROM rb_sku_platform WHERE is_competitor = ${competitorVal})`);
        }

        if (!isQc && maxAllowedDate) {
            conditions.push(`toDate(pdp.${dateCol}) <= '${maxAllowedDate}'`);
        }

        const addFilter = (column, value) => {
            if (!value || value === 'All' || value.startsWith('All ') || value.trim() === '') return;
            const items = value.split(',').map(v => `'${v.trim().replace(/'/g, "''").toLowerCase()}'`).join(', ');
            conditions.push(`lower(${column}) IN (${items})`);
        };

        addFilter('pdp.platform_name', platforms);
        addFilter('pdp.location_name', locations);

        if (pincodes && pincodes !== 'All' && pincodes.trim() !== '') {
            const items = pincodes.split(',').map(v => parseInt(v.trim(), 10)).filter(v => !isNaN(v)).join(', ');
            if (items) {
                conditions.push(`pdp.pincode IN (${items})`);
            }
        }

        addFilter('pdp.brand_name', brands);
        addFilter('pdp.brand_category_name', categories);
        addFilter('pdp.sku_name', skus);
        addFilter('pdp.web_pid', webPids);

        if (startDate && endDate) {
            conditions.push(`toDate(pdp.${dateCol}) >= '${startDate}' AND toDate(pdp.${dateCol}) <= '${endDate}'`);
        } else if (dates && dates !== 'All' && dates.trim() !== '') {
            const formattedDates = dates.split(',').map(d => `'${d.trim()}'`).join(', ');
            conditions.push(`toDate(pdp.${dateCol}) IN (${formattedDates})`);
        }

        const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

        let selectPortfolio = "'' AS portfolio";
        let joinClause = "";
        if (hasPortfolio) {
            selectPortfolio = "sp.portfolio AS portfolio";
            joinClause = "LEFT JOIN (SELECT web_pid, any(portfolio) AS portfolio FROM rb_sku_platform GROUP BY web_pid) AS sp ON (pdp.web_pid = sp.web_pid)";
        }

        let selectReseller = pdpResellerCol ? `pdp.${pdpResellerCol} AS reseller_name` : "'' AS reseller_name";

        const query = `
            SELECT 
                pdp.platform_name AS platform_name,
                pdp.location_name AS location_name,
                pdp.pincode AS pincode,
                ${selectPortfolio},
                pdp.brand_name AS brand_name,
                pdp.brand_category_name AS brand_category_name,
                pdp.sku_name AS sku_name,
                pdp.web_pid AS web_pid,
                ${selectReseller},
                pdp.osa_remark AS osa_remark,
                pdp.price_rp AS price_rp,
                pdp.price_sp AS price_sp,
                pdp.price_variation AS price_variation,
                formatDateTime(pdp.${dateCol}, '%Y-%m-%d') AS date,
                pdp.year AS year
            FROM ${pdpTable} AS pdp
            ${joinClause}
            ${whereClause}
            ORDER BY pdp.${dateCol} DESC
        `;

        const rawData = await queryClickHouse(query);

        const finalData = rawData.map(row => {
            const platformVal = row.platform_name || '';
            let webPidVal = row.web_pid || '';
            if (shouldUppercaseWebPid(platformVal) && webPidVal) {
                webPidVal = String(webPidVal).toUpperCase();
            }
            return {
                "Platform Name": row.platform_name || '',
                "Location": row.location_name || '',
                "Pincode": row.pincode || '',
                "Portfolio": row.portfolio || '',
                "Brand Name": row.brand_name || '',
                "Brand Category": row.brand_category_name || '',
                "SKU Name": row.sku_name || '',
                "Web Pid": webPidVal,
                "Reseller Name": row.reseller_name || '',
                "OSA Remark": row.osa_remark || '',
                "Price RP": row.price_rp !== null && row.price_rp !== undefined ? Number(row.price_rp) : '',
                "Price SP": row.price_sp !== null && row.price_sp !== undefined ? Number(row.price_sp) : '',
                "Price Variation": row.price_variation !== null && row.price_variation !== undefined ? Number(row.price_variation) : '',
                "Date": row.date || '',
                "Year": row.year !== null && row.year !== undefined ? Number(row.year) : ''
            };
        });

        const fileName = `PDP_Report_${dayjs().format('YYYYMMDD_HHmmss')}.xlsx`;
        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);

        const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({
            stream: res,
            useStyles: false,
            useSharedStrings: false
        });

        const worksheet = workbook.addWorksheet("PDP Report");

        if (finalData && finalData.length > 0) {
            const headers = Object.keys(finalData[0]);
            worksheet.addRow(headers).commit();

            for (const row of finalData) {
                const values = headers.map(h => (row[h] !== undefined && row[h] !== null) ? row[h] : '');
                worksheet.addRow(values).commit();
            }
        }

        await workbook.commit();
    } catch (error) {
        console.error('[downloadPdpReport] Error:', error);
        res.status(500).json({ error: 'Internal Server Error' });
    }
};

/**
 * Preview PDP Report data (paginated JSON)
 * Returns the same data as downloadPdpReport but as JSON with pagination
 */
export const previewPdpReport = async (req, res) => {
    try {
        const pdpTable = await resolvePdpTable();
        if (!pdpTable) {
            return res.status(400).json({ error: 'No PDP data table exists for this database.' });
        }

        const pdpRawCols = await getTableColumns(pdpTable).catch(() => new Map());
        const pdpResellerCol = pdpRawCols.has('reseller_name') ? pdpRawCols.get('reseller_name')
            : pdpRawCols.has('reseller') ? pdpRawCols.get('reseller')
                : null;
        const dateCol = pdpRawCols.has('created_on') ? 'created_on' : 'pdp_crawl_date';

        const skuPlatCols = await getTableColumns('rb_sku_platform').catch(() => new Map());
        const hasPortfolio = skuPlatCols.has('portfolio');
        const hasIsCompetitor = skuPlatCols.has('is_competitor');

        applyQcDateFilter(req.query, req);
        const { isQcUser: isQc, maxAllowedDate } = req.query;

        const { skuType, isCompetitor, platforms, locations, pincodes, brands, categories, skus, webPids, dates, startDate, endDate } = req.query;
        let competitorVal = null;
        if (skuType === 'our' || isCompetitor === '0' || isCompetitor === 0) {
            competitorVal = 0;
        } else if (skuType === 'competition' || isCompetitor === '1' || isCompetitor === 1) {
            competitorVal = 1;
        }

        const page = Math.max(1, parseInt(req.query.page, 10) || 1);
        const limit = Math.min(500, Math.max(1, parseInt(req.query.limit, 10) || 100));
        const offset = (page - 1) * limit;

        const conditions = [];

        if (hasIsCompetitor && competitorVal !== null) {
            conditions.push(`(pdp.pf_id, lower(pdp.web_pid)) IN (SELECT pf_id, lower(web_pid) FROM rb_sku_platform WHERE is_competitor = ${competitorVal})`);
        }

        if (!isQc && maxAllowedDate) {
            conditions.push(`toDate(pdp.${dateCol}) <= '${maxAllowedDate}'`);
        }

        const addFilter = (column, value) => {
            if (!value || value === 'All' || value.startsWith('All ') || value.trim() === '') return;
            const items = value.split(',').map(v => `'${v.trim().replace(/'/g, "''").toLowerCase()}'`).join(', ');
            conditions.push(`lower(${column}) IN (${items})`);
        };

        addFilter('pdp.platform_name', platforms);
        addFilter('pdp.location_name', locations);

        if (pincodes && pincodes !== 'All' && pincodes.trim() !== '') {
            const items = pincodes.split(',').map(v => parseInt(v.trim(), 10)).filter(v => !isNaN(v)).join(', ');
            if (items) {
                conditions.push(`pdp.pincode IN (${items})`);
            }
        }

        addFilter('pdp.brand_name', brands);
        addFilter('pdp.brand_category_name', categories);
        addFilter('pdp.sku_name', skus);
        addFilter('pdp.web_pid', webPids);

        if (startDate && endDate) {
            conditions.push(`toDate(pdp.${dateCol}) >= '${startDate}' AND toDate(pdp.${dateCol}) <= '${endDate}'`);
        } else if (dates && dates !== 'All' && dates.trim() !== '') {
            const formattedDates = dates.split(',').map(d => `'${d.trim()}'`).join(', ');
            conditions.push(`toDate(pdp.${dateCol}) IN (${formattedDates})`);
        }

        const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

        // Count query (without join to be faster, use same conditions but on pdp alias)
        const countQuery = `SELECT count() as total FROM ${pdpTable} AS pdp ${whereClause}`;
        const countResult = await queryClickHouse(countQuery);
        const totalCount = countResult && countResult[0] ? parseInt(countResult[0].total, 10) : 0;

        let selectPortfolio = "'' AS portfolio";
        let joinClause = "";
        if (hasPortfolio) {
            selectPortfolio = "sp.portfolio AS portfolio";
            joinClause = "LEFT JOIN (SELECT web_pid, any(portfolio) AS portfolio FROM rb_sku_platform GROUP BY web_pid) AS sp ON (pdp.web_pid = sp.web_pid)";
        }

        let selectReseller = pdpResellerCol ? `pdp.${pdpResellerCol} AS reseller_name` : "'' AS reseller_name";

        const query = `
            SELECT 
                pdp.platform_name AS platform_name,
                pdp.location_name AS location_name,
                pdp.pincode AS pincode,
                ${selectPortfolio},
                pdp.brand_name AS brand_name,
                pdp.brand_category_name AS brand_category_name,
                pdp.sku_name AS sku_name,
                pdp.web_pid AS web_pid,
                ${selectReseller},
                pdp.osa_remark AS osa_remark,
                pdp.price_rp AS price_rp,
                pdp.price_sp AS price_sp,
                pdp.price_variation AS price_variation,
                formatDateTime(pdp.${dateCol}, '%Y-%m-%d') AS date,
                pdp.year AS year
            FROM ${pdpTable} AS pdp
            ${joinClause}
            ${whereClause}
            ORDER BY pdp.${dateCol} DESC
            LIMIT ${limit} OFFSET ${offset}
        `;

        const rawData = await queryClickHouse(query);

        const rows = rawData.map(row => {
            const platformVal = row.platform_name || '';
            let webPidVal = row.web_pid || '';
            if (shouldUppercaseWebPid(platformVal) && webPidVal) {
                webPidVal = String(webPidVal).toUpperCase();
            }
            return {
                "Platform Name": row.platform_name || '',
                "Location": row.location_name || '',
                "Pincode": row.pincode || '',
                "Portfolio": row.portfolio || '',
                "Brand Name": row.brand_name || '',
                "Brand Category": row.brand_category_name || '',
                "SKU Name": row.sku_name || '',
                "Web Pid": webPidVal,
                "Reseller Name": row.reseller_name || '',
                "OSA Remark": row.osa_remark || '',
                "Price RP": row.price_rp !== null && row.price_rp !== undefined ? Number(row.price_rp) : '',
                "Price SP": row.price_sp !== null && row.price_sp !== undefined ? Number(row.price_sp) : '',
                "Price Variation": row.price_variation !== null && row.price_variation !== undefined ? Number(row.price_variation) : '',
                "Date": row.date || '',
                "Year": row.year !== null && row.year !== undefined ? Number(row.year) : ''
            };
        });

        res.json({
            rows,
            totalCount,
            page,
            limit,
            totalPages: Math.ceil(totalCount / limit)
        });
    } catch (error) {
        console.error('[previewPdpReport] Error:', error);
        res.status(500).json({ error: 'Internal Server Error' });
    }
};

/**
 * Helper to process Promo Violation raw records
 */
async function fetchAndProcessPromoViolationData(reqQuery, req) {
    const pdpTable = await resolvePdpTable();
    const kamTable = (await checkTableExists('emami_kam_master')) ? 'emami_kam_master' : 'emami.emami_kam_master';
    const pdpCols = await getTableColumns(pdpTable).catch(() => new Map());
    const dateCol = pdpCols.has('created_on') ? 'created_on' : 'pdp_crawl_date';
    const skuPlatCols = await getTableColumns('rb_sku_platform').catch(() => new Map());
    const hasIsCompetitor = skuPlatCols.has('is_competitor');

    applyQcDateFilter(reqQuery, req);
    const { isQcUser: isQc, maxAllowedDate } = reqQuery;

    const { kam, asm, platform, sku, startDate, endDate } = reqQuery;

    const conditions = ['p.price_rp > 0', 'p.price_sp > 0'];

    if (pdpCols.has('is_competitor')) {
        conditions.push(`p.is_competitor = 0`);
    } else if (pdpCols.has('is_competitor_product')) {
        conditions.push(`p.is_competitor_product = 0`);
    } else if (hasIsCompetitor) {
        conditions.push(`(p.pf_id, lower(p.web_pid)) IN (SELECT pf_id, lower(web_pid) FROM rb_sku_platform WHERE is_competitor = 0)`);
    }

    if (!isQc && maxAllowedDate) {
        conditions.push(`toDate(p.${dateCol}) <= '${maxAllowedDate}'`);
    }

    if (kam && kam !== 'All' && !kam.startsWith('All ')) {
        const items = kam.split(',').map(v => `'${v.trim().replace(/'/g, "''").toLowerCase()}'`).join(', ');
        conditions.push(`lower(trim(k.kam)) IN (${items})`);
    }
    if (asm && asm !== 'All' && !asm.startsWith('All ')) {
        const items = asm.split(',').map(v => `'${v.trim().replace(/'/g, "''").toLowerCase()}'`).join(', ');
        conditions.push(`lower(trim(k.asm)) IN (${items})`);
    }
    if (platform && platform !== 'All' && !platform.startsWith('All ')) {
        const items = platform.split(',').map(v => `'${v.trim().replace(/'/g, "''").toLowerCase()}'`).join(', ');
        conditions.push(`lower(trim(p.platform_name)) IN (${items})`);
    }
    if (sku && sku !== 'All' && !sku.startsWith('All ')) {
        const items = sku.split(',').map(v => `'${v.trim().replace(/'/g, "''").toLowerCase()}'`).join(', ');
        conditions.push(`lower(trim(p.sku_name)) IN (${items})`);
    }
    if (startDate && endDate) {
        conditions.push(`toDate(p.${dateCol}) >= '${startDate}' AND toDate(p.${dateCol}) <= '${endDate}'`);
    }

    const whereClause = conditions.length > 0 ? 'WHERE ' + conditions.join(' AND ') : '';

    const query = `
        SELECT
            k.kam AS kam,
            k.asm AS asm,
            lower(trim(p.platform_name)) AS platform_name,
            p.sku_name AS sku_name,
            lower(trim(p.location_name)) AS location_name,
            toString(p.pincode) AS pincode,
            formatDateTime(p.${dateCol}, '%Y/%m/%d') AS date_str,
            p.price_rp AS price_rp,
            p.price_sp AS price_sp,
            p.guardrail AS guardrail
        FROM ${pdpTable} AS p
        INNER JOIN ${kamTable} AS k
            ON lower(trim(p.platform_name)) = lower(trim(k.platform_name))
            AND lower(trim(p.location_name)) = lower(trim(k.location_name))
        ${whereClause}
    `;

    const rawRows = await queryClickHouse(query);

    const parseGuardrail = (val) => {
        if (!val || val === 'na' || val === '\\n') return 0;
        const num = parseFloat(val);
        if (isNaN(num)) return 0;
        return num <= 1 ? num * 100 : num;
    };

    const groups = new Map();
    const allLocationsSet = new Set();
    // New: pincodeDayDiscounts structure: { location: { pincode: { date: discountPercentage } } }
    const pincodeDayDiscounts = {};

    for (const row of rawRows) {
        const plat = row.platform_name || '';
        const skuName = row.sku_name || '';
        const loc = row.location_name || '';
        if (loc) allLocationsSet.add(loc);

        const key = `${plat}|||${skuName}`;
        if (!groups.has(key)) {
            groups.set(key, {
                platform_name: plat,
                sku_name: skuName,
                locationsMap: new Map(),
                rpList: [],
                spList: [],
                guardrailList: [],
                // New: store daily discount data per location per pincode per date
                dailyDiscounts: new Map(), // { location: { pincode: { date: discount } } }
            });
        }

        const item = groups.get(key);
        if (loc) {
            if (!item.locationsMap.has(loc)) {
                item.locationsMap.set(loc, new Map());
            }
            if (row.pincode && row.pincode !== '0' && row.pincode !== 'na') {
                const pinMap = item.locationsMap.get(loc);
                if (!pinMap.has(row.pincode)) {
                    pinMap.set(row.pincode, new Set());
                }
                if (row.date_str) {
                    pinMap.get(row.pincode).add(row.date_str);
                }

                // Calculate daily discount for this pincode/date
                if (row.price_rp > 0 && row.price_sp > 0) {
                    const dailyDiscount = ((Number(row.price_rp) - Number(row.price_sp)) / Number(row.price_rp)) * 100;

                    // Store in item's dailyDiscounts for later aggregation
                    if (!item.dailyDiscounts.has(loc)) {
                        item.dailyDiscounts.set(loc, new Map());
                    }
                    const locMap = item.dailyDiscounts.get(loc);
                    if (!locMap.has(row.pincode)) {
                        locMap.set(row.pincode, new Map());
                    }
                    // If multiple rows for same pincode/date, average them
                    const dateKey = row.date_str;
                    const pinDateMap = locMap.get(row.pincode);
                    if (!pinDateMap.has(dateKey)) {
                        pinDateMap.set(dateKey, { sum: dailyDiscount, count: 1 });
                    } else {
                        const existing = pinDateMap.get(dateKey);
                        existing.sum += dailyDiscount;
                        existing.count += 1;
                    }

                    // Also store in global pincodeDayDiscounts for the preview response
                    if (!pincodeDayDiscounts[loc]) {
                        pincodeDayDiscounts[loc] = {};
                    }
                    if (!pincodeDayDiscounts[loc][row.pincode]) {
                        pincodeDayDiscounts[loc][row.pincode] = {};
                    }
                    if (!pincodeDayDiscounts[loc][row.pincode][dateKey]) {
                        pincodeDayDiscounts[loc][row.pincode][dateKey] = { sum: dailyDiscount, count: 1 };
                    } else {
                        const existing = pincodeDayDiscounts[loc][row.pincode][dateKey];
                        existing.sum += dailyDiscount;
                        existing.count += 1;
                    }
                }
            }
        }

        if (row.price_rp > 0) item.rpList.push(Number(row.price_rp));
        if (row.price_sp > 0) item.spList.push(Number(row.price_sp));
        const gVal = parseGuardrail(row.guardrail);
        if (gVal > 0) item.guardrailList.push(gVal);
    }

    const locationsList = Array.from(allLocationsSet).sort();

    // Convert pincodeDayDiscounts to final format with averages
    const finalPincodeDayDiscounts = {};
    for (const [loc, pinMap] of Object.entries(pincodeDayDiscounts)) {
        finalPincodeDayDiscounts[loc] = {};
        for (const [pin, dateMap] of Object.entries(pinMap)) {
            finalPincodeDayDiscounts[loc][pin] = {};
            for (const [date, val] of Object.entries(dateMap)) {
                finalPincodeDayDiscounts[loc][pin][date] = Math.round((val.sum / val.count) * 100) / 100;
            }
        }
    }

    const finalTableRows = [];
    for (const item of groups.values()) {
        const avgMRP = item.rpList.length ? (item.rpList.reduce((a, b) => a + b, 0) / item.rpList.length) : 0;
        const avgSP = item.spList.length ? (item.spList.reduce((a, b) => a + b, 0) / item.spList.length) : 0;

        let totalDiscount = 0;
        let countDisc = 0;
        for (let i = 0; i < Math.min(item.rpList.length, item.spList.length); i++) {
            const rp = item.rpList[i];
            const sp = item.spList[i];
            if (rp > 0) {
                totalDiscount += ((rp - sp) / rp) * 100;
                countDisc++;
            }
        }
        const discountOperated = countDisc > 0 ? (totalDiscount / countDisc) : (avgMRP > 0 ? ((avgMRP - avgSP) / avgMRP * 100) : 0);
        const guardrail = item.guardrailList.length ? (item.guardrailList.reduce((a, b) => a + b, 0) / item.guardrailList.length) : 10;

        const isBreached = discountOperated > guardrail;

        const pincodeCounts = {};
        const pincodeStrings = {};
        // New: per-row pincodeDayDiscounts for this specific platform+sku
        const rowPincodeDayDiscounts = {};

        for (const loc of locationsList) {
            if (item.locationsMap.has(loc)) {
                const pinMap = item.locationsMap.get(loc);
                pincodeCounts[loc] = pinMap.size || '';

                const formattedPins = [];
                for (const [pin, datesSet] of pinMap.entries()) {
                    const sortedDates = Array.from(datesSet).filter(Boolean).sort();
                    if (sortedDates.length === 0) {
                        formattedPins.push(pin);
                    } else if (sortedDates.length === 1 || sortedDates[0] === sortedDates[sortedDates.length - 1]) {
                        formattedPins.push(`${pin} - ${sortedDates[0]}`);
                    } else {
                        formattedPins.push(`${pin} - ${sortedDates[0]} to ${sortedDates[sortedDates.length - 1]}`);
                    }
                }
                pincodeStrings[loc] = formattedPins.join(', ');
            } else {
                pincodeCounts[loc] = '';
                pincodeStrings[loc] = '';
            }

            // Build row-level daily discounts for this location
            if (item.dailyDiscounts.has(loc)) {
                const locDiscounts = item.dailyDiscounts.get(loc);
                rowPincodeDayDiscounts[loc] = {};
                for (const [pin, dateMap] of locDiscounts.entries()) {
                    rowPincodeDayDiscounts[loc][pin] = {};
                    for (const [date, val] of dateMap.entries()) {
                        rowPincodeDayDiscounts[loc][pin][date] = Math.round((val.sum / val.count) * 100) / 100;
                    }
                }
            } else {
                rowPincodeDayDiscounts[loc] = {};
            }
        }

        finalTableRows.push({
            platform_name: item.platform_name,
            sku_name: item.sku_name,
            pincodeCounts,
            pincodeStrings,
            pincodeDayDiscounts: rowPincodeDayDiscounts, // New: per-row daily discounts
            mrp: Math.round(avgMRP * 100) / 100,
            sp: Math.round(avgSP * 100) / 100,
            guardrail: Math.round(guardrail * 100) / 100,
            discountOperated: Math.round(discountOperated * 100) / 100,
            isBreached
        });
    }

    const breachedRows = finalTableRows.filter(r => r.isBreached);
    return { locationsList, breachedRows, allRows: finalTableRows, pincodeDayDiscounts: finalPincodeDayDiscounts };
}

/**
 * Separate function to query min and max created_on date from PDP table for promo violation platforms
 * SQL query: SELECT MIN(created_on), MAX(created_on) FROM rb_pdp WHERE platform_name IN ('dmart', 'metro', 'reliance retail', 'walmart')
 */
export const getPromoViolationDateRange = async (filters = {}) => {
    try {
        const pdpTable = await resolvePdpTable();
        const pdpCols = await getTableColumns(pdpTable).catch(() => new Map());
        const dateCol = pdpCols.has('created_on') ? 'created_on' : 'pdp_crawl_date';
        const currentDb = getCurrentDbName();
        const cacheKey = `promo_date_range_${currentDb}_${filters.isQcUser ? 'qc' : 'nonqc'}_${filters.maxAllowedDate || ''}`;

        return await getCachedOrCompute(cacheKey, async () => {
            const conds = [`${dateCol} IS NOT NULL`];
            if (!filters.isQcUser && filters.maxAllowedDate) {
                conds.push(`toDate(${dateCol}) <= '${filters.maxAllowedDate}'`);
            }
            const whereClause = conds.length > 0 ? `WHERE ${conds.join(' AND ')}` : '';

            const query = `
                SELECT 
                    formatDateTime(MIN(${dateCol}), '%Y-%m-%d') AS minDate, 
                    formatDateTime(MAX(${dateCol}), '%Y-%m-%d') AS maxDate 
                FROM ${pdpTable} 
                ${whereClause}
            `;

            const res = await queryClickHouse(query).catch(() => []);
            const minDate = res?.[0]?.minDate || null;
            const maxDate = res?.[0]?.maxDate || null;

            console.log(`[getPromoViolationDateRange] RESULT: minDate=${minDate}, maxDate=${maxDate}`);
            return { minDate, maxDate };
        }, CACHE_TTL.METRICS);
    } catch (err) {
        console.error('[getPromoViolationDateRange] Error:', err);
        return { minDate: null, maxDate: null };
    }
};


/**
 * Filter options for Promo Violation report (dynamically mapped / cascading)
 */
export const getPromoViolationFilterOptions = async (req, res) => {
    try {
        const kamTable = (await checkTableExists('emami_kam_master')) ? 'emami_kam_master' : 'emami.emami_kam_master';
        const currentDb = getCurrentDbName();

        applyQcDateFilter(req.query, req);
        const { isQcUser: isQc, maxAllowedDate } = req.query;
        const { kam, asm, platform, sku } = req.query;

        const hasFilters = Boolean(
            (kam && kam !== 'All' && !kam.startsWith('All ')) ||
            (asm && asm !== 'All' && !asm.startsWith('All ')) ||
            (platform && platform !== 'All' && !platform.startsWith('All ')) ||
            (sku && sku !== 'All' && !sku.startsWith('All '))
        );

        const cacheKey = `promo_filters_${currentDb}_${hasFilters ? JSON.stringify(req.query) : 'default'}_${isQc ? 'qc' : 'nonqc'}`;

        const filterData = await getCachedOrCompute(cacheKey, async () => {
            const kamBuildWhere = (excludeField) => {
                const conds = [];
                const addIn = (field, col, val) => {
                    if (excludeField === field || !val || val === 'All' || val.startsWith('All ') || val.trim() === '') return;
                    const items = val.split(',').map(v => `'${v.trim().replace(/'/g, "''").toLowerCase()}'`).join(', ');
                    conds.push(`lower(trim(${col})) IN (${items})`);
                };
                addIn('kam', 'kam', kam);
                addIn('asm', 'asm', asm);
                addIn('platform', 'platform_name', platform);
                return conds.length > 0 ? 'WHERE ' + conds.join(' AND ') : '';
            };

            const kwKam = kamBuildWhere('kam');
            const kamQuery = `SELECT DISTINCT kam FROM ${kamTable} ${kwKam} ${kwKam ? 'AND' : 'WHERE'} kam != '' AND kam IS NOT NULL ORDER BY kam`;

            const kwAsm = kamBuildWhere('asm');
            const asmQuery = `SELECT DISTINCT asm FROM ${kamTable} ${kwAsm} ${kwAsm ? 'AND' : 'WHERE'} asm != '' AND asm IS NOT NULL ORDER BY asm`;

            const kwPlat = kamBuildWhere('platform');
            const platformQuery = `SELECT DISTINCT platform_name FROM ${kamTable} ${kwPlat} ${kwPlat ? 'AND' : 'WHERE'} platform_name != '' AND platform_name IS NOT NULL ORDER BY platform_name`;

            let skuWhere = "WHERE (is_competitor = 0 OR is_competitor IS NULL) AND sku_name != ''";
            if (platform && platform !== 'All' && !platform.startsWith('All ')) {
                const platItems = platform.split(',').map(v => `'${v.trim().replace(/'/g, "''").toLowerCase()}'`).join(', ');
                skuWhere += ` AND lower(platform_name) IN (${platItems})`;
            }
            const skuQuery = `SELECT DISTINCT sku_name FROM rb_sku_platform ${skuWhere} ORDER BY sku_name`;

            const [kamsRes, asmsRes, platformsRes, skusRes, dateRange] = await Promise.all([
                queryClickHouse(kamQuery).catch(() => []),
                queryClickHouse(asmQuery).catch(() => []),
                queryClickHouse(platformQuery).catch(() => []),
                queryClickHouse(skuQuery).catch(() => []),
                getPromoViolationDateRange(req.query),
            ]);

            const kams = kamsRes.map(r => r.kam).filter(Boolean);
            const asms = asmsRes.map(r => r.asm).filter(Boolean);
            const platforms = platformsRes.map(r => r.platform_name).filter(Boolean);
            const skus = skusRes.map(r => r.sku_name).filter(Boolean);

            const minDate = dateRange.minDate || null;
            const maxDate = dateRange.maxDate || null;

            console.log(`[getPromoViolationFilterOptions] Sending to frontend: minDate=${minDate}, maxDate=${maxDate}, kams=${kams.length}, platforms=${platforms.length}`);
            return { kams, asms, platforms, skus, minDate, maxDate };
        }, CACHE_TTL.METRICS);

        res.json({ ...filterData, maxAllowedDate, isQcUser: isQc });
    } catch (error) {
        console.error('[getPromoViolationFilterOptions] Error:', error);
        res.status(500).json({ error: 'Internal Server Error' });
    }
};

/**
 * Preview Promo Violation report
 */
export const previewPromoViolationReport = async (req, res) => {
    try {
        const page = Math.max(1, parseInt(req.query.page, 10) || 1);
        const limit = Math.min(500, Math.max(1, parseInt(req.query.limit, 10) || 100));
        const offset = (page - 1) * limit;

        const { locationsList, breachedRows, pincodeDayDiscounts } = await fetchAndProcessPromoViolationData(req.query, req);

        const totalCount = breachedRows.length;
        const paginatedRows = breachedRows.slice(offset, offset + limit);

        const kamSelected = req.query.kam ? req.query.kam.split(',')[0] : 'All KAMs';

        res.json({
            locationsList,
            rows: paginatedRows,
            totalCount,
            page,
            limit,
            totalPages: Math.ceil(totalCount / limit),
            kamName: kamSelected,
            pincodeDayDiscounts
        });
    } catch (error) {
        console.error('[previewPromoViolationReport] Error:', error);
        res.status(500).json({ error: 'Internal Server Error' });
    }
};

/**
 * Download Promo Violation Excel Report
 */
export const downloadPromoViolationReport = async (req, res) => {
    const proxied = await proxyToReportService(req, res);
    if (proxied) return;

    try {
        const { locationsList, breachedRows, pincodeDayDiscounts } = await fetchAndProcessPromoViolationData(req.query, req);
        const kamSelected = req.query.kam ? req.query.kam.split(',')[0] : 'All KAMs';

        const headerRow1 = [
            `Price Violation @ ${kamSelected}`,
            "",
            "Crawler Data",
            "",
            "Guardrail",
            "Discount Operated"
        ];

        const headerRow2 = [
            "platform_name",
            "Sku- Final",
            "MRP",
            "SP",
            "Guardrail",
            "Discount Operated"
        ];

        for (const loc of locationsList) {
            const cityLabel = loc.charAt(0).toUpperCase() + loc.slice(1);
            headerRow1.push(cityLabel, "");
            headerRow2.push("Count of PIN Code", "Pincodes / Date");
        }

        const dataRows = breachedRows.map(row => {
            const rowVals = [
                row.platform_name,
                row.sku_name,
                row.mrp,
                row.sp,
                `${row.guardrail}%`,
                `${row.discountOperated}%`
            ];
            for (const loc of locationsList) {
                rowVals.push(
                    row.pincodeCounts[loc] !== '' ? row.pincodeCounts[loc] : '',
                    row.pincodeStrings[loc] || ''
                );
            }
            return rowVals;
        });

        const sheetData = [headerRow1, headerRow2, ...dataRows];
        const worksheet = XLSX.utils.aoa_to_sheet(sheetData);

        const merges = [];
        // Merge Price Violation @ KAM (Cols A-B)
        merges.push({ s: { r: 0, c: 0 }, e: { r: 0, c: 1 } });
        // Merge Crawler Data (Cols C-D)
        merges.push({ s: { r: 0, c: 2 }, e: { r: 0, c: 3 } });

        // Merge each City header over its 2 sub-columns (Count of PIN Code, Pincodes)
        let colIdx = 6;
        for (let i = 0; i < locationsList.length; i++) {
            merges.push({ s: { r: 0, c: colIdx }, e: { r: 0, c: colIdx + 1 } });
            colIdx += 2;
        }

        worksheet['!merges'] = merges;

        // Create a second sheet for daily discount percentages
        const detailHeaders = [
            "Platform Name",
            "SKU Name",
            "Location",
            "Pincode",
            "Date",
            "Discount Operated (%)"
        ];

        const detailRows = [];
        for (const row of breachedRows) {
            const rowDiscounts = row.pincodeDayDiscounts || {};
            for (const loc of locationsList) {
                const locDiscounts = rowDiscounts[loc] || {};
                for (const [pin, dateMap] of Object.entries(locDiscounts)) {
                    for (const [date, discount] of Object.entries(dateMap)) {
                        detailRows.push([
                            row.platform_name,
                            row.sku_name,
                            loc,
                            pin,
                            date,
                            discount
                        ]);
                    }
                }
            }
        }

        // Also include global pincodeDayDiscounts (aggregated across all SKUs)
        if (Object.keys(pincodeDayDiscounts).length > 0) {
            for (const loc of locationsList) {
                const locDiscounts = pincodeDayDiscounts[loc] || {};
                for (const [pin, dateMap] of Object.entries(locDiscounts)) {
                    for (const [date, discount] of Object.entries(dateMap)) {
                        detailRows.push([
                            "ALL SKUS (Aggregated)",
                            "",
                            loc,
                            pin,
                            date,
                            discount
                        ]);
                    }
                }
            }
        }

        const detailSheetData = [detailHeaders, ...detailRows];
        const detailWorksheet = XLSX.utils.aoa_to_sheet(detailSheetData);

        const workbook = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(workbook, worksheet, "Promo Violation Report");
        XLSX.utils.book_append_sheet(workbook, detailWorksheet, "Daily Discount Details");

        const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });
        const fileName = `Promo_Violation_Report_${dayjs().format('YYYYMMDD_HHmmss')}.xlsx`;

        res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.send(buffer);
    } catch (error) {
        console.error('[downloadPromoViolationReport] Error:', error);
        res.status(500).json({ error: 'Internal Server Error' });
    }
};

/**
 * ─────────────────────────────────────────────────────────────
 * Price Violation Report Logic (Main Backend with Proxy Fallback)
 * Tables: emami_mrp_master & rb_pdp_olap
 * Condition: rb_pdp_olap.MRP > emami_mrp_master.Price
 * Columns: sku, web_pid, location, Mrp_master, current_mrp, selling_price
 * ─────────────────────────────────────────────────────────────
 */

const pvFilterMemoryCache = new Map();

async function resolvePriceViolationTables(req) {
    const currentDb = (
        req?.headers?.['x-db-name'] ||
        req?.headers?.['x-database'] ||
        req?.query?.db ||
        req?.query?.dbName ||
        getCurrentDbName() ||
        ''
    ).toLowerCase().trim();

    // Price Violation report is strictly for Emami database
    if (!currentDb.includes('emami')) {
        return { pdpTable: null, mrpTable: null, currentDb };
    }

    const pdpTable = (await checkTableExists(`${currentDb}.rb_pdp`))
        ? `${currentDb}.rb_pdp`
        : (await checkTableExists('rb_pdp'))
            ? 'rb_pdp'
            : 'emami.rb_pdp';

    const mrpTable = (await checkTableExists(`${currentDb}.emami_mrp_master`))
        ? `${currentDb}.emami_mrp_master`
        : (await checkTableExists('emami_mrp_master'))
            ? 'emami_mrp_master'
            : 'emami.emami_mrp_master';

    return { pdpTable, mrpTable, currentDb };
}

async function getCachedOrFetchPriceViolationRows(req) {
    const { pdpTable, mrpTable, currentDb } = await resolvePriceViolationTables(req);
    if (!pdpTable || !mrpTable) {
        return [];
    }

    const memCacheEntry = pvFilterMemoryCache.get(currentDb);
    if (memCacheEntry && (Date.now() - memCacheEntry.timestamp < 10 * 60 * 1000) && memCacheEntry.fullRows) {
        return memCacheEntry.fullRows;
    }

    const query = `
        WITH latest_mrp AS (
            SELECT 
                toString(web_pid) AS mrp_web_pid,
                lower(trim(platform_name)) AS mrp_platform,
                any(\`Sku- Final\`) AS sku,
                argMax(Price, Year * 100 + Month) AS Mrp_master
            FROM ${mrpTable}
            WHERE Price IS NOT NULL AND Price > 0
            GROUP BY mrp_web_pid, mrp_platform
        )
        SELECT 
            m.sku AS sku,
            toString(p.web_pid) AS web_pid,
            p.location_name AS location,
            multiIf(isNull(p.pincode) OR p.pincode = 0, '', toString(p.pincode)) AS pincode,
            round(toFloat64(m.Mrp_master), 2) AS Mrp_master,
            round(toFloat64(p.price_rp), 2) AS current_mrp,
            round(toFloat64(p.price_sp), 2) AS selling_price,
            p.platform_name AS platform,
            formatDateTime(p.created_on, '%Y-%m-%d') AS date,
            round(toFloat64(p.price_rp) - toFloat64(m.Mrp_master), 2) AS price_violation
        FROM ${pdpTable} AS p
        INNER JOIN latest_mrp AS m 
            ON toString(p.web_pid) = m.mrp_web_pid
            AND lower(trim(p.platform_name)) = m.mrp_platform
        WHERE p.price_rp > m.Mrp_master
        ORDER BY date DESC, price_violation DESC
    `;

    const fullRows = await queryClickHouse(query);
    pvFilterMemoryCache.set(currentDb, { fullRows, timestamp: Date.now() });
    return fullRows;
}

async function fetchAndProcessPriceViolationData(reqQuery, req) {
    const allBreaches = await getCachedOrFetchPriceViolationRows(req);
    if (!allBreaches || allBreaches.length === 0) {
        return [];
    }

    const { platform, location, sku, web_pid, webPid, pincode, startDate, endDate } = reqQuery || {};
    const selPlatforms = platform && platform !== 'All' && !platform.startsWith('All ')
        ? platform.toLowerCase().split(',').map(s => s.trim()).filter(Boolean) : [];
    const selLocations = location && location !== 'All' && !location.startsWith('All ')
        ? location.toLowerCase().split(',').map(s => s.trim()).filter(Boolean) : [];
    const selSkus = sku && sku !== 'All' && !sku.startsWith('All ')
        ? sku.toLowerCase().split(',').map(s => s.trim()).filter(Boolean) : [];
    const pidVal = web_pid || webPid;
    const selWebPids = pidVal && pidVal !== 'All' && !pidVal.startsWith('All ')
        ? pidVal.split(',').map(s => s.trim()).filter(Boolean) : [];
    const selPincodes = pincode && pincode !== 'All' && !pincode.startsWith('All ')
        ? pincode.split(',').map(s => s.trim()).filter(Boolean) : [];

    return allBreaches.filter(r => {
        if (selPlatforms.length > 0 && !selPlatforms.includes(String(r.platform || '').toLowerCase().trim())) {
            return false;
        }
        if (selLocations.length > 0 && !selLocations.includes(String(r.location || '').toLowerCase().trim())) {
            return false;
        }
        if (selSkus.length > 0 && !selSkus.includes(String(r.sku || '').toLowerCase().trim())) {
            return false;
        }
        if (selWebPids.length > 0 && !selWebPids.includes(String(r.web_pid || '').trim())) {
            return false;
        }
        if (selPincodes.length > 0 && !selPincodes.includes(String(r.pincode || '').trim())) {
            return false;
        }
        if (startDate && r.date && r.date < startDate) return false;
        if (endDate && r.date && r.date > endDate) return false;
        return true;
    });
}

export const getPriceViolationFilterOptions = async (req, res) => {
    try {
        const allRows = await getCachedOrFetchPriceViolationRows(req);
        if (!allRows || allRows.length === 0) {
            return res.json({ platforms: [], locations: [], pincodes: [], skus: [], webPids: [], minDate: null, maxDate: null });
        }

        const { platform, location, sku, web_pid, webPid, pincode, startDate, endDate } = req.query;
        const selPlatforms = platform && platform !== 'All' && !platform.startsWith('All ')
            ? platform.toLowerCase().split(',').map(s => s.trim()).filter(Boolean) : [];
        const selLocations = location && location !== 'All' && !location.startsWith('All ')
            ? location.toLowerCase().split(',').map(s => s.trim()).filter(Boolean) : [];
        const selSkus = sku && sku !== 'All' && !sku.startsWith('All ')
            ? sku.toLowerCase().split(',').map(s => s.trim()).filter(Boolean) : [];
        const pidVal = web_pid || webPid;
        const selWebPids = pidVal && pidVal !== 'All' && !pidVal.startsWith('All ')
            ? pidVal.split(',').map(s => s.trim()).filter(Boolean) : [];
        const selPincodes = pincode && pincode !== 'All' && !pincode.startsWith('All ')
            ? pincode.split(',').map(s => s.trim()).filter(Boolean) : [];

        // Cascading filter: for each dimension, filter by all OTHER selected dimensions
        const filterRowsExcluding = (excludeField) => {
            return allRows.filter(r => {
                if (excludeField !== 'platform' && selPlatforms.length > 0 && !selPlatforms.includes(String(r.platform || '').toLowerCase().trim())) {
                    return false;
                }
                if (excludeField !== 'location' && selLocations.length > 0 && !selLocations.includes(String(r.location || '').toLowerCase().trim())) {
                    return false;
                }
                if (excludeField !== 'sku' && selSkus.length > 0 && !selSkus.includes(String(r.sku || '').toLowerCase().trim())) {
                    return false;
                }
                if (excludeField !== 'web_pid' && selWebPids.length > 0 && !selWebPids.includes(String(r.web_pid || '').trim())) {
                    return false;
                }
                if (excludeField !== 'pincode' && selPincodes.length > 0 && !selPincodes.includes(String(r.pincode || '').trim())) {
                    return false;
                }
                if (startDate && r.date && r.date < startDate) return false;
                if (endDate && r.date && r.date > endDate) return false;
                return true;
            });
        };

        const platforms = [...new Set(filterRowsExcluding('platform').map(r => r.platform).filter(Boolean))].sort();
        const locations = [...new Set(filterRowsExcluding('location').map(r => r.location).filter(Boolean))].sort();
        const pincodes = [...new Set(filterRowsExcluding('pincode').map(r => r.pincode).filter(p => p && p !== '0'))].sort();
        const skus = [...new Set(filterRowsExcluding('sku').map(r => r.sku).filter(Boolean))].sort();
        const webPids = [...new Set(filterRowsExcluding('web_pid').map(r => r.web_pid).filter(Boolean))].sort();

        const dates = allRows.map(r => r.date).filter(Boolean).sort();
        const minDate = dates[0] || null;
        const maxDate = dates[dates.length - 1] || null;

        res.json({ platforms, locations, pincodes, skus, webPids, minDate, maxDate });
    } catch (error) {
        console.error('[getPriceViolationFilterOptions] Error:', error);
        res.status(500).json({ error: 'Internal Server Error' });
    }
};

export const previewPriceViolationReport = async (req, res) => {
    try {
        const page = Math.max(1, parseInt(req.query.page, 10) || 1);
        const limit = Math.min(500, Math.max(1, parseInt(req.query.limit, 10) || 100));
        const offset = (page - 1) * limit;

        const allRows = await fetchAndProcessPriceViolationData(req.query, req);
        const totalCount = allRows.length;
        const paginatedRows = allRows.slice(offset, offset + limit);

        const uniqueSkus = new Set(allRows.map(r => r.sku)).size;
        const uniquePlatforms = new Set(allRows.map(r => r.platform)).size;
        const maxViolation = allRows.reduce((max, r) => Math.max(max, r.price_violation || 0), 0);

        res.json({
            rows: paginatedRows,
            totalCount,
            page,
            limit,
            totalPages: Math.ceil(totalCount / limit),
            summary: {
                totalBreaches: totalCount,
                uniqueSkus,
                uniquePlatforms,
                maxViolation: Math.round(maxViolation * 100) / 100
            }
        });
    } catch (error) {
        console.error('[previewPriceViolationReport] Error:', error);
        res.status(500).json({ error: 'Internal Server Error' });
    }
};

export const downloadPriceViolationReport = async (req, res) => {
    try {
        const { pdpTable, mrpTable } = await resolvePriceViolationTables(req);
        if (!pdpTable || !mrpTable) {
            return res.status(403).json({ error: 'Price Violation report is only available for the Emami dashboard.' });
        }
        const allRows = await fetchAndProcessPriceViolationData(req.query, req);

        const headerRow = [
            "SKU",
            "Web PID",
            "Platform",
            "Location",
            "Pincode",
            "Date",
            "MRP Master",
            "Current MRP",
            "Selling Price",
            "Price Violation (Diff)"
        ];

        const dataRows = allRows.map(row => [
            row.sku || "",
            row.web_pid || "",
            row.platform || "",
            row.location || "",
            row.pincode || "",
            row.date || "",
            row.Mrp_master !== undefined ? row.Mrp_master : "",
            row.current_mrp !== undefined ? row.current_mrp : "",
            row.selling_price !== undefined ? row.selling_price : "",
            row.price_violation !== undefined ? row.price_violation : ""
        ]);

        const sheetData = [headerRow, ...dataRows];
        const worksheet = XLSX.utils.aoa_to_sheet(sheetData);

        const workbook = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(workbook, worksheet, "Price Violation Report");

        const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });
        const fileName = `Price_Violation_Report_${dayjs().format('YYYYMMDD_HHmmss')}.xlsx`;

        res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.send(buffer);
    } catch (error) {
        console.error('[downloadPriceViolationReport] Error:', error);
        res.status(500).json({ error: 'Internal Server Error' });
    }
};
