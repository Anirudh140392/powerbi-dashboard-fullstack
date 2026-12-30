import dayjs from 'dayjs';
import { weightedSosQuery, rollUpWeightedSos } from './weightedSos.js';
import { queryClickHouse, getCurrentDbName, isMaricoDb } from '../config/clickhouse.js';
import { getCachedOrCompute, generateCacheKey, CACHE_TTL } from '../utils/cacheHelper.js';
import { getTableColumns, resolveColumn } from '../utils/schemaHelper.js';
import { getComparisonPeriodRange } from '../helper/qcDateHelper.js';
import { buildDynamicSkuUrl } from './pricingAnalysisService.js';
import { getTier1Cities } from './availabilityService.js';

function cityTierKey(city) {
    const name = String(city ?? '').trim().toLowerCase();
    if (name === 'bangalore') return 'bengaluru';
    if (name === 'gurgaon') return 'gurugram';
    return name;
}

const escapeCH = (str) => str ? str.replace(/'/g, "''") : '';

const normalizeDateStr = (val) => {
    if (!val || typeof val !== 'string') return null;
    const trimmed = val.trim();
    return /^\d{4}-\d{2}-\d{2}$/.test(trimmed) ? trimmed : null;
};

/**
 * Build a ClickHouse date-range predicate for rb_kw_olap.DATE when startDate/endDate are provided.
 */
const buildKwDateCondition = (startDate, endDate, column = 'DATE') => {
    const start = normalizeDateStr(startDate);
    const end = normalizeDateStr(endDate);
    if (start && end) return `${column} BETWEEN '${start}' AND '${end}'`;
    if (start) return `${column} >= '${start}'`;
    if (end) return `${column} <= '${end}'`;
    return '1=1';
};

/**
 * Resolve date predicate for rb_kw_olap using explicit startDate/endDate or preset period ('1M','3M','6M','1Y').
 */
const resolveKwDateCondition = async ({ startDate = null, endDate = null, period = null, maxAllowedDate = null } = {}, column = 'DATE') => {
    const explicit = buildKwDateCondition(startDate, endDate, column);
    if (explicit !== '1=1') return explicit;

    const p = period ? String(period).trim() : '';
    const periodToDays = { '1M': 30, '3M': 90, '6M': 180, '1Y': 365 };
    const days = periodToDays[p];
    if (!days) return '1=1';

    try {
        const maxDateRes = await queryClickHouse(`SELECT MAX(DATE) as maxDate FROM rb_kw_olap WHERE DATE IS NOT NULL`);
        const rawMax = maxDateRes[0]?.maxDate;
        let latest = (rawMax && rawMax !== '0000-00-00' && rawMax !== '1970-01-01') ? dayjs(rawMax) : dayjs();
        if (maxAllowedDate && latest.isAfter(dayjs(maxAllowedDate))) {
            latest = dayjs(maxAllowedDate);
        }
        const fromStr = latest.subtract(days, 'day').format('YYYY-MM-DD');
        const toStr = latest.format('YYYY-MM-DD');
        return `${column} BETWEEN '${fromStr}' AND '${toStr}'`;
    } catch (err) {
        console.warn('[VisibilityService] resolveKwDateCondition fallback failed:', err.message);
        return '1=1';
    }
};
const EXCLUDED_PLATFORMS = ['BigBasket', 'Amazon', 'Flipkart'];

export const isAllValue = (val) => {
    if (!val) return true;
    if (Array.isArray(val)) {
        if (val.length === 0) return true;
        return val.some(v => {
            const lower = String(v).toLowerCase().trim();
            return (
                lower === 'all' ||
                lower === 'all india' ||
                lower === 'select all' ||
                lower === 'all platforms' ||
                lower === 'all categories' ||
                lower === 'all signals' ||
                lower === 'all cities' ||
                lower === 'all brands' ||
                lower === 'all skus' ||
                lower === 'multi-city'
            );
        });
    }
    const lower = String(val).toLowerCase().trim();
    return (
        lower === 'all' ||
        lower === 'all india' ||
        lower === 'select all' ||
        lower === 'all platforms' ||
        lower === 'all categories' ||
        lower === 'all signals' ||
        lower === 'all cities' ||
        lower === 'all brands' ||
        lower === 'all skus' ||
        lower === 'multi-city'
    );
};

/**
 * Shared helper to map keyword types (e.g., Competitor -> [competitor, competition])
 * Returns lowercase values to be used with LOWER() in SQL for case-insensitive matching.
 */
const processKeywordType = (val) => {
    if (!val || val === 'All' || val === 'all') return null;
    if (Array.isArray(val)) {
        return val.filter(t => t !== 'All' && t !== 'all').map(t => {
            const lower = String(t).toLowerCase();
            if (lower === 'competitor' || lower === 'competition') return ['competitor', 'competition'];
            return lower;
        }).flat();
    }
    const lower = String(val).toLowerCase();
    if (lower === 'competitor' || lower === 'competition') return ['competitor', 'competition'];
    return lower;
};

function buildCHCondition(value, column, options = {}) {
    let { isBrand = false, isCategory = false, isKeywordType = false, isPlatform = false, isDimension = false, noSplit = false } = options;
    if (column === 'keyword_search_product' || column === 'Product' || column === 'item_name') {
        noSplit = true;
    }

    if (column === 'keyword_type' || column.endsWith('.keyword_type') || isKeywordType) {
        isKeywordType = true;
        value = processKeywordType(value);
    }

    const isAll = isAllValue;

    const isOurBrand = (val) => {
        if (!val) return false;
        const lower = String(val).toLowerCase();
        // Standardize own-brand recognition across all dashboards
        return lower === 'mamaearth' || lower === 'honasa' || lower.includes('mamaearth') ||
            lower.includes('derma co') || lower.includes('aqualogica') || lower.includes('dr. sheth') ||
            lower.includes('dr sheth');
    };

    // If "All" brands or our main brand is selected, we want our brand's data (flag=1 or own brand names from rb_pdp_olap)
    if (isBrand && (isAll(value) || isOurBrand(value))) {
        const targetDb = getCurrentDbName();
        const ownBrandSubquery = `SELECT DISTINCT lower(Brand) FROM ${targetDb}.rb_pdp_olap WHERE toInt32(Comp_flag) = 0 AND Brand IS NOT NULL AND Brand != ''`;
        return `(toInt32(flag) = 1 OR lower(${column}) IN (${ownBrandSubquery}))`;
    }
    if (isAll(value)) return "1=1";

    const list = (Array.isArray(value) ? value : (typeof value === 'string' && value.includes(',') && !noSplit ? value.split(',').map(v => v.trim()) : [value])).filter(v => !isAll(v));

    if (list.length === 0) {
        if (isBrand) {
            const targetDb = getCurrentDbName();
            const ownBrandSubquery = `SELECT DISTINCT lower(Brand) FROM ${targetDb}.rb_pdp_olap WHERE toInt32(Comp_flag) = 0 AND Brand IS NOT NULL AND Brand != ''`;
            return `(toInt32(flag) = 1 OR lower(${column}) IN (${ownBrandSubquery}))`;
        }
        return "1=1";
    }

    if (isCategory || isKeywordType || isPlatform || isDimension ||
        ['platform_name', 'keyword', 'keyword_type', 'keyword_search_product', 'location_name', 'brand'].includes(column) ||
        column.endsWith('.platform_name') || column.endsWith('.keyword') || column.endsWith('.keyword_type') || column.endsWith('.brand')) {
        return `LOWER(${column}) IN (${list.map(v => `'${escapeCH(String(v).toLowerCase())}'`).join(', ')})`;
    }
    return `${column} IN (${list.map(v => `'${escapeCH(v)}'`).join(', ')})`;
}

const ownSearchBrands = `SELECT DISTINCT lower(Brand) FROM rb_pdp_olap WHERE Comp_flag = 0 AND Brand IS NOT NULL AND Brand != '' AND lower(Brand) NOT IN ('other', 'others')`;

async function getWeightedSearchTerms({ where, brand, sovTable, drilldown = false }) {
    const columns = await getTableColumns('rb_kw_olap');
    const match = isAllValue(brand) ? `lower(brand) IN (${ownSearchBrands})` : buildCHCondition(brand, 'brand');
    const query = weightedSosQuery({ columns, where, match });
    if (!query) return null;

    // The SOV table can cover just a subset of dates and platforms. Keep its
    // impression-based metric separate so it never limits rb_kw_olap results.
    const sovQuery = sovTable && `
        SELECT lower(keyword) AS term, lower(location_name) AS city,
               grouping(keyword) AS all_terms, grouping(location_name) AS all_cities,
               round(100 * sumIf(toFloat64(weighted_impressions), ${match})
                     / nullIf(sum(toFloat64(weighted_impressions)), 0), 2) AS sov
        FROM rb_kw_olap_sow WHERE ${where} AND notEmpty(keyword)
        GROUP BY GROUPING SETS ((keyword), (location_name), ())
    `;
    // A missing optional metric must not discard the search terms themselves.
    const readMetric = async sql => {
        if (!sql) return [];
        try {
            return await queryClickHouse(sql, {}, { readonly: 1 });
        } catch (error) {
            console.warn('[VisibilityService] Search share query failed:', error.message);
            return [];
        }
    };
    const [rows, sov] = await Promise.all([readMetric(query), readMetric(sovQuery)]);
    const result = rollUpWeightedSos(rows, drilldown);
    if (sov.length) {
        const byTerm = new Map();
        const byCity = new Map();
        for (const row of sov) {
            if (!Number(row.all_terms)) byTerm.set(row.term, row.sov);
            else if (!Number(row.all_cities)) byCity.set(row.city, row.sov);
            else result.summary.overallSOV = row.sov;
        }
        for (const [term, item] of result.keywords) item.overallSOV = byTerm.get(term?.toLowerCase()) ?? null;
        for (const [city, item] of result.cities) item.overallSOV = byCity.get(city?.toLowerCase()) ?? null;
    }
    return result;
}

// Match each search listing once so repeated keyword appearances cannot multiply PDP observations.
async function getKeywordSkuWeightedMetrics({ skuSearchWhere, dateFrom, dateTo, location, brand }) {
    const columns = await getTableColumns('rb_pdp_olap');
    const col = name => resolveColumn(columns, name);
    const numeric = name => {
        const field = col(name);
        return columns.has(field.toLowerCase()) ? `toFloat64OrNull(toString(p.${field}))` : 'CAST(NULL AS Nullable(Float64))';
    };
    const validOsa = 'available >= 0 AND observed > 0 AND listing BETWEEN 0 AND 100';
    const validPrice = 'mrp_value > 0 AND selling_price_value >= 0 AND sales_value > 0';
    return queryClickHouse(`
        WITH listings AS (
            SELECT DISTINCT keyword_search_product AS name,
                   lower(platform_name) AS pf, lower(toString(web_pid)) AS pid
            FROM rb_kw_olap
            WHERE ${skuSearchWhere} AND toInt32(flag) = 1 AND notEmpty(toString(web_pid))
        ), observations AS (
            SELECT lower(p.${col('Platform')}) AS pf, lower(toString(p.${col('Web_Pid')})) AS pid,
                   lower(trim(p.${col('Location')})) AS city,
                   ${numeric('neno_osa')} AS available, ${numeric('deno_osa')} AS observed,
                   ${numeric('listing_percent')} AS listing, ${numeric('MRP')} AS mrp_value,
                   ${numeric('Selling_Price')} AS selling_price_value, ${numeric('Sales')} AS sales_value
            FROM rb_pdp_olap AS p
            WHERE toDate(p.${col('DATE')}) BETWEEN '${dateFrom}' AND '${dateTo}'
              AND toInt32(p.${col('Comp_flag')}) = 0
              AND ${buildCHCondition(location, `p.${col('Location')}`, { isDimension: true })}
              AND ${buildCHCondition(brand, `p.${col('Brand')}`, { isDimension: true })}
        )
        SELECT name, city, GROUPING(city) AS is_total,
               round(sumIf(available, ${validOsa}) / nullIf(sumIf(observed, ${validOsa}), 0)
                     * avgIf(listing, ${validOsa}), 2) AS weighted_osa,
               round(100 * sumIf((mrp_value - selling_price_value) / nullIf(mrp_value, 0) * sales_value, ${validPrice})
                     / nullIf(sumIf(sales_value, ${validPrice}), 0), 2) AS weighted_discount
        FROM observations INNER JOIN listings USING (pf, pid)
        GROUP BY GROUPING SETS ((name), (name, city))
    `);
}

/**
 * Shared helper to build platform condition based on channel
 * Mimics watchTowerService logic for rb_kw_olap which lacks a channel structure
 */
const channelPlatformCache = new Map();

/**
 * Shared helper to build platform condition based on channel
 * Queries rca_sku_dim asynchronously to convert channel to literal platform names,
 * avoiding subqueries that ClickHouse does not support inside aggregate expressions.
 */
async function buildChannelCondition(channel, columnName = 'platform_name', platform = null) {
    if (platform && String(platform).toLowerCase() !== 'all') return "1=1";
    if (!channel || channel === 'All' || channel === 'all') return "1=1";

    const escapeStr = (str) => str ? str.replace(/'/g, "''") : '';
    const channels = Array.isArray(channel) ? channel : (typeof channel === 'string' && channel.includes(',') ? channel.split(',') : [channel]);

    if (channels.length === 0 || channels.every(c => String(c).toLowerCase() === 'all')) return "1=1";

    const mappedChannels = [];
    channels.forEach(c => {
        const lower = String(c).toLowerCase().trim();
        if (['ecommerce', 'e-commerce', 'ecom'].includes(lower)) {
            mappedChannels.push("'ecommerce'", "'ecom'");
        } else if (lower.includes('quick') || lower === 'qcomm') {
            mappedChannels.push("'quickcomm'", "'quick commerce'", "'quick_commerce'");
        } else if (['modern trades', 'moderntrade'].includes(lower)) {
            mappedChannels.push("'moderntrade'", "'modern trades'", "'modern_trade'");
        } else {
            mappedChannels.push(`'${escapeStr(lower)}'`);
        }
    });

    if (mappedChannels.length > 0) {
        try {
            const dbName = getCurrentDbName();
            const cacheKey = `${dbName}_${mappedChannels.sort().join('_')}`;
            let platformNames = channelPlatformCache.get(cacheKey);

            if (!platformNames) {
                const query = `SELECT DISTINCT lower(platform) AS pf FROM rca_sku_dim WHERE lower(channel) IN (${mappedChannels.join(', ')}) AND platform IS NOT NULL AND platform != ''`;
                const rows = await queryClickHouse(query);
                if (rows && rows.length > 0) {
                    platformNames = rows.map(r => String(r.pf).toLowerCase().trim()).filter(Boolean);
                    channelPlatformCache.set(cacheKey, platformNames);
                }
            }

            if (platformNames && platformNames.length > 0) {
                const pfList = platformNames.map(pf => `'${escapeStr(pf)}'`).join(', ');
                return `lower(${columnName}) IN (${pfList})`;
            }
        } catch (err) {
            console.warn('[buildChannelCondition] Error querying rca_sku_dim:', err.message);
        }

        // Fallback static mapping if rca_sku_dim is empty or query fails
        const isQcomm = mappedChannels.some(m => m.includes('quick'));
        const isEcomm = mappedChannels.some(m => m.includes('ecom'));
        if (isQcomm) {
            return `lower(${columnName}) IN ('blinkit', 'zepto', 'instamart', 'swiggy instamart', 'swiggy', 'bigbasket', 'bbnow')`;
        } else if (isEcomm) {
            return `lower(${columnName}) IN ('amazon', 'flipkart', 'nykaa', 'myntra')`;
        }
    }

    return "1=1";
}



async function tableHasWeightedImpressions(targetDb, tableName = 'rb_kw_olap') {
    try {
        const cols = await queryClickHouse(`SELECT name FROM system.columns WHERE database = '${targetDb}' AND table = '${tableName}' AND name = 'weighted_impressions'`);
        return Boolean(cols && cols.length > 0);
    } catch (e) {
        console.warn(`[VisibilityService] Error checking ${tableName} columns:`, e.message);
        return false;
    }
}

/**
 * Shared helper to resolve whether to use rb_kw_olap_sow or rb_kw_olap
 * and whether weighted_impressions is available for Share of Voice (SOV)
 */
async function resolveKwTableForSov(dateFrom, dateTo, options = {}) {
    const { dbName = null, extraConditions = [] } = options;
    const targetDb = dbName || getCurrentDbName();
    let kwTable = 'rb_kw_olap';
    let hasWeightedImp = false;
    try {
        const checkTblRes = await queryClickHouse(`SELECT name FROM system.tables WHERE database = '${targetDb}' AND name = 'rb_kw_olap_sow'`);
        if (checkTblRes && checkTblRes.length > 0) {
            const whereParts = [];
            if (dateFrom && dateTo) whereParts.push(`DATE BETWEEN '${dateFrom}' AND '${dateTo}'`);
            for (const cond of extraConditions) {
                const trimmed = typeof cond === 'string' ? cond.trim().replace(/^AND\s+/i, '').trim() : '';
                if (trimmed && trimmed !== '1=1') whereParts.push(`(${trimmed})`);
            }
            const whereClause = whereParts.length > 0 ? `WHERE ${whereParts.join(' AND ')}` : '';
            const sowCountRes = await queryClickHouse(`SELECT count(*) as cnt FROM ${targetDb}.rb_kw_olap_sow ${whereClause}`);
            if (Number(sowCountRes[0]?.cnt) > 0) {
                kwTable = 'rb_kw_olap_sow';
                hasWeightedImp = true;
            }
        }
        if (!hasWeightedImp) {
            hasWeightedImp = await tableHasWeightedImpressions(targetDb, 'rb_kw_olap');
        }
    } catch (e) {
        console.warn('[VisibilityService] Error checking sow table:', e.message);
    }
    return { kwTable, hasWeightedImp };
}

async function calculateAllSOS(dateFrom, dateTo, platform = null, brand = null, location = null, keyword = null, keywordType = null, category = null, channel = null, rank = null, sovTableInfo = null) {
    try {
        const platformCondition = buildCHCondition(platform, 'platform_name');
        // Skip channel condition when a specific platform is selected (platform takes precedence)
        const isSpecificPlatformForChannel = platform && String(platform).toLowerCase() !== 'all';
        const channelCondition = isSpecificPlatformForChannel ? '1=1' : await buildChannelCondition(channel, 'platform_name');
        const locationCondition = buildCHCondition(location, 'location_name');
        const brandSOSCondition = buildCHCondition(brand, 'brand', { isBrand: true });
        const keywordCondition = buildCHCondition(keyword, 'keyword');
        const keywordTypeCondition = buildCHCondition(keywordType, 'keyword_type');
        const categoryCondition = buildCHCondition(category, 'keyword_category', { isCategory: true });
        let rankCondition = '';
        if (rank && rank !== 'All') {
            const ranksArray = Array.isArray(rank) ? rank : [rank];
            const maxRank = Math.max(...ranksArray.map(r => Number(String(r).replace(/\D/g, ''))));
            if (!isNaN(maxRank) && maxRank > 0) {
                rankCondition = ` AND POSITION <= ${maxRank} AND POSITION > 0`;
            }
        }

        // Only exclude platforms when no specific platform is selected
        const isSpecificPlatform = platform && String(platform).toLowerCase() !== 'all';
        const excludedList = EXCLUDED_PLATFORMS.map(p => `'${escapeCH(p)}'`).join(',');
        const excludeCondition = isSpecificPlatform ? '1=1' : `platform_name NOT IN (${excludedList})`;

        console.log(`[calculateAllSOS] Rank: ${rank}, RankCondition: ${rankCondition}, Platform: ${platform}, IsSpecific: ${isSpecificPlatform}`);

        const { kwTable, hasWeightedImp } = sovTableInfo || await resolveKwTableForSov(dateFrom, dateTo);

        const sovSelect = hasWeightedImp
            ? `ROUND(sumIf(toFloat64OrZero(toString(weighted_impressions)), ${brandSOSCondition}${rankCondition}) * 100.0 / nullIf(sumIf(toFloat64OrZero(toString(weighted_impressions)), 1=1${rankCondition}), 0), 2) AS overall_sov,`
            : `null AS overall_sov,`;

        const query = `
            SELECT 
                ROUND(sumIf(overall, ${brandSOSCondition}${rankCondition}) * 100.0 / nullIf(sumIf(overall, 1=1${rankCondition}), 0), 2) AS overall_sos,
                ${sovSelect}
                ROUND(sumIf(spons, ${brandSOSCondition}${rankCondition}) * 100.0 / nullIf(sumIf(spons, 1=1${rankCondition}), 0), 2) AS sponsored_sos,
                ROUND(sumIf(organic, ${brandSOSCondition}${rankCondition}) * 100.0 / nullIf(sumIf(organic, 1=1${rankCondition}), 0), 2) AS organic_sos,
                sum(overall) as total_overall_count
            FROM ${kwTable}
            WHERE DATE BETWEEN '${dateFrom}' AND '${dateTo}'
              AND ${platformCondition}
              AND ${channelCondition}
              AND ${locationCondition}
              AND ${keywordCondition}
              AND ${keywordTypeCondition}
              AND ${excludeCondition}
              AND ${categoryCondition}
        `;

        console.log(`[calculateAllSOS] Final Query:\n${query}`);
        let result = await queryClickHouse(query);

        const totalOverallCount = Number(result[0]?.total_overall_count) || 0;
        if (kwTable !== 'rb_kw_olap' && totalOverallCount === 0) {
            console.log(`[calculateAllSOS] ${kwTable} returned 0 rows for ${dateFrom} to ${dateTo}, falling back to rb_kw_olap`);
            const targetDb = getCurrentDbName();
            let fallbackHasWeightedImp = false;
            try {
                const checkKwCols = await queryClickHouse(`SELECT name FROM system.columns WHERE database = '${targetDb}' AND table = 'rb_kw_olap' AND name = 'weighted_impressions'`);
                if (checkKwCols && checkKwCols.length > 0) {
                    fallbackHasWeightedImp = true;
                }
            } catch (e) {
                console.warn('[calculateAllSOS] Error checking rb_kw_olap columns:', e.message);
            }

            const fallbackSovSelect = fallbackHasWeightedImp
                ? `ROUND(sumIf(toFloat64OrZero(toString(weighted_impressions)), ${brandSOSCondition}${rankCondition}) * 100.0 / nullIf(sumIf(toFloat64OrZero(toString(weighted_impressions)), 1=1${rankCondition}), 0), 2) AS overall_sov,`
                : `null AS overall_sov,`;

            const fallbackQuery = `
                SELECT 
                    ROUND(sumIf(overall, ${brandSOSCondition}${rankCondition}) * 100.0 / nullIf(sumIf(overall, 1=1${rankCondition}), 0), 2) AS overall_sos,
                    ${fallbackSovSelect}
                    ROUND(sumIf(spons, ${brandSOSCondition}${rankCondition}) * 100.0 / nullIf(sumIf(spons, 1=1${rankCondition}), 0), 2) AS sponsored_sos,
                    ROUND(sumIf(organic, ${brandSOSCondition}${rankCondition}) * 100.0 / nullIf(sumIf(organic, 1=1${rankCondition}), 0), 2) AS organic_sos,
                    sum(overall) as total_overall_count
                FROM rb_kw_olap
                WHERE DATE BETWEEN '${dateFrom}' AND '${dateTo}'
                  AND ${platformCondition}
                  AND ${channelCondition}
                  AND ${locationCondition}
                  AND ${keywordCondition}
                  AND ${keywordTypeCondition}
                  AND ${excludeCondition}
                  AND ${categoryCondition}
            `;
            result = await queryClickHouse(fallbackQuery);
        }

        const rawSov = result[0]?.overall_sov;
        const parsedSov = rawSov != null && rawSov !== '' && rawSov !== 'null' && !isNaN(Number(rawSov)) ? Number(rawSov) : null;

        return {
            overall: Number(result[0]?.overall_sos) || 0,
            sov: parsedSov,
            sponsored: Number(result[0]?.sponsored_sos) || 0,
            organic: Number(result[0]?.organic_sos) || 0
        };
    } catch (error) {
        console.error('Error calculating all SOS (ClickHouse):', error);
        return { overall: 0, sov: null, sponsored: 0, organic: 0 };
    }
}

/**
 * OPTIMIZED: Get ALL SOS trends in a SINGLE query
 * Returns daily trends for overall, SOV, sponsored, and organic SOS
 * @param {number} days - Number of days to include
 * @param {string|null} platform - Platform filter
 * @returns {Promise<{overall: {dates: string[], values: number[]}, sov: {dates: string[], values: number[]}, sponsored: {dates: string[], values: number[]}, organic: {dates: string[], values: number[]}}>}
 */
async function getAllSOSTrends(days = 7, platform = null, brand = null, location = null, customStartDate = null, customEndDate = null, keyword = null, keywordType = null, category = null, channel = null, rank = null, sovTableInfo = null) {
    try {
        let startDate, endDate;
        if (customStartDate && customEndDate) {
            startDate = dayjs(customStartDate);
            endDate = dayjs(customEndDate);
        } else {
            endDate = dayjs();
            startDate = endDate.subtract(days - 1, 'day');
        }

        const dateFrom = startDate.format('YYYY-MM-DD');
        const dateTo = endDate.format('YYYY-MM-DD');

        const platformCondition = buildCHCondition(platform, 'platform_name');
        // Skip channel condition when a specific platform is selected (platform takes precedence)
        const isSpecificPlatformForChannel = platform && String(platform).toLowerCase() !== 'all';
        const channelCondition = isSpecificPlatformForChannel ? '1=1' : await buildChannelCondition(channel, 'platform_name');
        const locationCondition = buildCHCondition(location, 'location_name');
        const brandSOSCondition = buildCHCondition(brand, 'brand', { isBrand: true });
        const keywordCondition = buildCHCondition(keyword, 'keyword');
        const keywordTypeCondition = buildCHCondition(keywordType, 'keyword_type');
        const categoryCondition = buildCHCondition(category, 'keyword_category', { isCategory: true });

        let rankCondition = '';
        if (rank && rank !== 'All') {
            const ranksArray = Array.isArray(rank) ? rank : [rank];
            const maxRank = Math.max(...ranksArray.map(r => Number(String(r).replace(/\D/g, ''))));
            if (!isNaN(maxRank) && maxRank > 0) {
                rankCondition = ` AND POSITION <= ${maxRank} AND POSITION > 0`;
            }
        }

        // Only exclude platforms when no specific platform is selected
        const isSpecificPlatform = platform && String(platform).toLowerCase() !== 'all';
        const excludedList = EXCLUDED_PLATFORMS.map(p => `'${escapeCH(p)}'`).join(',');
        const excludeCondition = isSpecificPlatform ? '1=1' : `platform_name NOT IN (${excludedList})`;
        console.log(`[getAllSOSTrends] Rank: ${rank}, RankCondition: ${rankCondition}, Platform: ${platform}, IsSpecific: ${isSpecificPlatform}`);

        const { kwTable, hasWeightedImp } = sovTableInfo || await resolveKwTableForSov(dateFrom, dateTo);

        const sovSelect = hasWeightedImp
            ? `ROUND(sumIf(toFloat64OrZero(toString(weighted_impressions)), ${brandSOSCondition}${rankCondition}) * 100.0 / nullIf(sumIf(toFloat64OrZero(toString(weighted_impressions)), 1=1${rankCondition}), 0), 2) AS overall_sov,`
            : `null AS overall_sov,`;

        const query = `
            SELECT 
                DATE as crawl_date,
                ROUND(sumIf(overall, ${brandSOSCondition}${rankCondition}) * 100.0 / nullIf(sumIf(overall, 1=1${rankCondition}), 0), 2) AS overall_sos,
                ${sovSelect}
                ROUND(sumIf(spons, ${brandSOSCondition}${rankCondition}) * 100.0 / nullIf(sumIf(spons, 1=1${rankCondition}), 0), 2) AS sponsored_sos,
                ROUND(sumIf(organic, ${brandSOSCondition}${rankCondition}) * 100.0 / nullIf(sumIf(organic, 1=1${rankCondition}), 0), 2) AS organic_sos
            FROM ${kwTable}
            WHERE DATE BETWEEN '${dateFrom}' AND '${dateTo}'
              AND ${platformCondition}
              AND ${channelCondition}
              AND ${locationCondition}
              AND ${keywordCondition}
              AND ${keywordTypeCondition}
              AND ${excludeCondition}
              AND ${categoryCondition}
            GROUP BY crawl_date
            ORDER BY crawl_date ASC
        `;

        let results = await queryClickHouse(query);

        if (kwTable !== 'rb_kw_olap' && (!results || results.length === 0)) {
            console.log(`[getAllSOSTrends] ${kwTable} returned 0 rows for ${dateFrom} to ${dateTo}, falling back to rb_kw_olap`);
            const targetDb = getCurrentDbName();
            let fallbackHasWeightedImp = false;
            try {
                const checkKwCols = await queryClickHouse(`SELECT name FROM system.columns WHERE database = '${targetDb}' AND table = 'rb_kw_olap' AND name = 'weighted_impressions'`);
                if (checkKwCols && checkKwCols.length > 0) {
                    fallbackHasWeightedImp = true;
                }
            } catch (e) {
                console.warn('[getAllSOSTrends] Error checking rb_kw_olap columns:', e.message);
            }

            const fallbackSovSelect = fallbackHasWeightedImp
                ? `ROUND(sumIf(toFloat64OrZero(toString(weighted_impressions)), ${brandSOSCondition}${rankCondition}) * 100.0 / nullIf(sumIf(toFloat64OrZero(toString(weighted_impressions)), 1=1${rankCondition}), 0), 2) AS overall_sov,`
                : `null AS overall_sov,`;

            const fallbackQuery = `
                SELECT 
                    DATE as crawl_date,
                    ROUND(sumIf(overall, ${brandSOSCondition}${rankCondition}) * 100.0 / nullIf(sumIf(overall, 1=1${rankCondition}), 0), 2) AS overall_sos,
                    ${fallbackSovSelect}
                    ROUND(sumIf(spons, ${brandSOSCondition}${rankCondition}) * 100.0 / nullIf(sumIf(spons, 1=1${rankCondition}), 0), 2) AS sponsored_sos,
                    ROUND(sumIf(organic, ${brandSOSCondition}${rankCondition}) * 100.0 / nullIf(sumIf(organic, 1=1${rankCondition}), 0), 2) AS organic_sos
                FROM rb_kw_olap
                WHERE DATE BETWEEN '${dateFrom}' AND '${dateTo}'
                  AND ${platformCondition}
                  AND ${channelCondition}
                  AND ${locationCondition}
                  AND ${keywordCondition}
                  AND ${keywordTypeCondition}
                  AND ${excludeCondition}
                  AND ${categoryCondition}
                GROUP BY crawl_date
                ORDER BY crawl_date ASC
            `;
            results = await queryClickHouse(fallbackQuery);
        }

        const overall = { dates: [], values: [] };
        const sov = { dates: [], values: [] };
        const sponsored = { dates: [], values: [] };
        const organic = { dates: [], values: [] };

        results.forEach(row => {
            const date = dayjs(row.crawl_date);
            const dateStr = date.format('DD MMM YYYY');

            overall.dates.push(dateStr);
            overall.values.push(Number(row.overall_sos) || 0);

            sov.dates.push(dateStr);
            const rawSov = row.overall_sov;
            const parsedSov = rawSov != null && rawSov !== '' && rawSov !== 'null' && !isNaN(Number(rawSov)) ? Number(rawSov) : 0;
            sov.values.push(parsedSov);

            sponsored.dates.push(dateStr);
            sponsored.values.push(Number(row.sponsored_sos) || 0);

            organic.dates.push(dateStr);
            organic.values.push(Number(row.organic_sos) || 0);
        });

        return { overall, sov, sponsored, organic };
    } catch (error) {
        console.error('Error getting all SOS trends (ClickHouse):', error);
        return {
            overall: { dates: [], values: [] },
            sov: { dates: [], values: [] },
            sponsored: { dates: [], values: [] },
            organic: { dates: [], values: [] }
        };
    }
}

/**
 * Get date ranges for current and previous periods (MTD)
 */
function getDateRanges() {
    const today = new Date();
    const currentYear = today.getFullYear();
    const currentMonth = today.getMonth();
    const currentDay = today.getDate();

    // Current period: Start of current month to today
    const currentStart = new Date(currentYear, currentMonth, 1);
    const currentEnd = today;

    // Previous period: Same day range in previous month
    const prevMonth = currentMonth === 0 ? 11 : currentMonth - 1;
    const prevYear = currentMonth === 0 ? currentYear - 1 : currentYear;
    const prevStart = new Date(prevYear, prevMonth, 1);
    // Get the same day in previous month, or last day if current day exceeds days in prev month
    const daysInPrevMonth = new Date(prevYear, prevMonth + 1, 0).getDate();
    const prevDay = Math.min(currentDay, daysInPrevMonth);
    const prevEnd = new Date(prevYear, prevMonth, prevDay);

    return {
        current: {
            start: currentStart.toISOString().split('T')[0],
            end: currentEnd.toISOString().split('T')[0]
        },
        previous: {
            start: prevStart.toISOString().split('T')[0],
            end: prevEnd.toISOString().split('T')[0]
        }
    };
}

/**
 * Format PP change string
 */
function formatPPChange(currentValue, previousValue) {
    if (currentValue == null || previousValue == null) {
        return { text: "—", color: "gray" };
    }
    // Ensure we have valid numbers
    const current = Number(currentValue) || 0;
    const previous = Number(previousValue) || 0;
    const diff = current - previous;
    const arrow = diff >= 0 ? '▲' : '▼';
    const absVal = Math.abs(diff).toFixed(1);
    return {
        text: `${arrow}${absVal} pts (from ${previous.toFixed(1)}%)`,
        color: diff >= 0 ? 'green' : 'red'
    };
}

/**
 * Get dynamic Visibility Overview data from database
 */
async function getVisibilityOverviewData(filters = {}) {
    try {
        const platform = filters.platform || null;

        // Use dayjs like Watch Tower for consistent date handling
        // Default to last 7 days for a "Weekly" comparison
        let endDate = filters.maxAllowedDate ? dayjs(filters.maxAllowedDate) : (filters.isQcUser ? dayjs() : dayjs().subtract(1, 'day'));
        let startDate = endDate.subtract(6, 'day'); // 7 days inclusive

        // Override with filter dates if provided
        if (filters.startDate && filters.endDate) {
            startDate = dayjs(filters.startDate);
            endDate = dayjs(filters.endDate);
        }

        // Restrict non-QC users to maxAllowedDate (current day - 1)
        if (!filters.isQcUser && filters.maxAllowedDate) {
            if (endDate.isAfter(dayjs(filters.maxAllowedDate))) {
                endDate = dayjs(filters.maxAllowedDate);
            }
            if (startDate.isAfter(dayjs(filters.maxAllowedDate))) {
                startDate = dayjs(filters.maxAllowedDate);
            }
        }

        // Previous period: use compare dates if provided, else exact same dates of previous month
        const { prevStart, prevEnd } = getComparisonPeriodRange(filters, startDate, endDate);

        const dateRanges = {
            current: {
                start: startDate.format('YYYY-MM-DD'),
                end: endDate.format('YYYY-MM-DD')
            },
            previous: {
                start: prevStart.format('YYYY-MM-DD'),
                end: prevEnd.format('YYYY-MM-DD')
            }
        };

        console.log('[VisibilityService] Calculating SOS with date ranges:', dateRanges);
        console.log('[VisibilityService] Using filters:', { platform: filters.platform, category: filters.category, startDate: filters.startDate, endDate: filters.endDate });

        // Resolve table info for current and previous ranges independently
        const [currentSovInfo, prevSovInfo] = await Promise.all([
            resolveKwTableForSov(dateRanges.current.start, dateRanges.current.end),
            resolveKwTableForSov(dateRanges.previous.start, dateRanges.previous.end)
        ]);

        // OPTIMIZED: Only 3 database queries instead of 9
        // 1. Current period SOS (all 4 types in 1 query)
        // 2. Previous period SOS (all 4 types in 1 query)
        // 3. Sparkline trends (all 4 types in 1 query)
        // Fetch trend data for the SELECTED range to display weekly points
        const [currentSOS, prevSOS, trends] = await Promise.all([
            calculateAllSOS(dateRanges.current.start, dateRanges.current.end, platform, filters.brand, filters.location, filters.keyword, filters.keywordType, filters.category || filters.format, filters.channel, filters.rank, currentSovInfo),
            calculateAllSOS(dateRanges.previous.start, dateRanges.previous.end, platform, filters.brand, filters.location, filters.keyword, filters.keywordType, filters.category || filters.format, filters.channel, filters.rank, prevSovInfo),
            getAllSOSTrends(null, platform, filters.brand, filters.location, dateRanges.current.start, dateRanges.current.end, filters.keyword, filters.keywordType, filters.category || filters.format, filters.channel, filters.rank, currentSovInfo)
        ]);

        // Use daily trends directly for the sparkline graphs
        const dailyTrends = {
            overall: trends.overall || { dates: [], values: [] },
            sov: trends.sov || { dates: [], values: [] },
            sponsored: trends.sponsored || { dates: [], values: [] },
            organic: trends.organic || { dates: [], values: [] }
        };

        console.log(`[VisibilityService] Calculated SOS Metrics: Overall=${currentSOS.overall.toFixed(1)}%, SOV=${currentSOS.sov != null ? currentSOS.sov.toFixed(1) : 'null'}%, Sponsored=${currentSOS.sponsored.toFixed(1)}%, Organic=${currentSOS.organic.toFixed(1)}%`);
        console.log('[VisibilityService] Trends Received:', !!trends);

        const overallChange = formatPPChange(currentSOS.overall, prevSOS.overall);
        const sovChange = (currentSOS.sov != null && prevSOS.sov != null)
            ? formatPPChange(currentSOS.sov, prevSOS.sov)
            : { text: "—", color: "gray" };
        const sponsoredChange = formatPPChange(currentSOS.sponsored, prevSOS.sponsored);
        const organicChange = formatPPChange(currentSOS.organic, prevSOS.organic);

        const isPrestige = typeof targetDb === 'string' && targetDb.toLowerCase().includes('prestige');
        const cards = [
                {
                    title: "Overall SOS",
                    value: `${currentSOS.overall.toFixed(1)}%`,
                    sub: "Share of shelf across all active SKUs",
                    change: overallChange.text,
                    changeColor: overallChange.color,
                    prevText: "vs Previous Period",
                    extra: "",
                    extraChange: "",
                    extraChangeColor: "green",
                    months: dailyTrends.overall.dates,
                    dates: dailyTrends.overall.dates,
                    startDate: dateRanges.current.start,
                    endDate: dateRanges.current.end,
                    sparklineData: dailyTrends.overall.values
                },
                {
                    title: "Overall SOV",
                    value: currentSOS.sov != null ? `${currentSOS.sov.toFixed(1)}%` : "—",
                    sub: "Share of voice weighted by search position",
                    change: sovChange.text,
                    changeColor: sovChange.color,
                    prevText: "vs Previous Period",
                    extra: "",
                    extraChange: "",
                    extraChangeColor: "green",
                    months: dailyTrends.sov.dates,
                    dates: dailyTrends.sov.dates,
                    startDate: dateRanges.current.start,
                    endDate: dateRanges.current.end,
                    sparklineData: currentSOS.sov != null ? dailyTrends.sov.values : []
                },
                {
                    title: "Sponsored SOS",
                    value: `${currentSOS.sponsored.toFixed(1)}%`,
                    sub: "Share of shelf for sponsored placements",
                    change: sponsoredChange.text,
                    changeColor: sponsoredChange.color,
                    prevText: "vs Previous Period",
                    extra: "",
                    extraChange: "",
                    extraChangeColor: "red",
                    months: dailyTrends.sponsored.dates,
                    dates: dailyTrends.sponsored.dates,
                    startDate: dateRanges.current.start,
                    endDate: dateRanges.current.end,
                    sparklineData: dailyTrends.sponsored.values
                },
                {
                    title: "Organic SOS",
                    value: `${currentSOS.organic.toFixed(1)}%`,
                    sub: "Natural shelf share without sponsorship",
                    change: organicChange.text,
                    changeColor: organicChange.color,
                    prevText: "vs Previous Period",
                    extra: "",
                    extraChange: "",
                    extraChangeColor: "green",
                    months: dailyTrends.organic.dates,
                    dates: dailyTrends.organic.dates,
                    startDate: dateRanges.current.start,
                    endDate: dateRanges.current.end,
                    sparklineData: dailyTrends.organic.values
                }
            ];

        return {
            startDate: dateRanges.current.start,
            endDate: dateRanges.current.end,
            cards: isPrestige ? cards.filter(c => c.title !== 'Overall SOV') : cards
        };
    } catch (error) {
        console.error('[VisibilityService] Error getting visibility overview:', error);
        return { cards: [] };
    }
}

// Mock data fallback for Visibility Overview cards
const getVisibilityOverviewMockData = () => {
    const isPrestige = typeof getCurrentDbName() === 'string' && getCurrentDbName().toLowerCase().includes('prestige');
    const cards = [
        {
            title: "Overall SOS",
            value: "19.6%",
            sub: "Share of shelf across all active SKUs",
            change: "▲4.3 pts (from 15.3%)",
            changeColor: "green",
            prevText: "vs Previous Period",
            extra: "New launches contributing: 7 SKUs",
            extraChange: "▲12.5%",
            extraChangeColor: "green",
        },
        {
            title: "Overall SOV",
            value: "18.4%",
            sub: "Share of voice weighted by search position",
            change: "▲3.1 pts (from 15.3%)",
            changeColor: "green",
            prevText: "vs Previous Period",
            extra: "",
            extraChange: "",
            extraChangeColor: "green",
        },
        {
            title: "Sponsored SOS",
            value: "17.6%",
            sub: "Share of shelf for sponsored placements",
            change: "▼8.6 pts (from 26.2%)",
            changeColor: "red",
            prevText: "vs Previous Period",
            extra: "High-risk stores: 18",
            extraChange: "+5 stores",
            extraChangeColor: "red",
        },
        {
            title: "Organic SOS",
            value: "20.7%",
            sub: "Natural shelf share without sponsorship",
            change: "▲19.5% (from 17.3%)",
            changeColor: "green",
            prevText: "vs Previous Period",
            extra: "Benchmark range: 18–22%",
            extraChange: "Slightly above benchmark",
            extraChangeColor: "orange",
        },
    ];
    return { cards: isPrestige ? cards.filter(c => c.title !== 'Overall SOV') : cards };
};

// Mock data for Platform KPI Matrix (matching current frontend static data)
const getPlatformKpiMatrixMockData = () => ({
    platformData: {
        columns: ["kpi", "Blinkit", "Zepto", "Instamart"],
        rows: [
            { kpi: "Overall SOS", Blinkit: 19.6, Zepto: 18.2, Instamart: 21.1, trend: { Blinkit: 0.5, Zepto: -0.3, Instamart: 1.2 }, series: { Blinkit: [18.2, 18.8, 19.1, 19.6], Zepto: [18.5, 18.3, 18.4, 18.2], Instamart: [19.8, 20.2, 20.6, 21.1] } },
            { kpi: "Sponsored SOS", Blinkit: 17.6, Zepto: 16.8, Instamart: 18.9, trend: { Blinkit: -0.2, Zepto: 0.4, Instamart: 0.8 }, series: { Blinkit: [17.8, 17.7, 17.6, 17.6], Zepto: [16.4, 16.5, 16.7, 16.8], Instamart: [18.1, 18.4, 18.6, 18.9] } },
            { kpi: "Organic SOS", Blinkit: 20.7, Zepto: 19.5, Instamart: 22.3, trend: { Blinkit: 1.2, Zepto: 0.8, Instamart: 1.5 }, series: { Blinkit: [19.5, 20.0, 20.4, 20.7], Zepto: [18.7, 19.0, 19.2, 19.5], Instamart: [20.8, 21.4, 21.9, 22.3] } }
        ]
    },
    formatData: {
        columns: ["kpi", "Quick Commerce", "E-Commerce", "Hyperlocal"],
        rows: [
            { kpi: "Overall SOS", "Quick Commerce": 20.2, "E-Commerce": 18.5, "Hyperlocal": 19.1, trend: { "Quick Commerce": 0.6, "E-Commerce": -0.2, "Hyperlocal": 0.4 }, series: { "Quick Commerce": [19.6, 19.8, 20.0, 20.2], "E-Commerce": [18.7, 18.6, 18.5, 18.5], "Hyperlocal": [18.7, 18.9, 19.0, 19.1] } },
            { kpi: "Sponsored SOS", "Quick Commerce": 18.1, "E-Commerce": 16.5, "Hyperlocal": 17.2, trend: { "Quick Commerce": 0.3, "E-Commerce": -0.4, "Hyperlocal": 0.1 }, series: { "Quick Commerce": [17.8, 17.9, 18.0, 18.1], "E-Commerce": [16.9, 16.7, 16.6, 16.5], "Hyperlocal": [17.1, 17.1, 17.2, 17.2] } },
            { kpi: "Organic SOS", "Quick Commerce": 21.4, "E-Commerce": 19.8, "Hyperlocal": 20.5, trend: { "Quick Commerce": 1.0, "E-Commerce": 0.5, "Hyperlocal": 0.7 }, series: { "Quick Commerce": [20.4, 20.8, 21.1, 21.4], "E-Commerce": [19.3, 19.5, 19.6, 19.8], "Hyperlocal": [19.8, 20.1, 20.3, 20.5] } }
        ]
    },
    cityData: {
        columns: ["kpi", "Delhi NCR", "Mumbai", "Bangalore", "Hyderabad", "Chennai"],
        rows: [
            { kpi: "Overall SOS", "Delhi NCR": 21.2, "Mumbai": 19.8, "Bangalore": 20.5, "Hyderabad": 18.9, "Chennai": 18.1, trend: { "Delhi NCR": 0.8, "Mumbai": 0.4, "Bangalore": 0.6, "Hyderabad": 0.2, "Chennai": -0.1 }, series: { "Delhi NCR": [20.4, 20.7, 21.0, 21.2], "Mumbai": [19.4, 19.6, 19.7, 19.8], "Bangalore": [19.9, 20.1, 20.3, 20.5], "Hyderabad": [18.7, 18.8, 18.9, 18.9], "Chennai": [18.2, 18.2, 18.1, 18.1] } },
            { kpi: "Sponsored SOS", "Delhi NCR": 18.5, "Mumbai": 17.2, "Bangalore": 17.9, "Hyderabad": 16.5, "Chennai": 15.8, trend: { "Delhi NCR": 0.5, "Mumbai": 0.2, "Bangalore": 0.4, "Hyderabad": -0.1, "Chennai": -0.3 }, series: { "Delhi NCR": [18.0, 18.2, 18.4, 18.5], "Mumbai": [17.0, 17.1, 17.1, 17.2], "Bangalore": [17.5, 17.7, 17.8, 17.9], "Hyderabad": [16.6, 16.5, 16.5, 16.5], "Chennai": [16.1, 16.0, 15.9, 15.8] } },
            { kpi: "Organic SOS", "Delhi NCR": 22.6, "Mumbai": 21.2, "Bangalore": 21.9, "Hyderabad": 20.1, "Chennai": 19.5, trend: { "Delhi NCR": 1.1, "Mumbai": 0.8, "Bangalore": 0.9, "Hyderabad": 0.5, "Chennai": 0.3 }, series: { "Delhi NCR": [21.5, 21.9, 22.3, 22.6], "Mumbai": [20.4, 20.7, 20.9, 21.2], "Bangalore": [21.0, 21.3, 21.6, 21.9], "Hyderabad": [19.6, 19.8, 20.0, 20.1], "Chennai": [19.2, 19.3, 19.4, 19.5] } }
        ]
    }
});

// Mock data for Keywords at a Glance (matching current frontend static data)
const getKeywordsAtGlanceMockData = () => ({
    hierarchy: [
        {
            id: 'generic',
            label: 'Generic',
            level: 'keyword-type',
            metrics: { catImpShare: 65.6, adSos: 0.6, orgSos: 1.0, overallSos: 0.8 },
            platforms: {
                Blinkit: { overallSos: 0.8, adSos: 0.6, orgSos: 1.0, catImpShare: 65.6 },
                Zepto: { overallSos: 0.7, adSos: 0.5, orgSos: 0.9, catImpShare: 64.2 },
                Instamart: { overallSos: 0.9, adSos: 0.7, orgSos: 1.1, catImpShare: 66.3 },
            },
            children: [
                {
                    id: 'generic-brand-kwality',
                    label: 'Kwality Walls',
                    level: 'brand',
                    metrics: { catImpShare: 65.6, adSos: 0.6, orgSos: 1.0, overallSos: 0.8 },
                    platforms: {
                        Blinkit: { overallSos: 0.8, adSos: 0.6, orgSos: 1.0, catImpShare: 65.6 },
                    },
                    children: [
                        {
                            id: 'generic-ice-cream-delivery',
                            label: 'ice cream delivery',
                            level: 'keyword',
                            metrics: { catImpShare: 6.2, adSos: 0.1, orgSos: 0.2, overallSos: 0.3 },
                            platforms: {
                                Blinkit: { overallSos: 0.3, adSos: 0.1, orgSos: 0.2, catImpShare: 6.2 },
                                Zepto: { overallSos: 0.2, adSos: 0.1, orgSos: 0.2, catImpShare: 5.8 },
                            },
                            children: [
                                {
                                    id: 'generic-delivery-cornetto',
                                    label: 'Cornetto Double Chocolate',
                                    level: 'sku',
                                    metrics: { catImpShare: 0.3, adSos: 0.2, orgSos: 0.1, overallSos: 0.2, adPos: 4, orgPos: 12 },
                                    platforms: {
                                        Blinkit: { catImpShare: 0.3, adSos: 0.2, orgSos: 0.1, overallSos: 0.2, adPos: 3, orgPos: 11 },
                                        Zepto: { catImpShare: 0.3, adSos: 0.2, orgSos: 0.1, overallSos: 0.2, adPos: 5, orgPos: 13 },
                                    },
                                    children: [
                                        {
                                            id: 'generic-delivery-cornetto-delhi',
                                            label: 'Delhi NCR',
                                            level: 'city',
                                            metrics: { catImpShare: 0.1, adSos: 0.2, orgSos: 0.1, overallSos: 0.3, adPos: 3, orgPos: 10 },
                                            platforms: {
                                                Blinkit: { catImpShare: 0.1, adSos: 0.2, orgSos: 0.1, overallSos: 0.3, adPos: 2, orgPos: 9 },
                                            }
                                        },
                                        {
                                            id: 'generic-delivery-cornetto-mumbai',
                                            label: 'Mumbai',
                                            level: 'city',
                                            metrics: { catImpShare: 0.1, adSos: 0.2, orgSos: 0.1, overallSos: 0.3, adPos: 3, orgPos: 10 },
                                            platforms: {
                                                Blinkit: { catImpShare: 0.1, adSos: 0.2, orgSos: 0.1, overallSos: 0.3, adPos: 2, orgPos: 9 },
                                            }
                                        }
                                    ],
                                },
                            ],
                        },
                        {
                            id: 'generic-cone-ice-cream',
                            label: 'cone ice cream',
                            level: 'keyword',
                            metrics: { catImpShare: 5.1, adSos: 0.1, orgSos: 0.2, overallSos: 0.3 },
                            platforms: {
                                Blinkit: { overallSos: 0.3, adSos: 0.1, orgSos: 0.2, catImpShare: 5.1 },
                                Zepto: { overallSos: 0.2, adSos: 0.1, orgSos: 0.2, catImpShare: 4.8 },
                            },
                            children: [
                                {
                                    id: 'generic-cone-cornetto',
                                    label: 'Cornetto Disc',
                                    level: 'sku',
                                    metrics: { catImpShare: 2.1, adSos: 0.1, orgSos: 0.1, overallSos: 0.2, adPos: 5, orgPos: 11 },
                                    platforms: {
                                        Blinkit: { catImpShare: 2.1, adSos: 0.1, orgSos: 0.1, overallSos: 0.2, adPos: 4, orgPos: 10 },
                                        Zepto: { catImpShare: 2.1, adSos: 0.1, orgSos: 0.1, overallSos: 0.2, adPos: 6, orgPos: 12 },
                                    },
                                    children: [
                                        {
                                            id: 'generic-cone-cornetto-delhi',
                                            label: 'Delhi NCR',
                                            level: 'city',
                                            metrics: { catImpShare: 1.0, adSos: 0.1, orgSos: 0.1, overallSos: 0.2, adPos: 4, orgPos: 10 },
                                            platforms: {
                                                Blinkit: { catImpShare: 1.0, adSos: 0.1, orgSos: 0.1, overallSos: 0.2, adPos: 3, orgPos: 9 },
                                            }
                                        }
                                    ]
                                }
                            ],
                        }
                    ]
                }
            ],
        },
        {
            id: 'brand',
            label: 'Brand',
            level: 'keyword-type',
            metrics: { catImpShare: 0.5, adSos: 88.4, orgSos: 83.0, overallSos: 85.1 },
            platforms: {
                Blinkit: { catImpShare: 0.5, adSos: 88.4, orgSos: 83.0, overallSos: 85.1 },
            },
            children: [
                {
                    id: 'brand-kwality-walls',
                    label: 'kwality walls ice cream',
                    level: 'brand',
                    metrics: { catImpShare: 14.2, adSos: 41.2, orgSos: 36.7, overallSos: 38.4 },
                    platforms: {
                        Blinkit: { overallSos: 38.4, adSos: 41.2, orgSos: 36.7, catImpShare: 14.2 },
                    },
                    children: [
                        {
                            id: 'brand-kwality-keyword-1',
                            label: 'ice cream',
                            level: 'keyword',
                            metrics: { catImpShare: 14.2, adSos: 41.2, orgSos: 36.7, overallSos: 38.4 },
                            platforms: {
                                Blinkit: { overallSos: 38.4, adSos: 41.2, orgSos: 36.7, catImpShare: 14.2 },
                            },
                            children: [
                                {
                                    id: 'brand-kwality-magnum',
                                    label: 'Magnum Almond',
                                    level: 'sku',
                                    metrics: { catImpShare: 0.2, adSos: 0.4, orgSos: 0.2, overallSos: 0.6, adPos: 2, orgPos: 8 },
                                    platforms: {
                                        Blinkit: { catImpShare: 0.2, adSos: 0.4, orgSos: 0.2, overallSos: 0.6, adPos: 1, orgPos: 7 },
                                    },
                                    children: [],
                                },
                            ],
                        }
                    ],
                },
            ],
        },
        {
            id: 'competition',
            label: 'Competition',
            level: 'keyword-type',
            metrics: { catImpShare: 33.9, adSos: 0.8, orgSos: 0.2, overallSos: 0.4 },
            platforms: {
                Blinkit: { catImpShare: 33.9, adSos: 0.8, orgSos: 0.2, overallSos: 0.4 },
            },
            children: [
                {
                    id: 'competition-amul',
                    label: 'Amul',
                    level: 'brand',
                    metrics: { catImpShare: 33.9, adSos: 0.8, orgSos: 0.2, overallSos: 0.4 },
                    platforms: {
                        Blinkit: { catImpShare: 33.9, adSos: 0.8, orgSos: 0.2, overallSos: 0.4 },
                    },
                    children: [
                        {
                            id: 'competition-amul-cone',
                            label: 'Amul Cone',
                            level: 'keyword',
                            metrics: { catImpShare: 0.3, adSos: 0.1, orgSos: 0.1, overallSos: 0.2, adPos: 9, orgPos: 18 },
                            platforms: {
                                Blinkit: { catImpShare: 0.3, adSos: 0.1, orgSos: 0.1, overallSos: 0.2, adPos: 8, orgPos: 17 },
                            },
                            children: [],
                        }
                    ]
                },
            ],
        },
    ]
});



/**
 * Visibility Service class with all visibility-related methods
 */
class VisibilityService {
    /**
     * Get Visibility Overview cards data
     */
    async getVisibilityOverview(filters) {
        console.log('[VisibilityService] getVisibilityOverview called with filters:', filters);
        // Use dynamic data from database directly; Controller handles higher-level caching with shorter TTL
        return await getVisibilityOverviewData(filters);
    }

    /**
     * Get Platform KPI Matrix data with Platform/Format/City breakdown
     * Fetches real data from rb_kw_olap
     */
    async getPlatformKpiMatrix(filters) {
        console.log('[VisibilityService] getPlatformKpiMatrix called with filters:', filters);

        const comparisonColumn = filters.viewMode === 'CategoryCrossPlatform' ? 'keyword_category'
            : filters.viewMode === 'CityCrossPlatform' ? 'location_name' : null;

        try {
            // Build WHERE clause based on date filters
            let startDate = filters.startDate;
            let endDate = filters.endDate;

            if (!startDate || !endDate) {
                // Default to last 30 days
                endDate = filters.maxAllowedDate ? dayjs(filters.maxAllowedDate).format('YYYY-MM-DD') : dayjs().format('YYYY-MM-DD');
                startDate = dayjs(endDate).subtract(30, 'day').format('YYYY-MM-DD');
            }

            let regionCondition = '';

            // Handle Zone/MetroFlag filters: fetch cities first to ensure reliable filtering
            if ((filters.zone && filters.zone !== 'All') || (filters.metroFlag && filters.metroFlag !== 'All')) {
                let cityQueryConditions = [];

                if (filters.zone && filters.zone !== 'All') {
                    const zones = Array.isArray(filters.zone) ? filters.zone : [filters.zone];
                    const filteredZones = zones.filter(z => z && z !== 'all' && z !== 'All');
                    if (filteredZones.length > 0) {
                        const zoneList = filteredZones.map(z => `'${escapeCH(z)}'`).join(',');
                        cityQueryConditions.push(`region IN (${zoneList})`);
                    }
                }

                if (filters.metroFlag && filters.metroFlag !== 'All') {
                    const flag = String(filters.metroFlag).toLowerCase() === 'metro' ? '1' : '0';
                    cityQueryConditions.push(`metro_flag = '${flag}'`);
                }

                if (cityQueryConditions.length > 0) {
                    const cityQuery = `SELECT DISTINCT location_name FROM rca_pincode_dim WHERE ${cityQueryConditions.join(' AND ')}`;
                    const cityResults = await queryClickHouse(cityQuery);
                    if (cityResults && cityResults.length > 0) {
                        const cityList = cityResults.map(r => `'${escapeCH(r.location_name)}'`).join(',');
                        regionCondition = ` AND location_name IN (${cityList})`;
                    } else {
                        regionCondition = ' AND 1=0';
                    }
                }
            }

            const brandSOSCondition = buildCHCondition(filters.brand, 'brand', { isBrand: true });

            // Fetch previous period dates
            const start = dayjs(startDate);
            const end = dayjs(endDate);
            const { prevStart: _pStart, prevEnd: _pEnd } = getComparisonPeriodRange(filters, start, end);
            const prevStart = _pStart.format('YYYY-MM-DD');
            const prevEnd = _pEnd.format('YYYY-MM-DD');

            // Query builder helper for current/prev/sparkline
            const getMatrixQueries = async (dimColumn, dimAlias, filtersToExclude = []) => {
                // Build filtered where clauses for this specific matrix
                let currentWhere = `DATE BETWEEN '${startDate}' AND '${endDate}'${regionCondition}`;
                let prevWhere = `DATE BETWEEN '${prevStart}' AND '${prevEnd}'${regionCondition}`;

                let rankCondition = '';
                if (filters.rank && filters.rank !== 'All') {
                    const ranksArray = Array.isArray(filters.rank) ? filters.rank : [filters.rank];
                    const maxRank = Math.max(...ranksArray.map(r => Number(String(r).replace(/\D/g, ''))));
                    if (!isNaN(maxRank) && maxRank > 0) {
                        rankCondition = ` AND POSITION <= ${maxRank} AND POSITION > 0`;
                        currentWhere += rankCondition;
                        prevWhere += rankCondition;
                    }
                }

                // Helper to add condition if not excluded
                const addCond = (val, col, exclusionKeys = []) => {
                    if (exclusionKeys.includes(col) || exclusionKeys.includes('platform_name') && col === 'platform_name') return;
                    // If a specific filter is provided (not "All"), we should respect it even if it's the dimension being aggregated
                    // This allows the user to drill down into a specific city/category in the matrix view
                    if (val && val !== 'All' && val !== 'all') {
                        const isCat = col === 'keyword_category';
                        const cond = buildCHCondition(val, col, { isCategory: isCat, noSplit: col === comparisonColumn });
                        currentWhere += ` AND ${cond}`;
                        prevWhere += ` AND ${cond}`;
                    }
                };

                if (filters.channel && filters.channel !== 'All' && filters.channel !== 'all') {
                    const channelCond = await buildChannelCondition(filters.channel, 'platform_name', filters.platform);
                    if (channelCond !== '1=1') {
                        currentWhere += ` AND ${channelCond}`;
                        prevWhere += ` AND ${channelCond}`;
                    }
                }

                addCond(filters.platform, 'platform_name', filtersToExclude);
                addCond(filters.location, 'location_name', filtersToExclude);
                // Add keyword/category/format - all map to keyword_category for Visibility page
                addCond(filters.keyword, 'keyword', filtersToExclude);
                addCond(filters.keywordType, 'keyword_type', filtersToExclude);
                addCond(filters.format || filters.category, 'keyword_category', filtersToExclude);

                // Pincode (use toString to match ClickHouse type if necessary)
                if (filters.pincode && filters.pincode !== 'All') {
                    const pins = Array.isArray(filters.pincode) ? filters.pincode : [filters.pincode];
                    const filteredPins = pins.filter(p => p && p !== 'all' && p !== 'All');
                    if (filteredPins.length > 0) {
                        const pinList = filteredPins.map(p => `'${escapeCH(p)}'`).join(',');
                        const pinCond = `toString(pincode) IN (${pinList})`;
                        currentWhere += ` AND ${pinCond}`;
                        prevWhere += ` AND ${pinCond}`;
                    }
                }

                const current = `
                    SELECT 
                        ${dimColumn} as ${dimAlias},
                        ROUND(sumIf(overall, ${brandSOSCondition}) * 100.0 / nullIf(sum(overall), 0), 2) AS overall_sos,
                        ROUND(sumIf(spons, ${brandSOSCondition}) * 100.0 / nullIf(sum(spons), 0), 2) AS sponsored_sos,
                        ROUND(sumIf(organic, ${brandSOSCondition}) * 100.0 / nullIf(sum(organic), 0), 2) AS organic_sos
                    FROM rb_kw_olap
                    WHERE ${currentWhere} AND ${dimColumn} IS NOT NULL AND ${dimColumn} != ''
                    GROUP BY ${dimColumn}
                    ORDER BY count() DESC
                    ${comparisonColumn ? '' : 'LIMIT 15'}
                `;

                const previous = `
                    SELECT 
                        ${dimColumn} as ${dimAlias},
                        ROUND(sumIf(overall, ${brandSOSCondition}) * 100.0 / nullIf(sum(overall), 0), 2) AS overall_sos,
                        ROUND(sumIf(spons, ${brandSOSCondition}) * 100.0 / nullIf(sum(spons), 0), 2) AS sponsored_sos,
                        ROUND(sumIf(organic, ${brandSOSCondition}) * 100.0 / nullIf(sum(organic), 0), 2) AS organic_sos
                    FROM rb_kw_olap
                    WHERE ${prevWhere} AND ${dimColumn} IS NOT NULL AND ${dimColumn} != ''
                    GROUP BY ${dimColumn}
                `;

                const sparkline = `
                    SELECT 
                        ${dimColumn} as ${dimAlias},
                        DATE as day,
                        ROUND(sumIf(overall, ${brandSOSCondition}) * 100.0 / nullIf(sum(overall), 0), 2) AS overall_sos,
                        ROUND(sumIf(spons, ${brandSOSCondition}) * 100.0 / nullIf(sum(spons), 0), 2) AS sponsored_sos,
                        ROUND(sumIf(organic, ${brandSOSCondition}) * 100.0 / nullIf(sum(organic), 0), 2) AS organic_sos
                    FROM rb_kw_olap
                    WHERE ${currentWhere} AND ${dimColumn} IS NOT NULL AND ${dimColumn} != ''
                    GROUP BY ${dimColumn}, day
                    ORDER BY day ASC
                `;

                return { current, previous, sparkline };
            };

            // Helper to process results into UI format
            const processResults = (current, previous, sparkline) => {
                const prevMap = Object.fromEntries(previous.map(r => [r.platform || r.format || r.city, r]));
                const sparkMap = {};
                sparkline.forEach(r => {
                    const name = r.platform || r.format || r.city;
                    if (!sparkMap[name]) sparkMap[name] = { overall: [], sponsored: [], organic: [] };
                    sparkMap[name].overall.push(Number(r.overall_sos) || 0);
                    sparkMap[name].sponsored.push(Number(r.sponsored_sos) || 0);
                    sparkMap[name].organic.push(Number(r.organic_sos) || 0);
                });

                // Identify unique dimension names (Blinkit, Swiggy, etc.)
                const dimensionNames = current.map(r => r.platform || r.format || r.city);

                if (!dimensionNames || dimensionNames.length === 0) {
                    return { columns: ["kpi"], rows: [] };
                }

                // Define the KPIs (which will now be our rows)
                const kpiConfig = [
                    { key: 'overall_sos', label: 'Overall SOS', sparkKey: 'overall' },
                    { key: 'sponsored_sos', label: 'Sponsored SOS', sparkKey: 'sponsored' },
                    { key: 'organic_sos', label: 'Organic SOS', sparkKey: 'organic' }
                ];

                // Columns are now: KPI name + Platform names
                const columns = ['kpi', ...dimensionNames];

                // Construct rows (one for each SOS type)
                const rows = kpiConfig.map(kpi => {
                    const row = { kpi: kpi.label };
                    const trend = {};
                    const series = {};

                    dimensionNames.forEach(dimName => {
                        const currData = current.find(c => (c.platform || c.format || c.city) === dimName);
                        const prevData = prevMap[dimName];

                        const missingValue = comparisonColumn && currData?.[kpi.key] == null;
                        const missingPrevious = comparisonColumn && prevData?.[kpi.key] == null;
                        const val = Number(currData?.[kpi.key]) || 0;
                        const prevVal = Number(prevData?.[kpi.key]) || 0;

                        row[dimName] = missingValue ? null : val;
                        trend[dimName] = missingValue || missingPrevious ? null : Number((val - prevVal).toFixed(1));
                        series[dimName] = sparkMap[dimName]?.[kpi.sparkKey] || [val];
                    });

                    row.trend = trend;
                    row.series = series;
                    return row;
                });

                return { columns, rows };
            };

            // Execute all queries in parallel for efficiency
            const platQueries = await getMatrixQueries('platform_name', 'platform', ['platform_name', 'platform']);
            if (comparisonColumn) {
                const period = { startDate, endDate, compareStartDate: prevStart, compareEndDate: prevEnd };
                if (filters.viewMode === 'CityCrossPlatform') {
                    const cities = await getTier1Cities();
                    if (!cities.some(city => cityTierKey(city) === cityTierKey(filters.location))) {
                        return { platformData: { columns: ['kpi'], rows: [] }, period };
                    }
                }
                const [current, previous] = await Promise.all([
                    queryClickHouse(platQueries.current), queryClickHouse(platQueries.previous)
                ]);
                return {
                    platformData: processResults(current, previous, []),
                    period
                };
            }

            const formQueries = await getMatrixQueries('keyword_category', 'format');
            const cityQueries = await getMatrixQueries('location_name', 'city');

            const [platRes, platPrev, platSpark, formRes, formPrev, formSpark, cityRes, cityPrev, citySpark, tier1Cities] = await Promise.all([
                queryClickHouse(platQueries.current), queryClickHouse(platQueries.previous), queryClickHouse(platQueries.sparkline),
                queryClickHouse(formQueries.current), queryClickHouse(formQueries.previous), queryClickHouse(formQueries.sparkline),
                queryClickHouse(cityQueries.current), queryClickHouse(cityQueries.previous), queryClickHouse(cityQueries.sparkline),
                getTier1Cities()
            ]);
            const tier1Keys = new Set(tier1Cities.map(cityTierKey));
            // The daily series covers cities beyond the main matrix's top 15.
            const availableCities = new Set(citySpark.map(row => row.city));
            const comparisonCities = [...availableCities].filter(city => tier1Keys.has(cityTierKey(city))).sort();

            return {
                platformData: processResults(platRes, platPrev, platSpark),
                formatData: processResults(formRes, formPrev, formSpark),
                cityData: { ...processResults(cityRes, cityPrev, citySpark), comparisonCities }
            };

        } catch (error) {
            console.error('[VisibilityService] Error in getPlatformKpiMatrix:', error);
            if (comparisonColumn) throw error;
            return {
                platformData: { columns: ["kpi"], rows: [] },
                formatData: { columns: ["kpi"], rows: [] },
                cityData: { columns: ["kpi"], rows: [] }
            };
        }
    }


    /**
     * Get Keywords at a Glance hierarchical data
     * Fetches real data from rb_kw_olap table with hierarchy:
     * Keyword Type → Keyword → Brand → SKU → City
     */
    async getKeywordsAtGlance(filters) {
        console.log('[VisibilityService] getKeywordsAtGlance called with filters:', filters);
        try {
            // Build WHERE clause based on filters
            let whereConditions = ["1=1"]; // Start with a safe default
            const replacements = {};

            if (filters.platform && filters.platform !== 'All') {
                const platCond = buildCHCondition(filters.platform, 'platform_name');
                whereConditions.push(platCond);
            }
            if (filters.channel && filters.channel !== 'All') {
                const channelCond = await buildChannelCondition(filters.channel, 'platform_name', filters.platform);
                whereConditions.push(channelCond);
            }
            if (filters.keyword && filters.keyword !== 'All') {
                whereConditions.push(buildCHCondition(filters.keyword, 'keyword'));
            }
            if (filters.keywordType && filters.keywordType !== 'All') {
                whereConditions.push(buildCHCondition(filters.keywordType, 'keyword_type'));
            }
            if (filters.location && filters.location !== 'All') {
                const locCond = buildCHCondition(filters.location, 'location_name');
                whereConditions.push(locCond);
            }
            const categoryValue = filters.category || filters.format;
            if (categoryValue && String(categoryValue).toLowerCase() !== 'all') {
                const catCond = buildCHCondition(categoryValue, 'keyword_category', { isCategory: true });
                whereConditions.push(catCond);
            }
            if (filters.sku && filters.sku !== 'All') {
                whereConditions.push(`keyword_search_product IN (${(Array.isArray(filters.sku) ? filters.sku : [filters.sku]).map(s => `'${escapeCH(s)}'`).join(',')})`);
            }
            if (filters.city && filters.city !== 'All') {
                whereConditions.push(`location_name IN (${(Array.isArray(filters.city) ? filters.city : [filters.city]).map(c => `'${escapeCH(c)}'`).join(',')})`);
            }
            if (filters.startDate && filters.endDate) {
                whereConditions.push(`DATE BETWEEN '${filters.startDate}' AND '${filters.endDate}'`);
            } else {
                // Default to latest date using subquery for precision
                whereConditions.push("DATE = (SELECT MAX(DATE) FROM rb_kw_olap)");
            }

            if (filters.rank && filters.rank !== 'All') {
                const ranksArray = Array.isArray(filters.rank) ? filters.rank : [filters.rank];
                const maxRank = Math.max(...ranksArray.map(r => Number(String(r).replace(/\D/g, ''))));
                if (!isNaN(maxRank) && maxRank > 0) {
                    whereConditions.push(`POSITION <= ${maxRank} AND POSITION > 0`);
                }
            }
            const baseWhereClause = `WHERE ${whereConditions.join(' AND ')}`;

            const sosBrandCondition = buildCHCondition(filters.brand, 'brand', { isBrand: true });

            // If a specific brand is selected, we filter the TOP keywords BY that brand(s)
            if (filters.brand && filters.brand !== 'All') {
                whereConditions.push(sosBrandCondition);
            }

            const searchWhereClause = `WHERE ${whereConditions.join(' AND ')}`;

            // Stage 1: Fast fetch of top keywords per type - ClickHouse
            const topKeywordsQuery = `
                    SELECT * FROM (
                        SELECT 
                            keyword, 
                            keyword_type,
                            sumIf(toInt32(overall), ${sosBrandCondition}) as rb_results,
                            dense_rank() OVER(PARTITION BY keyword_type ORDER BY count(*) DESC) as rnk
                        FROM rb_kw_olap
                        ${baseWhereClause}
                        GROUP BY keyword, keyword_type
                    ) t
                    WHERE rnk <= 15
                    ${filters.brand && filters.brand !== 'All' ? `AND rb_results > 0` : ''}
                `;

            console.log('[VisibilityService] Fetching top keywords (ClickHouse)...');
            const selectedKeywords = await queryClickHouse(topKeywordsQuery);

            console.log(`[VisibilityService] Found ${selectedKeywords.length} top keywords`);
            if (selectedKeywords.length === 0) {
                return { hierarchy: [] };
            }

            // Group keywords by type for a multi-IN condition
            const keywordList = selectedKeywords.map(sk => `'${sk.keyword.replace(/'/g, "''")}'`).join(',');
            const typeList = [...new Set(selectedKeywords.map(sk => `'${sk.keyword_type.replace(/'/g, "''")}'`))].join(',');
            const keywordCondition = `AND keyword IN (${keywordList}) AND keyword_type IN (${typeList})`;

            // Stage 2: Detailed hierarchy for selected keywords - ClickHouse
            const query = `
                    SELECT 
                        keyword_type, 
                        keyword, 
                        brand as brand_name, 
                        keyword_search_product as sku, 
                        location_name as city, 
                        platform_name,
                        SUM(agg_overall) OVER(PARTITION BY keyword) as market_overall,
                        SUM(agg_spons) OVER(PARTITION BY keyword) as market_spons,
                        SUM(agg_organic) OVER(PARTITION BY keyword) as market_organic,
                        rbr,
                        rbs,
                        rbo,
                        aap,
                        aop
                    FROM (
                        SELECT 
                            keyword_type, 
                            keyword, 
                            brand, 
                            keyword_search_product, 
                            location_name, 
                            platform_name,
                            SUM(toInt32(overall)) as agg_overall,
                            SUM(toInt32(spons)) as agg_spons,
                            SUM(toInt32(organic)) as agg_organic,
                            sumIf(toInt32(overall), ${sosBrandCondition}) as rbr,
                            sumIf(toInt32(spons), ${sosBrandCondition}) as rbs,
                            sumIf(toInt32(organic), ${sosBrandCondition}) as rbo,
                            avgIf(POSITION, toInt32(spons) = 1 AND ${sosBrandCondition}) as aap,
                            avgIf(POSITION, toInt32(organic) = 1 AND ${sosBrandCondition}) as aop
                        FROM rb_kw_olap
                        ${baseWhereClause}
                        ${keywordCondition}
                        GROUP BY keyword_type, keyword, brand, keyword_search_product, location_name, platform_name
                    ) AS base_agg
                `;

            console.log('[VisibilityService] Fetching hierarchy details (ClickHouse)...');
            const results = await queryClickHouse(query);

            console.log(`[VisibilityService] Fetched ${results.length} rows for hierarchy`);

            // Build hierarchy in memory
            const typeMap = new Map();

            results.forEach(row => {
                const {
                    keyword_type: kt,
                    keyword: kw,
                    brand_name: brand,
                    sku,
                    city,
                    total,
                    market_overall,
                    market_spons,
                    market_organic,
                    rbr,
                    rbs,
                    rbo,
                    aap,
                    aop
                } = row;

                if (!kt || !kw || !brand || !sku || !city) return;

                // If a specific brand is selected, we filter the BRAND nodes, 
                // but we always process the row to ensure ALL brands contribute to Keyword-level metrics
                const isTargetBrand = filters.brand === 'All' || filters.brand === brand;

                // Helper to initialize or get level node
                if (!typeMap.has(kt)) {
                    typeMap.set(kt, {
                        id: kt.toLowerCase().replace(/\s+/g, '-'),
                        label: kt, level: 'keyword-type',
                        children: new Map(),
                        metrics: { rb: 0, total: 0, rbs: 0, rbo: 0, aap: [], aop: [] }
                    });
                }
                const ktNode = typeMap.get(kt);

                if (!ktNode.children.has(kw)) {
                    ktNode.children.set(kw, {
                        id: `${kt}-${kw}`.toLowerCase().replace(/\s+/g, '-'),
                        label: kw, level: 'keyword',
                        children: new Map(),
                        metrics: { rb: 0, rbs: 0, rbo: 0, market_overall: Number(market_overall || 0), market_spons: Number(market_spons || 0), market_organic: Number(market_organic || 0), aap: [], aop: [] }
                    });
                }
                const kwNode = ktNode.children.get(kw);

                // Update metrics for Type and Keyword levels (must include ALL brands for correct Market Total)
                [ktNode, kwNode].forEach(node => {
                    if (node === ktNode) {
                        node.metrics.market_overall = (node.metrics.market_overall || 0) + Number(market_overall || 0);
                        node.metrics.market_spons = (node.metrics.market_spons || 0) + Number(market_spons || 0);
                        node.metrics.market_organic = (node.metrics.market_organic || 0) + Number(market_organic || 0);
                    }
                    // kwNode.metrics.total is already set correctly from keyword_market_total partition
                    node.metrics.rb += Number(rbr || 0);
                    node.metrics.rbs += Number(rbs || 0);
                    node.metrics.rbo += Number(rbo || 0);
                    if (aap !== null && aap !== undefined && aap > 0) node.metrics.aap.push(Number(aap));
                    if (aop !== null && aop !== undefined && aop > 0) node.metrics.aop.push(Number(aop));
                });

                // For lower levels (Brand, SKU, City), we only create nodes and aggregate if it's the target brand
                if (!isTargetBrand) return;

                if (!kwNode.children.has(brand)) {
                    kwNode.children.set(brand, {
                        id: `${kt}-${kw}-${brand}`.toLowerCase().replace(/\s+/g, '-'),
                        label: brand, level: 'brand',
                        children: new Map(),
                        metrics: { rb: 0, rbs: 0, rbo: 0, market_overall: Number(market_overall || 0), market_spons: Number(market_spons || 0), market_organic: Number(market_organic || 0), aap: [], aop: [] }
                    });
                }
                const brandNode = kwNode.children.get(brand);

                if (!brandNode.children.has(sku)) {
                    brandNode.children.set(sku, {
                        id: `${kt}-${kw}-${brand}-${sku}`.toLowerCase().replace(/\s+/g, '-'),
                        label: sku, level: 'sku',
                        children: new Map(),
                        metrics: { rb: 0, rbs: 0, rbo: 0, market_overall: Number(market_overall || 0), market_spons: Number(market_spons || 0), market_organic: Number(market_organic || 0), aap: [], aop: [] }
                    });
                }
                const brandSkuNode = brandNode.children.get(sku);

                if (!brandSkuNode.children.has(city)) {
                    brandSkuNode.children.set(city, {
                        id: `${kt}-${kw}-${brand}-${sku}-${city}`.toLowerCase().replace(/\s+/g, '-'),
                        label: city, level: 'city',
                        children: [],
                        metrics: { rb: 0, rbs: 0, rbo: 0, market_overall: Number(market_overall || 0), market_spons: Number(market_spons || 0), market_organic: Number(market_organic || 0), aap: [], aop: [] }
                    });
                }
                const brandCityNode = brandSkuNode.children.get(city);

                [brandNode, brandSkuNode, brandCityNode].forEach(node => {
                    node.metrics.rb += Number(rbr || 0);
                    node.metrics.rbs += Number(rbs || 0);
                    node.metrics.rbo += Number(rbo || 0);
                    if (aap !== null && aap !== undefined && aap > 0) node.metrics.aap.push(Number(aap));
                    if (aop !== null && aop !== undefined && aop > 0) node.metrics.aop.push(Number(aop));
                });
            });

            // Post-process to calculate final percentages and convert Maps to arrays
            const finalizeNode = (node) => {
                const mOverall = node.metrics.market_overall || 1;
                const mSpons = node.metrics.market_spons || 1;
                const mOrganic = node.metrics.market_organic || 1;

                const finalMetrics = {
                    catImpShare: Number(((node.metrics.rb / mOverall) * 100).toFixed(2)),
                    overallSos: Number(((node.metrics.rb / mOverall) * 100).toFixed(2)),
                    adSos: Number(((node.metrics.rbs / mSpons) * 100).toFixed(2)),
                    orgSos: Number(((node.metrics.rbo / mOrganic) * 100).toFixed(2)),
                    adPos: node.metrics.aap.length > 0 ? Number((node.metrics.aap.reduce((a, b) => a + b, 0) / node.metrics.aap.length).toFixed(1)) : 0,
                    orgPos: node.metrics.aop.length > 0 ? Number((node.metrics.aop.reduce((a, b) => a + b, 0) / node.metrics.aop.length).toFixed(1)) : 0,
                };
                node.metrics = finalMetrics;

                if (node.children instanceof Map) {
                    node.children = Array.from(node.children.values())
                        .map(finalizeNode)
                        .sort((a, b) => {
                            // Primary: Overall SOS (desc)
                            const sosDiff = b.metrics.overallSos - a.metrics.overallSos;
                            if (Math.abs(sosDiff) > 0.001) return sosDiff;
                            // Secondary: Label (asc)
                            return a.label.localeCompare(b.label);
                        });
                }
                return node;
            };

            const hierarchy = Array.from(typeMap.values())
                .map(finalizeNode)
                .sort((a, b) => {
                    const sosDiff = b.metrics.overallSos - a.metrics.overallSos;
                    if (Math.abs(sosDiff) > 0.001) return sosDiff;
                    return a.label.localeCompare(b.label);
                });

            console.log('[VisibilityService] Built hierarchy tree with', hierarchy.length, 'root types');
            return { hierarchy };
        } catch (error) {
            console.error('[VisibilityService] Error fetching keywords at glance:', error);
            return { hierarchy: [] };
        }
    }

    async getTopSearchTerms(filters = {}) {
        console.log('[VisibilityService] getTopSearchTerms called with filters:', filters);
        console.log(`[VisibilityService] getTopSearchTerms called for platform=${filters.platform}, category=${filters.category}, startDate=${filters.startDate}, endDate=${filters.endDate}`);
        const cacheKey = generateCacheKey('visibility_top_search_terms_v4', filters);

        return await getCachedOrCompute(cacheKey, async () => {
            console.log(`[VisibilityService] [CACHE MISS] Computing top search terms for key: ${cacheKey}`);
            try {
                const platform = filters.platform || 'All';
                const location = filters.location || 'All';
                const brand = filters.brand || 'All';

                let platformCondition = buildCHCondition(platform, 'platform_name');
                const channelCondition = await buildChannelCondition(filters.channel, 'platform_name', platform);
                platformCondition = `${platformCondition} AND ${channelCondition}`;
                const locationCondition = buildCHCondition(location, 'location_name');
                const brandCondition = filters.brand || 'All';

                // Exclude global rollup locations from analytical results
                // CRITICAL: We MUST allow 'Nation' for Flipkart and Amazon because they often ONLY have nation-wide data
                const EXCLUDED_LOCATIONS = "'Nation', 'National', 'All India', 'Total', 'India', 'nation', 'national', 'all india', 'pan india'";
                const normalizedPlatform = String(platform).toLowerCase();
                const isNationOnlyPlatform = normalizedPlatform.includes('flipkart') || normalizedPlatform.includes('amazon');

                const locationFilter = location === 'All'
                    ? (isNationOnlyPlatform ? '' : `AND location_name NOT IN (${EXCLUDED_LOCATIONS})`)
                    : `AND ${locationCondition}`;

                const brandSOSCondition = buildCHCondition(brandCondition, 'brand', { isBrand: true });

                // 1. Get latest date
                const maxDateRes = await queryClickHouse(`
                    SELECT MAX(DATE) as maxDate
                    FROM rb_kw_olap
                    WHERE DATE IS NOT NULL
                `);
                const maxDate = maxDateRes[0]?.maxDate;

                if (!maxDate || maxDate === '0000-00-00') {
                    return { terms: [] };
                }

                let startDate = filters.startDate ? dayjs(filters.startDate).format('YYYY-MM-DD') : maxDate;
                let endDate = filters.endDate ? dayjs(filters.endDate).format('YYYY-MM-DD') : (filters.maxAllowedDate && dayjs(maxDate).isAfter(dayjs(filters.maxAllowedDate)) ? filters.maxAllowedDate : maxDate);

                const { prevStart: _pStart, prevEnd: _pEnd } = getComparisonPeriodRange(filters, startDate, endDate);
                const prevStart = _pStart.format('YYYY-MM-DD');
                const prevEnd = _pEnd.format('YYYY-MM-DD');

                let rankCondition = '';
                if (filters.rank && filters.rank !== 'All') {
                    const ranksArray = Array.isArray(filters.rank) ? filters.rank : [filters.rank];
                    const maxRank = Math.max(...ranksArray.map(r => Number(String(r).replace(/\D/g, ''))));
                    if (!isNaN(maxRank) && maxRank > 0) {
                        rankCondition = ` AND POSITION <= ${maxRank} AND POSITION > 0`;
                    }
                }

                let dateCondition = `DATE BETWEEN '${startDate}' AND '${endDate}'${rankCondition}`;
                let prevDateCondition = `DATE BETWEEN '${prevStart}' AND '${prevEnd}'${rankCondition}`;

                // 2. Aggregate metrics for keywords
                let typeConds = [];
                const processType = (val) => {
                    if (!val || val === 'All' || val === 'all') return null;
                    if (Array.isArray(val)) {
                        return val.filter(t => t !== 'All' && t !== 'all').map(t => {
                            const lower = String(t).toLowerCase();
                            if (lower === 'competitor' || lower === 'competition') return ['Competitor', 'Competition'];
                            return lower.charAt(0).toUpperCase() + lower.slice(1);
                        }).flat();
                    }
                    const lower = String(val).toLowerCase();
                    if (lower === 'competitor' || lower === 'competition') return ['Competitor', 'Competition'];
                    return lower.charAt(0).toUpperCase() + lower.slice(1);
                };

                const widgetType = processType(filters.filter);
                const globalType = processType(filters.keywordType);

                if (widgetType) typeConds.push(buildCHCondition(widgetType, 'keyword_type'));
                if (globalType) typeConds.push(buildCHCondition(globalType, 'keyword_type'));

                // deduplicate type filters if they are identical
                const uniqueTypeConds = [...new Set(typeConds)];
                const typeFilter = uniqueTypeConds.length > 0 ? `AND ${uniqueTypeConds.join(' AND ')}` : '';

                console.log(`[VisibilityService] [getTopSearchTerms] Querying with Date Range: ${startDate} to ${endDate} (Prev: ${prevStart} to ${prevEnd})`);

                // Apply keyword filter if provided
                const keywordFilter = (filters.keyword && filters.keyword !== 'All')
                    ? `AND ${buildCHCondition(filters.keyword, 'keyword')}`
                    : '';

                // Apply category filter if provided
                const categoryValue = filters.category || filters.format;
                const categoryFilter = buildCHCondition(categoryValue, 'keyword_category', { isCategory: true });
                const categoryClause = categoryFilter !== '1=1' ? `AND ${categoryFilter}` : '';

                const isSkuMode = filters.viewMode === 'sku';
                let terms = [];

                if (isSkuMode) {
                    // 1. Get Top 100 SKUs based on total volume (increased from 50)
                    const topSkusQuery = `
                        SELECT 
                            keyword_search_product as sku, 
                            count() as vol,
                            max(toInt32(flag)) as is_my_sku,
                            topKIf(1)(brand, brand != '') as best_brand_arr
                        FROM rb_kw_olap
                        WHERE ${dateCondition} AND ${platformCondition} ${locationFilter} ${typeFilter} ${keywordFilter} ${categoryClause} AND keyword_search_product != '' AND toInt32(flag) = 1
                        GROUP BY sku
                        HAVING vol > 0
                        ORDER BY vol DESC
                        LIMIT 100
                    `;
                    const topSkusResult = await queryClickHouse(topSkusQuery);
                    if (topSkusResult.length === 0) return { terms: [] };

                    const skuList = topSkusResult.map(s => `'${escapeCH(s.sku)}'`).join(',');
                    const skuContextMap = {};
                    topSkusResult.forEach(s => {
                        skuContextMap[s.sku] = {
                            vol: s.vol,
                            topBrand: s.is_my_sku == 1 ? '1' : ((s.best_brand_arr && s.best_brand_arr.length > 0) ? s.best_brand_arr[0] : 'Other')
                        };
                    });

                    // 2. Query SKU Level POSITION counts for mode calculation (no more deltas)
                    const skuPositionsQuery = `
                        SELECT 
                            keyword_search_product as sku,
                            POSITION,
                            countIf(toInt32(spons) = 1) as ad_cnt,
                            countIf(toInt32(organic) = 1) as org_cnt,
                            countIf(toInt32(overall) = 1) as ov_cnt
                        FROM rb_kw_olap
                        WHERE ${dateCondition} AND ${platformCondition} ${locationFilter} ${typeFilter} ${keywordFilter} ${categoryClause} 
                          AND keyword_search_product IN (${skuList})
                          AND POSITION > 0
                        GROUP BY sku, POSITION
                    `;

                    // 3. Query SKU-Keyword Level POSITION counts for mode calculation
                    const skuKeywordPositionsQuery = `
                        SELECT 
                            keyword_search_product as sku,
                            keyword,
                            POSITION,
                            countIf(toInt32(spons) = 1) as ad_cnt,
                            countIf(toInt32(organic) = 1) as org_cnt,
                            countIf(toInt32(overall) = 1) as ov_cnt
                        FROM rb_kw_olap
                        WHERE ${dateCondition} AND ${platformCondition} ${locationFilter} ${typeFilter} ${keywordFilter} ${categoryClause} 
                          AND keyword_search_product IN (${skuList})
                          AND POSITION > 0
                        GROUP BY sku, keyword, POSITION
                    `;

                    const [skuPosRes, kwPosRes] = await Promise.all([
                        queryClickHouse(skuPositionsQuery),
                        queryClickHouse(skuKeywordPositionsQuery)
                    ]);

                    // Helper to calculate modes from count maps
                    const getModes = (posMap) => {
                        const maxCnt = Math.max(...Object.values(posMap), 0);
                        if (maxCnt === 0) return '0';
                        return Object.keys(posMap)
                            .filter(pos => posMap[pos] === maxCnt)
                            .sort((a, b) => a - b)
                            .join(', ');
                    };

                    // Process SKU level distributions
                    const skuDist = {};
                    skuPosRes.forEach(r => {
                        if (!skuDist[r.sku]) {
                            skuDist[r.sku] = { ad: {}, org: {}, overall: {} };
                        }
                        const pos = Math.round(Number(r.POSITION));
                        if (r.ad_cnt > 0) skuDist[r.sku].ad[pos] = (skuDist[r.sku].ad[pos] || 0) + Number(r.ad_cnt);
                        if (r.org_cnt > 0) skuDist[r.sku].org[pos] = (skuDist[r.sku].org[pos] || 0) + Number(r.org_cnt);
                        if (r.ov_cnt > 0) skuDist[r.sku].overall[pos] = (skuDist[r.sku].overall[pos] || 0) + Number(r.ov_cnt);
                    });

                    // Process Keyword level distributions
                    const skuKwDist = {};
                    kwPosRes.forEach(r => {
                        const key = `${r.sku}_${r.keyword}`;
                        if (!skuKwDist[key]) {
                            skuKwDist[key] = { ad: {}, org: {}, overall: {} };
                        }
                        const pos = Math.round(Number(r.POSITION));
                        if (r.ad_cnt > 0) skuKwDist[key].ad[pos] = (skuKwDist[key].ad[pos] || 0) + Number(r.ad_cnt);
                        if (r.org_cnt > 0) skuKwDist[key].org[pos] = (skuKwDist[key].org[pos] || 0) + Number(r.org_cnt);
                        if (r.ov_cnt > 0) skuKwDist[key].overall[pos] = (skuKwDist[key].overall[pos] || 0) + Number(r.ov_cnt);
                    });

                    // Collect keywords per SKU
                    const skuKeywordsMap = {};
                    const kwKeysProcessed = new Set();
                    kwPosRes.forEach(r => {
                        const key = `${r.sku}_${r.keyword}`;
                        if (kwKeysProcessed.has(key)) return;
                        kwKeysProcessed.add(key);

                        if (!skuKeywordsMap[r.sku]) skuKeywordsMap[r.sku] = [];

                        const dist = skuKwDist[key];
                        const adModes = getModes(dist.ad);
                        const orgModes = getModes(dist.org);
                        const ovModes = getModes(dist.overall);

                        skuKeywordsMap[r.sku].push({
                            keyword: r.keyword,
                            adRankData: { rank: adModes, delta: 0 },
                            organicData: { rank: orgModes, delta: 0 },
                            overallData: { rank: ovModes, delta: 0 },
                            paidData: { rank: adModes, delta: 0 }
                        });
                    });

                    // Build final SKU terms
                    terms = topSkusResult.map(s => {
                        const dist = skuDist[s.sku] || { ad: {}, org: {}, overall: {} };

                        return {
                            skuName: s.sku,
                            topBrand: skuContextMap[s.sku]?.topBrand || 'N/A',
                            overallRank: getModes(dist.overall),
                            overallDelta: 0,
                            organicRank: getModes(dist.org),
                            organicDelta: 0,
                            paidRank: getModes(dist.ad),
                            paidDelta: 0,
                            keywords: skuKeywordsMap[s.sku] || [],
                            _vol: skuContextMap[s.sku]?.vol || 0
                        };
                    });

                    // Resort by volume DESC exactly as fetched
                    terms.sort((a, b) => b._vol - a._vol);
                } else {
                    const limitClause = 'LIMIT 50';

                    const targetDb = filters.dbName || getCurrentDbName();
                    const colsRes = await queryClickHouse(`SELECT name FROM system.columns WHERE database = '${targetDb}' AND table = 'rb_kw_olap'`);
                    const hasSearchVolPct = colsRes.some((c) => c.name === 'search_volume_percentage');
                    const searchVolumeSelect = hasSearchVolPct
                        ? `ROUND(AVG(toFloat64OrZero(toString(search_volume_percentage))), 2)`
                        : `0`;

                    // Get own brand names from rb_pdp_olap (Comp_flag=0) for accurate SOS numerator
                    const ownBrandSubquery = `SELECT DISTINCT lower(Brand) FROM rb_pdp_olap WHERE Comp_flag = 0 AND Brand IS NOT NULL AND Brand != '' AND lower(Brand) NOT IN ('other', 'others')`;

                    const metricsQuery = `
                        SELECT 
                            keyword,
                            MAX(keyword_type) as type,
                            COUNTIf(lower(brand) IN (${ownBrandSubquery})) as rb_overall,
                            COUNTIf(lower(brand) IN (${ownBrandSubquery}) AND toInt32(spons) = 0) as rb_organic,
                            COUNTIf(lower(brand) IN (${ownBrandSubquery}) AND toInt32(spons) = 1) as rb_sponsored,
                            COUNT(*) as total_overall,
                            COUNTIf(toInt32(spons) = 0) as total_organic,
                            COUNTIf(toInt32(spons) = 1) as total_spons,
                            COUNTIf(${brandSOSCondition}) as brand_filter_overall,
                            ${searchVolumeSelect} as search_volume,
                            ROUND(AVG(POSITION), 1) as avg_overall_pos,
                            ROUND(avgIf(POSITION, toInt32(organic) = 1 AND lower(brand) IN (${ownBrandSubquery})), 1) as avg_org_pos,
                            ROUND(avgIf(POSITION, toInt32(spons) = 1 AND lower(brand) IN (${ownBrandSubquery})), 1) as avg_ad_pos
                        FROM rb_kw_olap
                        WHERE ${dateCondition}
                          AND ${platformCondition}
                          ${locationFilter}
                          ${typeFilter}
                          ${keywordFilter}
                          ${categoryClause}
                        GROUP BY keyword
                        ${(brand && brand !== 'All' && (!filters || !filters.filter || filters.filter === 'All')) ? 'HAVING brand_filter_overall > 0' : ''}
                        ORDER BY (ifNull(toFloat64OrZero(toString(rb_overall)), 0) / nullIf(total_overall, 0)) DESC, total_overall DESC
                        ${limitClause}
                    `;

                    const keywordMetrics = await queryClickHouse(metricsQuery);

                    if (keywordMetrics.length === 0) return { terms: [] };

                    const keywordList = keywordMetrics.map(k => `'${escapeCH(k.keyword)}'`).join(',');

                    // 2b. Aggregate metrics for previous period (for Deltas)
                    const prevMetricsQuery = `
                        SELECT 
                            keyword,
                            COUNT(*) as total_overall,
                            COUNTIf(toInt32(spons) = 0) as total_organic,
                            COUNTIf(toInt32(spons) = 1) as total_spons,
                            COUNTIf(lower(brand) IN (${ownBrandSubquery})) as rb_overall,
                            COUNTIf(lower(brand) IN (${ownBrandSubquery}) AND toInt32(spons) = 0) as rb_organic,
                            COUNTIf(lower(brand) IN (${ownBrandSubquery}) AND toInt32(spons) = 1) as rb_sponsored
                        FROM rb_kw_olap
                        WHERE ${prevDateCondition}
                          AND ${platformCondition}
                          ${locationFilter}
                          AND keyword IN (${keywordList})
                          ${typeFilter}
                          ${categoryClause}
                        GROUP BY keyword
                    `;
                    const prevKeywordMetrics = await queryClickHouse(prevMetricsQuery);

                    const prevMap = {};
                    prevKeywordMetrics.forEach(p => {
                        prevMap[p.keyword] = {
                            overallSos: Number(((Number(p.rb_overall) / (Number(p.total_overall) || 1)) * 100).toFixed(1)),
                            organicSos: Number(((Number(p.rb_organic) / (Number(p.total_organic) || 1)) * 100).toFixed(1)),
                            paidSos: Number(((Number(p.rb_sponsored) / (Number(p.total_spons) || 1)) * 100).toFixed(1))
                        };
                    });

                    // 3. Get leading brand for each keyword (the brand with most shelf share)
                    const leadingBrandQuery = `
                        SELECT 
                            keyword,
                            brand as brand_name,
                            count() as brand_count
                        FROM rb_kw_olap
                        WHERE ${dateCondition}
                          AND keyword IN (${keywordList})
                          AND ${platformCondition}
                          ${locationFilter}
                          ${typeFilter}
                          AND brand IS NOT NULL 
                          AND brand != ''
                        GROUP BY keyword, brand
                        ORDER BY keyword, brand_count DESC
                    `;

                    const brandResults = await queryClickHouse(leadingBrandQuery);

                    const brandMap = {};
                    brandResults.forEach(r => {
                        if (!brandMap[r.keyword]) {
                            brandMap[r.keyword] = r.brand_name;
                        }
                    });

                    terms = keywordMetrics.map(km => {
                        const tOverall = Number(km.total_overall) || 1;
                        const tOrganic = Number(km.total_organic) || 1;
                        const tSpons = Number(km.total_spons) || 1;

                        const currOverallSos = Number(((Number(km.rb_overall) / tOverall) * 100).toFixed(1));
                        const currOrganicSos = Number(((Number(km.rb_organic) / tOrganic) * 100).toFixed(1));
                        const currPaidSos = Number(((Number(km.rb_sponsored) / tSpons) * 100).toFixed(1));

                        const prev = prevMap[km.keyword] || { overallSos: currOverallSos, organicSos: currOrganicSos, paidSos: currPaidSos };

                        return {
                            keyword: km.keyword,
                            topBrand: brandMap[km.keyword] || 'N/A',
                            overallSos: currOverallSos,
                            overallDelta: Number((currOverallSos - prev.overallSos).toFixed(1)),
                            overallPos: Number(Number(km.avg_overall_pos || 0).toFixed(1)),
                            organicSos: currOrganicSos,
                            organicDelta: Number((currOrganicSos - prev.organicSos).toFixed(1)),
                            organicPos: Number(Number(km.avg_org_pos || 0).toFixed(1)),
                            paidSos: currPaidSos,
                            paidDelta: Number((currPaidSos - prev.paidSos).toFixed(1)),
                            paidPos: Number(Number(km.avg_ad_pos || 0).toFixed(1)),
                            searchVolume: Number(km.search_volume || 0),
                        };
                    });
                }

                return { terms };
            } catch (error) {
                console.error('[VisibilityService] Error in getTopSearchTerms (ClickHouse):', error);
                return { terms: [] };
            }
        }, CACHE_TTL.ONE_HOUR);
    }

    /**
     * Get Brand Visibility Drilldown for a specific keyword
     * Compares current SOS metrics with previous period to find "losers"
     * @param {Object} filters - { keyword, platform, location, startDate, endDate }
     */
    async getBrandDrilldown(filters) {
        console.log(`[VisibilityService] getBrandDrilldown (ClickHouse): keyword="${filters.keyword}"`);
        const cacheKey = generateCacheKey('visibility_brand_drilldown_v3', filters);

        return await getCachedOrCompute(cacheKey, async () => {
            try {
                if (!filters.keyword) return { brands: [], topLosers: [] };

                const platform = filters.platform || 'All';
                const location = filters.location || 'All';

                const platformCondition = buildCHCondition(platform, 'platform_name');
                const channelCondition = await buildChannelCondition(filters.channel, 'platform_name', platform);
                const locationCondition = buildCHCondition(location, 'location_name');
                const keywordCondition = buildCHCondition(filters.keyword, 'keyword');
                const keywordTypeCondition = buildCHCondition(filters.keywordType, 'keyword_type');

                // Apply category filter if provided
                const categoryValue = filters.category || filters.format;
                const categoryFilter = buildCHCondition(categoryValue, 'keyword_category', { isCategory: true });
                const categoryClause = categoryFilter !== '1=1' ? `AND ${categoryFilter}` : '';

                // 1. Calculate Period Boundaries (consistent with getTopSearchTerms)
                const end = dayjs(filters.endDate || (filters.maxAllowedDate ? dayjs(filters.maxAllowedDate) : dayjs()));
                const start = dayjs(filters.startDate || end.subtract(7, 'day'));
                const duration = end.diff(start, 'day') + 1;

                const currStart = start.format('YYYY-MM-DD');
                const currEnd = end.format('YYYY-MM-DD');
                const { prevStart: _pStartStr, prevEnd: _pEndStr } = getComparisonPeriodRange(filters, currStart, currEnd);
                const prevStartStr = _pStartStr.format('YYYY-MM-DD');
                const prevEndStr = _pEndStr.format('YYYY-MM-DD');

                let rankCondition = '';
                if (filters.rank && filters.rank !== 'All') {
                    const ranksArray = Array.isArray(filters.rank) ? filters.rank : [filters.rank];
                    const maxRank = Math.max(...ranksArray.map(r => Number(String(r).replace(/\D/g, ''))));
                    if (!isNaN(maxRank) && maxRank > 0) {
                        rankCondition = ` AND POSITION <= ${maxRank} AND POSITION > 0`;
                    }
                }

                // 2. Fetch aggregate metrics for ALL brands for both periods
                const drilldownQuery = `
                    SELECT 
                        brand as brand_name,
                        if(DATE BETWEEN '${currStart}' AND '${currEnd}', 'current', 'previous') as period,
                        sum(toInt32(overall)) as brand_overall,
                        sum(toInt32(organic)) as brand_organic,
                        sum(toInt32(spons)) as brand_sponsored
                    FROM rb_kw_olap
                    WHERE ${keywordCondition}
                      AND (DATE BETWEEN '${currStart}' AND '${currEnd}' OR DATE BETWEEN '${prevStartStr}' AND '${prevEndStr}')
                      ${rankCondition}
                      AND ${platformCondition}
                      AND ${channelCondition}
                      AND ${locationCondition}
                      AND ${keywordTypeCondition}
                      ${categoryClause}
                      AND brand IS NOT NULL AND brand != ''
                      AND lower(brand) != 'other'
                    GROUP BY brand_name, period
                `;
                console.log('[VisibilityService] Brand Drilldown Query:', drilldownQuery);

                const totalsQuery = `
                    SELECT 
                        if(DATE BETWEEN '${currStart}' AND '${currEnd}', 'current', 'previous') as period,
                        sum(toInt32(overall)) as total_overall,
                        sum(toInt32(organic)) as total_organic,
                        sum(toInt32(spons)) as total_spons
                    FROM rb_kw_olap 
                    WHERE ${keywordCondition}
                      AND (DATE BETWEEN '${currStart}' AND '${currEnd}' OR DATE BETWEEN '${prevStartStr}' AND '${prevEndStr}')
                      ${rankCondition}
                      AND ${platformCondition} 
                      AND ${channelCondition}
                      AND ${locationCondition}
                      AND ${keywordTypeCondition}
                      ${categoryClause}
                    GROUP BY period
                `;
                const [drilldownResults, totalResults] = await Promise.all([
                    queryClickHouse(drilldownQuery),
                    queryClickHouse(totalsQuery)
                ]);

                if (drilldownResults.length === 0) return { brands: [], topLosers: [] };

                // Map totals by period
                const periodTotals = {};
                totalResults.forEach(r => {
                    periodTotals[r.period] = {
                        overall: Number(r.total_overall) || 1,
                        organic: Number(r.total_organic) || 1,
                        spons: Number(r.total_spons) || 1
                    };
                });

                // Process results
                const brandData = {};
                drilldownResults.forEach(row => {
                    const brand = row.brand_name;
                    const period = row.period;
                    if (!brandData[brand]) {
                        brandData[brand] = { brand, current: { overall: 0, organic: 0, paid: 0 }, previous: { overall: 0, organic: 0, paid: 0 } };
                    }

                    const totals = periodTotals[period] || { overall: 1, organic: 1, spons: 1 };
                    const sosOverall = Number(((Number(row.brand_overall) / totals.overall) * 100).toFixed(1));
                    const sosOrganic = Number(((Number(row.brand_organic) / totals.organic) * 100).toFixed(1));
                    const sosPaid = Number(((Number(row.brand_sponsored) / totals.spons) * 100).toFixed(1));

                    if (period === 'current') {
                        brandData[brand].current = { overall: sosOverall, organic: sosOrganic, paid: sosPaid };
                    } else {
                        brandData[brand].previous = { overall: sosOverall, organic: sosOrganic, paid: sosPaid };
                    }
                });

                // 5. Final formatting with deltas
                const brands = Object.values(brandData).map(b => ({
                    brand: b.brand,
                    overallSos: { value: b.current.overall, delta: Number((b.current.overall - b.previous.overall).toFixed(1)) },
                    organicSos: { value: b.current.organic, delta: Number((b.current.organic - b.previous.organic).toFixed(1)) },
                    paidSos: { value: b.current.paid, delta: Number((b.current.paid - b.previous.paid).toFixed(1)) }
                })).sort((a, b) => b.overallSos.value - a.overallSos.value);

                // 6. Identify top losers (negative delta in ANY SOS metric)
                const topLosers = brands
                    .filter(b => b.overallSos.delta < 0 || b.organicSos.delta < 0 || b.paidSos.delta < 0)
                    .sort((a, b) => a.overallSos.delta - b.overallSos.delta)
                    .slice(0, 10);

                return { brands, topLosers };
            } catch (error) {
                console.error('[VisibilityService] Error in getBrandDrilldown (ClickHouse):', error);
                return { brands: [], topLosers: [] };
            }
        }, CACHE_TTL.ONE_HOUR);
    }

    /**
     * Get dynamic filter options for visibility analysis cascading filters
     * Uses rb_kw_olap as primary source (main visibility data table)
     * @param {Object} params - { filterType, platform, format, city }
     * @returns {Object} { options: [...] }
     */
    async getVisibilityFilterOptions({ filterType, platform, format, city, brand, keywordType, keyword, sku, ownBrandsOnly, channel, startDate, endDate, period, maxAllowedDate }) {
        console.log(`[VisibilityService] getVisibilityFilterOptions called: type=${filterType}, period=${period}, startDate=${startDate}, endDate=${endDate}`);
        try {
            const dateCondition = await resolveKwDateCondition({ startDate, endDate, period, maxAllowedDate });

            // CHANNELS: from rca_sku_dim filtered by platforms in rb_kw_olap
            if (filterType === 'channels' || filterType === 'channel') {
                const results = await queryClickHouse(`
                        SELECT DISTINCT channel 
                        FROM rca_sku_dim 
                        WHERE platform IN (SELECT DISTINCT platform_name FROM rb_kw_olap WHERE ${dateCondition})
                        AND channel IS NOT NULL AND channel != '' 
                        ORDER BY channel
                    `);
                const options = results.map(r => r.channel).filter(Boolean);
                return { options };
            }

            // PLATFORMS: from rb_kw_olap.platform_name
            if (filterType === 'platforms') {
                let platformWhere = "WHERE platform_name IS NOT NULL AND platform_name != ''";
                const channelCondition = await buildChannelCondition(channel, 'platform_name', platform);
                platformWhere += ` AND ${dateCondition}`;
                platformWhere += ` AND ${channelCondition}`;
                platformWhere += ` AND ${buildCHCondition(format, 'keyword_category', { isCategory: true })}`;
                platformWhere += ` AND ${buildCHCondition(city, 'location_name')}`;
                platformWhere += ` AND ${buildCHCondition(brand, 'brand', { isBrand: true })}`;
                platformWhere += ` AND ${buildCHCondition(keywordType, 'keyword_type', { isKeywordType: true })}`;
                platformWhere += ` AND ${buildCHCondition(keyword, 'keyword')}`;
                platformWhere += ` AND ${buildCHCondition(sku, 'keyword_search_product', { noSplit: true })}`;
                if (ownBrandsOnly) platformWhere += ` AND flag = 1`;

                const results = await queryClickHouse(`
                    SELECT DISTINCT platform_name as platform
                    FROM rb_kw_olap
                    ${platformWhere}
                    ORDER BY platform_name
                `);
                const options = results.map(r => r.platform).filter(Boolean);
                return { options };
            }

            // MONTHS: from rb_kw_olap.DATE
            if (filterType === 'months') {
                const results = await queryClickHouse(`
                    SELECT DISTINCT toStartOfMonth(DATE) as date
                    FROM rb_kw_olap
                    WHERE DATE IS NOT NULL
                    ORDER BY date DESC
                    LIMIT 12
                `);
                const options = results.map(r => dayjs(r.date).format('YYYY-MM-DD')).filter(Boolean);
                return { options };
            }

            // DATES: from rb_kw_olap.created_on (Active Dates)
            if (filterType === 'dates') {
                const results = await queryClickHouse(`
                    SELECT DISTINCT DATE as date
                    FROM rb_kw_olap
                    WHERE DATE IS NOT NULL
                    ORDER BY date DESC
                    LIMIT 30
                `);
                const options = results.map(r => dayjs(r.date).format('YYYY-MM-DD')).filter(Boolean);
                return { options };
            }

            // ===========================================================================
            // UPDATED FILTER LOGIC BASED ON USER REQUEST
            // Category (formats): rb_kw_olap.keyword_category
            // Brand: rb_kw_olap.brand_name
            // SKU: rb_kw_olap.keyword_search_product
            // ===========================================================================

            // DATES (special case, keep as is or from rb_kw_olap)
            if (filterType === 'dates' || filterType === 'days') {
                const results = await queryClickHouse(`
                    SELECT DISTINCT DATE as date
                    FROM rb_kw_olap
                    WHERE DATE IS NOT NULL
                    ORDER BY date DESC
                    LIMIT 30
                `);
                const options = results.map(r => dayjs(r.date).format('YYYY-MM-DD')).filter(Boolean);
                return { options };
            }

            // FORMATS (Category): from rb_kw_olap.keyword_category
            if (filterType === 'formats' || filterType === 'categories') {
                let formatWhere = "WHERE keyword_category IS NOT NULL AND keyword_category != ''";
                const channelCondition = await buildChannelCondition(channel, 'platform_name', platform);
                formatWhere += ` AND ${dateCondition}`;
                formatWhere += ` AND ${channelCondition}`;
                formatWhere += ` AND ${buildCHCondition(platform, 'platform_name')}`;
                formatWhere += ` AND ${buildCHCondition(city, 'location_name')}`;
                formatWhere += ` AND ${buildCHCondition(keywordType, 'keyword_type', { isKeywordType: true })}`;
                formatWhere += ` AND ${buildCHCondition(keyword, 'keyword')}`;
                formatWhere += ` AND ${buildCHCondition(sku, 'keyword_search_product', { noSplit: true })}`;
                formatWhere += ` AND ${buildCHCondition(brand, 'brand', { isBrand: true })}`;

                const results = await queryClickHouse(`
                        SELECT DISTINCT keyword_category as format
                        FROM rb_kw_olap
                        ${formatWhere}
                        ORDER BY format
                    `);
                const options = results.map(r => r.format).filter(Boolean);
                return { options };
            }

            // BRANDS: from rb_kw_olap.brand
            if (filterType === 'brands') {
                let brandWhere = "WHERE brand IS NOT NULL AND brand != ''";
                const channelCondition = await buildChannelCondition(channel, 'platform_name', platform);
                brandWhere += ` AND ${dateCondition}`;
                brandWhere += ` AND ${channelCondition}`;
                brandWhere += ` AND ${buildCHCondition(platform, 'platform_name')}`;
                brandWhere += ` AND ${buildCHCondition(city, 'location_name')}`;
                brandWhere += ` AND ${buildCHCondition(format, 'keyword_category', { isCategory: true })}`;
                brandWhere += ` AND ${buildCHCondition(keywordType, 'keyword_type', { isKeywordType: true })}`;
                brandWhere += ` AND ${buildCHCondition(keyword, 'keyword')}`;
                brandWhere += ` AND ${buildCHCondition(sku, 'keyword_search_product', { noSplit: true })}`;
                brandWhere += ` AND flag = 1`; // Only show our brands as requested

                const results = await queryClickHouse(`
                        SELECT DISTINCT brand as brand
                        FROM rb_kw_olap
                        ${brandWhere}
                        ORDER BY brand
                    `);
                const options = results.map(r => r.brand).filter(Boolean);
                console.log(`[DEBUG] brands filter options returned ${options.length} options:`, options);
                return { options };
            }

            // SKUs: from rb_kw_olap.keyword_search_product
            if (filterType === 'skus') {
                let skuWhere = "WHERE keyword_search_product IS NOT NULL AND keyword_search_product != ''";
                const channelCondition = await buildChannelCondition(channel, 'platform_name', platform);
                skuWhere += ` AND ${dateCondition}`;
                skuWhere += ` AND ${channelCondition}`;
                skuWhere += ` AND ${buildCHCondition(platform, 'platform_name')}`;
                skuWhere += ` AND ${buildCHCondition(city, 'location_name')}`;
                skuWhere += ` AND ${buildCHCondition(format, 'keyword_category', { isCategory: true })}`;
                skuWhere += ` AND ${buildCHCondition(keywordType, 'keyword_type', { isKeywordType: true })}`;
                skuWhere += ` AND ${buildCHCondition(brand, 'brand', { isBrand: true })}`;
                skuWhere += ` AND ${buildCHCondition(keyword, 'keyword')}`;
                if (ownBrandsOnly) skuWhere += ` AND flag = 1`;

                const results = await queryClickHouse(`
                        SELECT DISTINCT keyword_search_product as sku
                        FROM rb_kw_olap
                        ${skuWhere}
                        ORDER BY sku
                    `);
                const options = results.map(r => r.sku).filter(Boolean);
                return { options };
            }

            // CITIES: from rb_kw_olap.location_name
            if (filterType === 'cities') {
                let cityWhere = "WHERE location_name IS NOT NULL AND location_name != ''";
                const channelCondition = await buildChannelCondition(channel, 'platform_name', platform);
                cityWhere += ` AND ${dateCondition}`;
                cityWhere += ` AND ${channelCondition}`;
                cityWhere += ` AND ${buildCHCondition(platform, 'platform_name')}`;
                cityWhere += ` AND ${buildCHCondition(format, 'keyword_category', { isCategory: true })}`;
                cityWhere += ` AND ${buildCHCondition(keywordType, 'keyword_type', { isKeywordType: true })}`;
                cityWhere += ` AND ${buildCHCondition(keyword, 'keyword')}`;
                cityWhere += ` AND ${buildCHCondition(sku, 'keyword_search_product', { noSplit: true })}`;
                cityWhere += ` AND ${buildCHCondition(brand, 'brand', { isBrand: true })}`;

                const results = await queryClickHouse(`
                        SELECT DISTINCT location_name as city
                        FROM rb_kw_olap
                        ${cityWhere}
                        ORDER BY city
                    `);
                const options = results.map(r => r.city).filter(Boolean);
                return { options };
            }

            // Default fallbacks for other legacy types
            if (filterType === 'zones') {
                const results = await queryClickHouse(`SELECT DISTINCT region as zone FROM rb_location_darkstore WHERE region != '' ORDER BY zone`);
                return { options: results.map(r => r.zone).filter(Boolean) };
            }

            if (filterType === 'metroFlags') {
                const results = await queryClickHouse(`SELECT DISTINCT tier as metroFlag FROM rb_location_darkstore WHERE tier != '' ORDER BY metroFlag`);
                return { options: results.map(r => r.metroFlag).filter(Boolean) };
            }

            if (filterType === 'productName' || filterType === 'keywords') {
                let keywordWhere = "WHERE keyword IS NOT NULL AND keyword != ''";
                const channelCondition = await buildChannelCondition(channel, 'platform_name', platform);
                keywordWhere += ` AND ${dateCondition}`;
                keywordWhere += ` AND ${channelCondition}`;
                keywordWhere += ` AND ${buildCHCondition(platform, 'platform_name')}`;
                keywordWhere += ` AND ${buildCHCondition(city, 'location_name')}`;
                keywordWhere += ` AND ${buildCHCondition(format, 'keyword_category', { isCategory: true })}`;
                keywordWhere += ` AND ${buildCHCondition(brand, 'brand', { isBrand: true })}`;
                keywordWhere += ` AND ${buildCHCondition(keywordType, 'keyword_type', { isKeywordType: true })}`;
                keywordWhere += ` AND ${buildCHCondition(sku, 'keyword_search_product', { noSplit: true })}`;
                if (ownBrandsOnly) keywordWhere += ` AND flag = 1`;

                const results = await queryClickHouse(`
                        SELECT DISTINCT keyword
                        FROM rb_kw_olap
                        ${keywordWhere}
                        ORDER BY keyword
                        LIMIT 1000
                    `);
                return { options: results.map(r => r.keyword).filter(Boolean) };
            }

            // KEYWORD TYPES: from rb_kw_olap.keyword_type
            if (filterType === 'keywordTypes' || filterType === 'keywordType') {
                let typeWhere = "WHERE keyword_type IS NOT NULL AND keyword_type != ''";
                const channelCondition = await buildChannelCondition(channel, 'platform_name', platform);
                typeWhere += ` AND ${dateCondition}`;
                typeWhere += ` AND ${channelCondition}`;
                typeWhere += ` AND ${buildCHCondition(platform, 'platform_name')}`;
                typeWhere += ` AND ${buildCHCondition(city, 'location_name')}`;
                typeWhere += ` AND ${buildCHCondition(keyword, 'keyword')}`;
                typeWhere += ` AND ${buildCHCondition(sku, 'keyword_search_product', { noSplit: true })}`;
                typeWhere += ` AND ${buildCHCondition(format, 'keyword_category', { isCategory: true })}`;
                typeWhere += ` AND ${buildCHCondition(brand, 'brand', { isBrand: true })}`;
                if (ownBrandsOnly && filterType === 'keywordTypes') typeWhere += ` AND flag = 1`;

                const results = await queryClickHouse(`
                        SELECT DISTINCT keyword_type
                        FROM rb_kw_olap
                        ${typeWhere}
                        ORDER BY keyword_type
                    `);
                const options = results.map(r => r.keyword_type).filter(Boolean);
                return { options };
            }

            return { options: [] };
        } catch (error) {
            console.error('[VisibilityService] getVisibilityFilterOptions error:', error);
            throw error;
        }
    }

    /**
     * Get the latest available dates from rb_kw_olap table
     * Returns the date range of the latest month that has data
     */
    async getLatestAvailableDates(maxAllowedDate) {
        console.log('[VisibilityService] getLatestAvailableDates (ClickHouse) called, maxAllowedDate:', maxAllowedDate);
        const dbName = getCurrentDbName();
        const cacheKey = `visibility_latest_dates_db_${dbName}_${maxAllowedDate || 'all'}`;

        return await getCachedOrCompute(cacheKey, async () => {
            try {

                // Get the min and max date from rb_kw_olap table - ClickHouse
                const results = await queryClickHouse(`
                SELECT MIN(DATE) as minDate, MAX(DATE) as maxDate
                FROM rb_kw_olap
                WHERE DATE IS NOT NULL
            `);

                const minDate = results[0]?.minDate;
                const dbMaxDate = results[0]?.maxDate;

                if (!dbMaxDate || dbMaxDate === '0000-00-00' || dbMaxDate === '1970-01-01') {
                    console.log('[VisibilityService] No valid data found in rb_kw_olap table, returning current month');
                    // Fallback to current month if no data
                    const now = maxAllowedDate ? dayjs(maxAllowedDate) : dayjs();
                    return {
                        available: false,
                        minDate: undefined,
                        startDate: now.startOf('month').format('YYYY-MM-DD'),
                        endDate: now.format('YYYY-MM-DD'),
                        latestDate: now.format('YYYY-MM-DD'),
                        defaultStartDate: now.startOf('month').format('YYYY-MM-DD')
                    };
                }

                let latestDate = dayjs(dbMaxDate);
                if (maxAllowedDate && latestDate.isAfter(dayjs(maxAllowedDate))) {
                    latestDate = dayjs(maxAllowedDate);
                }
                const startOfMonth = latestDate.startOf('month');

                console.log('[VisibilityService] Found latest date (ClickHouse):', latestDate.format('YYYY-MM-DD'));

                return {
                    available: true,
                    minDate: minDate && minDate !== '0000-00-00' && minDate !== '1970-01-01' ? dayjs(minDate).format('YYYY-MM-DD') : undefined,
                    startDate: startOfMonth.format('YYYY-MM-DD'),
                    endDate: latestDate.format('YYYY-MM-DD'),
                    latestDate: latestDate.format('YYYY-MM-DD'),
                    defaultStartDate: startOfMonth.format('YYYY-MM-DD')
                };
            } catch (error) {
                console.error('[VisibilityService] Error getting latest available dates (ClickHouse):', error);
                // Fallback to current month on error
                const now = maxAllowedDate ? dayjs(maxAllowedDate) : dayjs();
                return {
                    available: false,
                    minDate: undefined,
                    startDate: now.startOf('month').format('YYYY-MM-DD'),
                    endDate: now.format('YYYY-MM-DD'),
                    latestDate: now.format('YYYY-MM-DD'),
                    defaultStartDate: now.startOf('month').format('YYYY-MM-DD'),
                    error: error.message
                };
            }
        }, CACHE_TTL.ONE_HOUR);
    }

    async getMaxPosition(filters = {}) {
        const { startDate = null, endDate = null, period = null, maxAllowedDate = null, platform = 'All', channel = 'All' } = filters || {};
        console.log('[VisibilityService] getMaxPosition (ClickHouse) called', { startDate, endDate, period, platform, channel });
        const dbName = getCurrentDbName();
        const cacheKey = generateCacheKey(`visibility_max_position_db_${dbName}`, { startDate, endDate, period, maxAllowedDate, platform, channel });

        return await getCachedOrCompute(cacheKey, async () => {
            try {
                const conds = [`POSITION IS NOT NULL`, `toInt32(POSITION) > 0`];
                const dateCondition = await resolveKwDateCondition({ startDate, endDate, period, maxAllowedDate });
                if (dateCondition !== '1=1') conds.push(dateCondition);
                const channelCondition = await buildChannelCondition(channel, 'platform_name', platform);
                if (channelCondition !== '1=1') conds.push(channelCondition);
                const platformCondition = buildCHCondition(platform, 'platform_name');
                if (platformCondition !== '1=1') conds.push(platformCondition);

                const results = await queryClickHouse(`
                    SELECT MAX(toInt32(POSITION)) as maxPos
                    FROM rb_kw_olap
                    WHERE ${conds.join(' AND ')}
                `);
                const maxPos = Number(results[0]?.maxPos) || 0;
                console.log('[VisibilityService] Found max position (ClickHouse):', maxPos);
                return { maxPos };
            } catch (error) {
                console.error('[VisibilityService] Error getting max position (ClickHouse):', error);
                return { maxPos: 0, error: error.message };
            }
        }, CACHE_TTL.SHORT);
    }

    /**
     * Get Visibility KPI Trends for chart display
     * Returns daily SOS trends for Overall, Sponsored, Organic, and Display metrics
     * @param {Object} filters - { platform, location, brand, startDate, endDate, period, timeStep }
     * @returns {Promise<{timeSeries: Array}>}
     */
    async getVisibilityKpiTrends(filters = {}) {
        console.log('[VisibilityService] getVisibilityKpiTrends called with filters:', filters);
        try {
            // Determine date range based on period or explicit dates
            let startDate, endDate;
            const period = filters.period || '1M';

            if (filters.startDate && filters.endDate) {
                startDate = dayjs(filters.startDate);
                endDate = dayjs(filters.endDate);
            } else {
                // Fetch the latest available date from ClickHouse
                const maxDateRes = await queryClickHouse(`
                        SELECT MAX(DATE) as maxDate
                        FROM rb_kw_olap
                        WHERE DATE IS NOT NULL
                    `);
                const maxDate = maxDateRes[0]?.maxDate;

                if (maxDate && maxDate !== '0000-00-00' && maxDate !== '1970-01-01') {
                    endDate = dayjs(maxDate);
                } else {
                    endDate = dayjs();
                }
                if (filters.maxAllowedDate && endDate.isAfter(dayjs(filters.maxAllowedDate))) {
                    endDate = dayjs(filters.maxAllowedDate);
                }

                const periodToDays = { '1M': 30, '3M': 90, '6M': 180, '1Y': 365 };
                const days = periodToDays[period] || 30;
                startDate = endDate.subtract(days, 'day');
            }

            const dateFrom = startDate.format('YYYY-MM-DD');
            const dateTo = endDate.format('YYYY-MM-DD');

            const platform = filters.platform || null;
            const location = filters.location || null;
            const brand = filters.brand || null;
            const categoryValue = filters.category || filters.format || null;

            const platformCondition = buildCHCondition(platform, 'platform_name');
            const channelCondition = await buildChannelCondition(filters.channel, 'platform_name', platform);
            const locationCondition = buildCHCondition(location, 'location_name');
            const keywordCondition = buildCHCondition(filters.keyword, 'keyword');
            const keywordTypeCondition = buildCHCondition(filters.keywordType, 'keyword_type');
            const formatCondition = buildCHCondition(categoryValue, 'keyword_category', { isCategory: true });
            const skuCondition = buildCHCondition(filters.sku, 'keyword_search_product', { noSplit: true });
            // const brandSOSCondition = buildCHCondition(brand, 'brand_name', { isBrand: true });
            const brandSOSCondition = buildCHCondition(filters.brand || 'All', 'brand', { isBrand: true }); // Dynamic SOS

            let rankCondition = '';
            if (filters.rank && filters.rank !== 'All') {
                const ranksArray = Array.isArray(filters.rank) ? filters.rank : [filters.rank];
                const maxRank = Math.max(...ranksArray.map(r => Number(String(r).replace(/\D/g, ''))));
                if (maxRank > 0) {
                    rankCondition = `AND POSITION <= ${maxRank} AND POSITION > 0`;
                }
            }

            // Determine aggregation based on timeStep
            let dateAggregation;
            let dateFormat;
            const timeStep = filters.timeStep || 'Daily';

            if (timeStep === 'Weekly') {
                dateAggregation = 'toStartOfWeek(DATE, 1)'; // 1 for Monday
                dateFormat = "DD MMM'YY";
            } else if (timeStep === 'Monthly') {
                dateAggregation = 'toStartOfMonth(DATE)';
                dateFormat = "MMM 'YY";
            } else {
                // Default to Daily
                dateAggregation = 'DATE';
                dateFormat = "DD MMM'YY";
            }

            // Aggregate by selected time step - ClickHouse
            const querySOS = `
                SELECT 
                    ${dateAggregation} as crawl_date,
                    ROUND(sumIf(toInt32(overall), ${brandSOSCondition}) * 100.0 / nullIf(sum(toInt32(overall)), 0), 2) AS overall_sos,
                    ROUND(sumIf(toInt32(spons), ${brandSOSCondition}) * 100.0 / nullIf(sum(toInt32(spons)), 0), 2) AS sponsored_sos,
                    ROUND(sumIf(toInt32(organic), ${brandSOSCondition}) * 100.0 / nullIf(sum(toInt32(organic)), 0), 2) AS organic_sos,
                    ROUND(sumIf(toInt32(spons), ${brandSOSCondition}) * 100.0 / nullIf(sum(toInt32(spons)), 0), 2) AS display_sos,
                    ROUND(avgIf(POSITION, ${brandSOSCondition} AND POSITION > 0), 1) AS search_rank
                FROM rb_kw_olap
                WHERE DATE BETWEEN '${dateFrom}' AND '${dateTo}'
                  AND ${platformCondition}
                  AND ${channelCondition}
                  AND ${locationCondition}
                  AND ${formatCondition}
                  AND ${keywordTypeCondition}
                  AND ${keywordCondition}
                  AND ${skuCondition}
                  ${rankCondition}
                GROUP BY crawl_date
                ORDER BY crawl_date ASC
            `;

            // Determine if we should query pdp and ms tables
            const isNotAll = (val) => {
                if (!val) return false;
                if (Array.isArray(val)) {
                    if (val.length === 0) return false;
                    return !val.some(v => String(v).toLowerCase() === 'all');
                }
                return String(val).toLowerCase() !== 'all';
            };
            const hasKeywordFilter = isNotAll(filters.keyword) || isNotAll(filters.keywordType);

            let queryOfftake = null;
            let queryCatShare = null;

            if (!hasKeywordFilter) {
                const pdpPlatformCondition = buildCHCondition(platform, 'Platform');
                const msPlatformCondition = buildCHCondition(platform, 'platform');

                const pdpLocationCondition = buildCHCondition(location, 'Location');
                const msLocationCondition = buildCHCondition(location, 'location');

                const pdpBrandCondition = buildCHCondition(brand, 'Brand');
                const msBrandCondition = buildCHCondition(brand, 'brand');

                const pdpSkuCondition = buildCHCondition(filters.sku, 'Product');
                const msSkuCondition = buildCHCondition(filters.sku, 'item_name');

                const pdpCategoryCondition = buildCHCondition(categoryValue, 'Category');
                const msCategoryCondition = buildCHCondition(categoryValue, 'category');

                queryOfftake = `
                        SELECT 
                            ${dateAggregation.replace(/DATE/g, 'toDate(DATE)')} as crawl_date,
                            SUM(toFloat64OrZero(toString(Sales))) as total_sales
                        FROM rb_pdp_olap
                        WHERE toDate(DATE) BETWEEN '${dateFrom}' AND '${dateTo}'
                          AND ${pdpPlatformCondition}
                          AND ${pdpLocationCondition}
                          AND ${pdpCategoryCondition}
                          AND ${pdpBrandCondition}
                          AND ${pdpSkuCondition}
                        GROUP BY crawl_date
                        ORDER BY crawl_date ASC
                    `;

                // For Category Share, we need brand sales / total category sales
                queryCatShare = `
                        SELECT 
                            ${dateAggregation.replace(/DATE/g, 'toDate(created_on)')} as crawl_date,
                            SUM(toFloat64OrZero(toString(sales))) as cat_total_sales,
                            SUM(If(${msBrandCondition}, toFloat64OrZero(toString(sales)), 0)) as brand_total_sales
                        FROM rb_ms_olap
                        WHERE toDate(created_on) BETWEEN '${dateFrom}' AND '${dateTo}'
                          AND ${msPlatformCondition}
                          AND ${msLocationCondition}
                          AND ${msCategoryCondition}
                          AND ${msSkuCondition}
                        GROUP BY crawl_date
                        ORDER BY crawl_date ASC
                    `;
            }

            // Execute queries in parallel
            const queries = [queryClickHouse(querySOS)];
            if (queryOfftake) queries.push(queryClickHouse(queryOfftake));
            if (queryCatShare) queries.push(queryClickHouse(queryCatShare));

            const [resultsSOS, resultsOfftake, resultsCatShare] = await Promise.all(queries);

            // Map results for easy lookup
            const offtakeMap = new Map();
            if (resultsOfftake) {
                resultsOfftake.forEach(row => {
                    const dateStr = dayjs(row.crawl_date).format(dateFormat);
                    offtakeMap.set(dateStr, parseFloat(row.total_sales || 0));
                });
            }

            const catShareMap = new Map();
            if (resultsCatShare) {
                resultsCatShare.forEach(row => {
                    const dateStr = dayjs(row.crawl_date).format(dateFormat);
                    const brandSales = parseFloat(row.brand_total_sales || 0);
                    const totalSales = parseFloat(row.cat_total_sales || 0);
                    const catShare = totalSales > 0 ? (brandSales / totalSales) * 100 : 0;
                    catShareMap.set(dateStr, parseFloat(catShare.toFixed(2)));
                });
            }

            // Format dates based on time step
            const timeSeries = resultsSOS.map(row => {
                const date = dayjs(row.crawl_date);
                const dateFormatted = date.format(dateFormat);

                return {
                    date: dateFormatted,
                    overall_sos: Number(row.overall_sos) || 0,
                    sponsored_sos: Number(row.sponsored_sos) || 0,
                    organic_sos: Number(row.organic_sos) || 0,
                    display_sos: Number(row.display_sos) || 0,
                    search_rank: row.search_rank !== null && !isNaN(row.search_rank) ? Number(row.search_rank) : null,
                    offtake: offtakeMap.get(dateFormatted) || null,
                    category_share: catShareMap.get(dateFormatted) || null
                };
            });

            console.log('[VisibilityService] Returning', timeSeries.length, 'trend data points');
            return { timeSeries };
        } catch (error) {
            console.error('[VisibilityService] Error getting visibility KPI trends:', error);
            return { timeSeries: [] };
        }
    }

    /**
     * Get Visibility Competition data for brand/SKU comparison
     * Returns SOS metrics with period-over-period delta for all brands and SKUs
     * @param {Object} filters - { platform, location, period }
     * @returns {Promise<{brands: Array, skus: Array}>}
     */
    async getVisibilityCompetition(filters = {}) {
        console.log('[VisibilityService] getVisibilityCompetition called with filters:', filters);
        try {
            // First, get the latest available date from ClickHouse
            const maxDateRes = await queryClickHouse(`
                SELECT MAX(DATE) as maxDate
                FROM rb_kw_olap
                WHERE DATE IS NOT NULL
            `);

            const maxDate = maxDateRes[0]?.maxDate;

            if (!maxDate || maxDate === '0000-00-00') {
                console.error('[VisibilityService] No data found in rb_kw_olap table');
                return { brands: [], skus: [] };
            }

            let latestDate = dayjs(maxDate);
            if (filters.maxAllowedDate && latestDate.isAfter(dayjs(filters.maxAllowedDate))) {
                latestDate = dayjs(filters.maxAllowedDate);
            }
            console.log('[VisibilityService] Using latest available date (ClickHouse):', latestDate.format('YYYY-MM-DD'));

            // Determine date ranges
            const period = filters.period || '1M';
            const periodToDays = { '1M': 30, '3M': 90, '6M': 180, '1Y': 365 };
            const days = periodToDays[period] || 30;

            const currentEnd = latestDate;
            const currentStart = currentEnd.subtract(days, 'day');

            let dateFrom = currentStart.format('YYYY-MM-DD');
            let dateTo = currentEnd.format('YYYY-MM-DD');

            // If specific start/end dates are passed, override period logic
            if (filters.startDate && filters.endDate) {
                dateFrom = dayjs(filters.startDate).format('YYYY-MM-DD');
                dateTo = dayjs(filters.endDate).format('YYYY-MM-DD');
            }

            const { prevStart: _prevS, prevEnd: _prevE } = getComparisonPeriodRange(filters, dateFrom, dateTo);
            const prevDateFrom = _prevS.format('YYYY-MM-DD');
            const prevDateTo = _prevE.format('YYYY-MM-DD');

            // Build conditions
            const platform = filters.platform || null;
            const location = filters.location || null;
            const categoryValue = filters.category || filters.format || null;
            const productName = filters.productName || filters.keyword || null;
            const brandFilter = filters.brand || null;

            const platformCondition = buildCHCondition(filters.platform, 'platform_name');
            const channelCondition = await buildChannelCondition(filters.channel, 'platform_name', platform);
            const locationCondition = buildCHCondition(filters.location, 'location_name');
            const formatCondition = buildCHCondition(filters.category || filters.format, 'keyword_category', { isCategory: true });
            const keywordCondition = buildCHCondition(filters.keyword, 'keyword');
            const keywordTypeCondition = buildCHCondition(filters.keywordType, 'keyword_type');
            const brandCondition = buildCHCondition(brandFilter, 'brand');
            const skuCondition = buildCHCondition(filters.sku, 'keyword_search_product', { noSplit: true });

            let rankCondition = '';
            if (filters.rank && filters.rank !== 'All') {
                const ranksArray = Array.isArray(filters.rank) ? filters.rank : [filters.rank];
                const maxRank = Math.max(...ranksArray.map(r => Number(String(r).replace(/\D/g, ''))));
                if (maxRank > 0) {
                    rankCondition = `AND POSITION <= ${maxRank} AND POSITION > 0`;
                }
            }

            // [FIX] Separate filters: volume filters should NOT include the specific brand filter
            // so that SOS is calculated against the total category volume.
            const volumeFilters = `
                AND ${platformCondition}
                AND ${channelCondition}
                AND ${locationCondition}
                AND ${formatCondition}
                AND ${keywordCondition}
                AND ${keywordTypeCondition}
                AND ${skuCondition}
                ${rankCondition}
            `;

            const allFilters = `
                ${volumeFilters}
                AND ${brandCondition}
            `;

            // 1. Get total volume for both periods (UNFILTERED by specific brand)
            const volumeQuery = `
                SELECT 
                    sumIf(toInt32(overall), DATE BETWEEN '${dateFrom}' AND '${dateTo}') as current_total_overall,
                    sumIf(toInt32(overall), DATE BETWEEN '${prevDateFrom}' AND '${prevDateTo}') as prev_total_overall,
                    sumIf(toInt32(spons), DATE BETWEEN '${dateFrom}' AND '${dateTo}') as current_total_spons,
                    sumIf(toInt32(spons), DATE BETWEEN '${prevDateFrom}' AND '${prevDateTo}') as prev_total_spons,
                    sumIf(toInt32(organic), DATE BETWEEN '${dateFrom}' AND '${dateTo}') as current_total_organic,
                    sumIf(toInt32(organic), DATE BETWEEN '${prevDateFrom}' AND '${prevDateTo}') as prev_total_organic
                FROM rb_kw_olap
                WHERE (DATE BETWEEN '${dateFrom}' AND '${dateTo}' OR DATE BETWEEN '${prevDateFrom}' AND '${prevDateTo}')
                ${volumeFilters}
            `;

            const volumeRes = await queryClickHouse(volumeQuery);
            const currV = {
                overall: Number(volumeRes[0]?.current_total_overall) || 1,
                spons: Number(volumeRes[0]?.current_total_spons) || 1,
                organic: Number(volumeRes[0]?.current_total_organic) || 1
            };
            const prevV = {
                overall: Number(volumeRes[0]?.prev_total_overall) || 1,
                spons: Number(volumeRes[0]?.prev_total_spons) || 1,
                organic: Number(volumeRes[0]?.prev_total_organic) || 1
            };

            console.log(`[VisibilityService] Competition Volume (ClickHouse) - Current: ${currV.overall}, Prev: ${prevV.overall}`);

            // 2. Query for brand-level competition
            const brandQuery = `
                SELECT 
                    brand as brand_name,
                    max(toInt32(flag)) as flag,
                    ROUND(sumIf(toInt32(overall), DATE BETWEEN '${dateFrom}' AND '${dateTo}') * 100.0 / ${currV.overall}, 2) AS current_overall_sos,
                    ROUND(sumIf(toInt32(spons), DATE BETWEEN '${dateFrom}' AND '${dateTo}') * 100.0 / ${currV.spons}, 2) AS current_sponsored_sos,
                    ROUND(sumIf(toInt32(organic), DATE BETWEEN '${dateFrom}' AND '${dateTo}') * 100.0 / ${currV.organic}, 2) AS current_organic_sos,
                    ROUND(sumIf(toInt32(overall), DATE BETWEEN '${prevDateFrom}' AND '${prevDateTo}') * 100.0 / ${prevV.overall}, 2) AS prev_overall_sos,
                    ROUND(sumIf(toInt32(spons), DATE BETWEEN '${prevDateFrom}' AND '${prevDateTo}') * 100.0 / ${prevV.spons}, 2) AS prev_sponsored_sos,
                    ROUND(sumIf(toInt32(organic), DATE BETWEEN '${prevDateFrom}' AND '${prevDateTo}') * 100.0 / ${prevV.organic}, 2) AS prev_organic_sos,
                    countIf(DATE BETWEEN '${dateFrom}' AND '${dateTo}') as impressions
                FROM rb_kw_olap
                WHERE (DATE BETWEEN '${dateFrom}' AND '${dateTo}' OR DATE BETWEEN '${prevDateFrom}' AND '${prevDateTo}')
                  ${allFilters}
                  AND brand IS NOT NULL AND brand != ''
                  AND lower(brand) != 'other'
                  ${rankCondition}
                GROUP BY brand
                ORDER BY current_overall_sos DESC, impressions DESC
                LIMIT 100
            `;

            // Get valid brand names from rca_sku_dim (comp_flag = 0)
            let validBrandNames = [];
            try {
                const validBrandsResult = await queryClickHouse(`
                    SELECT DISTINCT brand_name 
                    FROM rca_sku_dim 
                    WHERE toString(comp_flag) = '0' AND brand_name IS NOT NULL AND brand_name != ''
                `);
                validBrandNames = validBrandsResult.map(b => b.brand_name).filter(Boolean);
            } catch (e) {
                console.warn('[VisibilityService] Could not fetch valid brands from rca_sku_dim:', e.message);
            }
            const validBrandNamesLower = new Set(validBrandNames.map(b => (b || '').toLowerCase().trim()));

            const brandResults = await queryClickHouse(brandQuery);

            const brands = brandResults.map((b, idx) => {
                const brandCleanName = (b.brand_name || '').trim();
                const isOwnBrand = Boolean(Number(b.flag) === 1 || validBrandNamesLower.has(brandCleanName.toLowerCase()));
                return {
                    rank: idx + 1,
                    brand: brandCleanName,
                    brand_name: brandCleanName,
                    name: brandCleanName,
                    isOwnBrand,
                    is_my_brand: isOwnBrand,
                    overall_sos: {
                        value: Number(b.current_overall_sos) || 0,
                        delta: Number((Number(b.current_overall_sos) - Number(b.prev_overall_sos)).toFixed(2))
                    },
                    sponsored_sos: {
                        value: Number(b.current_sponsored_sos) || 0,
                        delta: Number((Number(b.current_sponsored_sos) - Number(b.prev_sponsored_sos)).toFixed(2))
                    },
                    organic_sos: {
                        value: Number(b.current_organic_sos) || 0,
                        delta: Number((Number(b.current_organic_sos) - Number(b.prev_organic_sos)).toFixed(2))
                    },
                    display_sos: { value: 0, delta: 0 }
                };
            });

            // 3. Query for SKU-level competition using rb_kw_olap
            const skuQuery = `
                SELECT 
                    keyword_search_product as sku_name,
                    brand as brand_name,
                    max(toInt32(flag)) as flag,
                    ROUND(sum(toInt32(overall)) * 100.0 / ${currV.overall}, 2) AS overall_sos,
                    ROUND(sum(toInt32(spons)) * 100.0 / ${currV.spons}, 2) AS sponsored_sos,
                    ROUND(sum(toInt32(organic)) * 100.0 / ${currV.organic}, 2) AS organic_sos,
                    count(*) as impressions
                FROM rb_kw_olap
                WHERE DATE BETWEEN '${dateFrom}' AND '${dateTo}'
                  ${allFilters}
                  AND keyword IS NOT NULL AND keyword != ''
                  AND lower(brand) != 'other'
                  ${rankCondition}
                GROUP BY sku_name, brand_name
                ORDER BY overall_sos DESC, impressions DESC
                LIMIT 50
            `;

            console.log(`[VisibilityService] ClickHouse SKU Competition Query: ${skuQuery}`);
            const skuResults = await queryClickHouse(skuQuery);

            const skus = skuResults.map(s => {
                const isOwn = Boolean(Number(s.flag) === 1 || validBrandNamesLower.has((s.brand_name || '').toLowerCase().trim()));
                return {
                    sku: s.sku_name,
                    name: s.sku_name,
                    brand: s.brand_name,
                    brand_name: s.brand_name,
                    isOwnBrand: isOwn,
                    is_my_brand: isOwn,
                    overall_sos: { value: Number(s.overall_sos) || 0, delta: 0 },
                    sponsored_sos: { value: Number(s.sponsored_sos) || 0, delta: 0 },
                    organic_sos: { value: Number(s.organic_sos) || 0, delta: 0 },
                    display_sos: { value: 0, delta: 0 }
                };
            });

            return {
                brands,
                topBrands: brands.slice(0, 10),
                ourBrands: validBrandNames,
                skus
            };
        } catch (error) {
            console.error('[VisibilityService] Error getting visibility competition (ClickHouse):', error);
            return { brands: [], skus: [] };
        }
    }

    /**
     * Get Brand Comparison Trends for chart display
     * Returns daily SOS trends for multiple selected brands for comparison
     * @param {Object} filters - { brands: string[], platform, location, period, startDate, endDate }
     * @returns {Promise<{brands: {[brandName]: {timeSeries: Array, color: string}}, days: string[]}>}
     */
    async getBrandComparisonTrends(filters = {}) {
        console.log('[VisibilityService] getBrandComparisonTrends called with filters:', filters);
        try {
            // Predefined colors for brand lines (up to 10 brands)
            const BRAND_COLORS = [
                '#3B82F6', // blue
                '#10B981', // emerald
                '#F59E0B', // amber
                '#EF4444', // red
                '#8B5CF6', // violet
                '#EC4899', // pink
                '#06B6D4', // cyan
                '#84CC16', // lime
                '#F97316', // orange
                '#6366F1', // indigo
            ];

            const dimension = filters.dimension || 'brand';
            let selectedItems = [];

            if (dimension === 'sku') {
                if (Array.isArray(filters.skus)) {
                    selectedItems = filters.skus;
                } else if (typeof filters.skus === 'string' && filters.skus.trim().startsWith('[')) {
                    try {
                        selectedItems = JSON.parse(filters.skus);
                    } catch (e) {
                        selectedItems = filters.skus.split(',');
                    }
                } else if (filters.skus && filters.skus !== 'All') {
                    selectedItems = [filters.skus];
                } else {
                    selectedItems = [];
                }

                if (selectedItems.length === 0 || (selectedItems.length === 1 && selectedItems[0] === 'All')) {
                    if (Array.isArray(filters.brands)) {
                        selectedItems = filters.brands;
                    } else if (typeof filters.brands === 'string' && filters.brands.trim().startsWith('[')) {
                        try {
                            selectedItems = JSON.parse(filters.brands);
                        } catch (e) {
                            selectedItems = filters.brands.split(',');
                        }
                    } else if (filters.brands && filters.brands !== 'All') {
                        selectedItems = [filters.brands];
                    } else {
                        selectedItems = [];
                    }
                }
            } else if (dimension === 'keyword') {
                if (Array.isArray(filters.keyword)) {
                    selectedItems = filters.keyword;
                } else if (typeof filters.keyword === 'string' && filters.keyword.trim().startsWith('[')) {
                    try {
                        selectedItems = JSON.parse(filters.keyword);
                    } catch (e) {
                        selectedItems = filters.keyword.split(',');
                    }
                } else if (filters.keyword && filters.keyword !== 'All') {
                    selectedItems = [filters.keyword];
                } else {
                    selectedItems = [];
                }
            } else {
                if (Array.isArray(filters.brands)) {
                    selectedItems = filters.brands;
                } else if (typeof filters.brands === 'string' && filters.brands.trim().startsWith('[')) {
                    try {
                        selectedItems = JSON.parse(filters.brands);
                    } catch (e) {
                        selectedItems = filters.brands.split(',');
                    }
                } else if (filters.brands && filters.brands !== 'All') {
                    selectedItems = [filters.brands];
                } else {
                    selectedItems = [];
                }
            }

            // [FIX] Remove 'Other' brand from comparison as requested
            selectedItems = selectedItems.filter(b => b && String(b).trim().toLowerCase() !== 'other');

            if (selectedItems.length === 0) {
                return { brands: {}, days: [] };
            }

            let dimColumn = 'brand';
            if (dimension === 'sku') dimColumn = 'keyword_search_product';
            else if (dimension === 'keyword') dimColumn = 'keyword';

            const platformCondition = buildCHCondition(filters.platform, 'platform_name');
            const channelCondition = await buildChannelCondition(filters.channel, 'platform_name', filters.platform);
            const locationCondition = buildCHCondition(filters.location, 'location_name');
            const formatCondition = buildCHCondition(filters.category || filters.format, 'keyword_category', { isCategory: true });
            const keywordCondition = buildCHCondition(filters.keyword, 'keyword');
            const keywordTypeCondition = buildCHCondition(filters.keywordType, 'keyword_type');

            // Specific conditions for the selected comparison items (the lines on the graph)
            const targetCondition = buildCHCondition(selectedItems, dimColumn, { noSplit: true });

            // Drawer filters that apply globally
            let drawerBrandCondition = '1=1';
            let drawerSkuCondition = '1=1';

            if (dimension === 'brand') {
                // When comparing brands, apply the drawer's SKU filter if present
                drawerSkuCondition = buildCHCondition(filters.skus, 'keyword_search_product', { noSplit: true });
            } else if (dimension === 'sku') {
                // When comparing SKUs, apply the drawer's brand filter if present
                drawerBrandCondition = buildCHCondition(filters.brands, 'brand');
            } else {
                drawerBrandCondition = buildCHCondition(filters.brands, 'brand');
                drawerSkuCondition = buildCHCondition(filters.skus, 'keyword_search_product', { noSplit: true });
            }

            let rankCondition = '';
            if (filters.rank && filters.rank !== 'All') {
                const ranksArray = Array.isArray(filters.rank) ? filters.rank : [filters.rank];
                const maxRank = Math.max(...ranksArray.map(r => Number(String(r).replace(/\D/g, ''))));
                if (maxRank > 0) {
                    rankCondition = `AND POSITION <= ${maxRank} AND POSITION > 0`;
                }
            }

            // Determine date range
            let startDate, endDate;
            const period = filters.period || '1M';

            if (filters.startDate && filters.endDate) {
                startDate = dayjs(filters.startDate);
                endDate = dayjs(filters.endDate);
            } else {
                // Fetch the latest available date from ClickHouse
                const maxDateRes = await queryClickHouse(`
                        SELECT MAX(DATE) as maxDate
                        FROM rb_kw_olap
                        WHERE DATE IS NOT NULL
                    `);
                const maxDate = maxDateRes[0]?.maxDate;

                if (maxDate && maxDate !== '0000-00-00' && maxDate !== '1970-01-01') {
                    endDate = dayjs(maxDate);
                } else {
                    endDate = dayjs();
                }
                if (filters.maxAllowedDate && endDate.isAfter(dayjs(filters.maxAllowedDate))) {
                    endDate = dayjs(filters.maxAllowedDate);
                }

                const periodToDays = { '1M': 30, '3M': 90, '6M': 180, '1Y': 365 };
                const days = periodToDays[period] || 30;
                startDate = endDate.subtract(days, 'day');
            }

            const dateFrom = startDate.format('YYYY-MM-DD');
            const dateTo = endDate.format('YYYY-MM-DD');

            // Determine aggregation based on timeStep
            let dateAggregation;
            let dateFormat;
            const timeStep = filters.timeStep || 'Daily';

            if (timeStep === 'Weekly') {
                dateAggregation = 'toStartOfWeek(DATE, 1)'; // 1 for Monday
                dateFormat = "DD MMM'YY";
            } else if (timeStep === 'Monthly') {
                dateAggregation = 'toStartOfMonth(DATE)';
                dateFormat = "MMM 'YY";
            } else {
                // Default to Daily
                dateAggregation = 'DATE';
                dateFormat = "DD MMM'YY";
            }


            // 1. Get total volume by date for denominator
            const volumeQuery = `
                SELECT 
                    ${dateAggregation} as crawl_date,
                    sum(toInt32(overall)) as total_overall,
                    sum(toInt32(spons)) as total_spons,
                    sum(toInt32(organic)) as total_organic
                FROM rb_kw_olap
                WHERE DATE BETWEEN '${dateFrom}' AND '${dateTo}'
                  AND ${platformCondition}
                  AND ${locationCondition}
                  AND ${formatCondition}
                  AND ${keywordCondition}
                  AND ${keywordTypeCondition}
                  AND ${channelCondition}
                  AND ${drawerSkuCondition}
                  ${rankCondition}
                GROUP BY crawl_date
                ORDER BY crawl_date ASC
            `;

            console.log('--- getBrandComparisonTrends Denominator Query ---');
            console.log(volumeQuery);

            const volumeResults = await queryClickHouse(volumeQuery);
            const volumeByDate = {};
            const allDays = [];
            volumeResults.forEach(row => {
                const date = dayjs(row.crawl_date);
                const dateStr = date.format(dateFormat);
                volumeByDate[dateStr] = {
                    overall: Number(row.total_overall) || 1,
                    spons: Number(row.total_spons) || 1,
                    organic: Number(row.total_organic) || 1
                };
                allDays.push(dateStr);
            });

            const isNotAll = (val) => {
                if (!val) return false;
                if (Array.isArray(val)) {
                    if (val.length === 0) return false;
                    return !val.some(v => isAllValue(v));
                }
                return !isAllValue(val);
            };
            const hasKeywordFilter = isNotAll(filters.keyword) || isNotAll(filters.keywordType) || dimension === 'keyword';

            const brandDataQuery = `
                SELECT 
                    ${dimColumn} as brand_name,
                    ${dateAggregation} as crawl_date,
                    sum(toInt32(overall)) as brand_volume,
                    sum(toInt32(spons)) as sponsored_volume,
                    sum(toInt32(organic)) as organic_volume,
                    sum(toInt32(spons)) as display_volume
                FROM rb_kw_olap
                WHERE DATE BETWEEN '${dateFrom}' AND '${dateTo}'
                  AND ${platformCondition}
                   AND ${locationCondition}
                   AND ${formatCondition}
                   AND ${keywordCondition}
                   AND ${targetCondition}
                   AND ${keywordTypeCondition}
                   AND ${channelCondition}
                   AND ${drawerBrandCondition}
                   AND ${drawerSkuCondition}
                   ${rankCondition}
                GROUP BY brand_name, crawl_date
                ORDER BY crawl_date ASC
            `;

            console.log('--- getBrandComparisonTrends Numerator Query ---');
            console.log(brandDataQuery);

            const brandResults = await queryClickHouse(brandDataQuery);

            let offtakeResults = [];
            let msResults = [];
            let msTotalResults = [];

            if (!hasKeywordFilter) {
                let pdpDimCol = dimension === 'sku' ? 'Product' : 'Brand';
                let msDimCol = dimension === 'sku' ? 'item_name' : 'brand';

                const pdpPlatformCondition = buildCHCondition(filters.platform, 'Platform');
                const msPlatformCondition = buildCHCondition(filters.platform, 'platform');
                const pdpLocationCondition = buildCHCondition(filters.location, 'Location');
                const msLocationCondition = buildCHCondition(filters.location, 'location');
                const pdpCategoryCondition = buildCHCondition(filters.category || filters.format, 'Category');
                const msCategoryCondition = buildCHCondition(filters.category || filters.format, 'category');
                const pdpBrandsCondition = buildCHCondition(selectedItems, pdpDimCol, { noSplit: true });
                const msBrandsCondition = buildCHCondition(selectedItems, msDimCol, { noSplit: true });

                const offtakeQuery = `
                        SELECT 
                            ${pdpDimCol} as brand_name,
                            ${dateAggregation.replace(/DATE/g, 'toDate(DATE)')} as crawl_date,
                            SUM(toFloat64OrZero(toString(Sales))) as total_sales
                        FROM rb_pdp_olap
                        WHERE toDate(DATE) BETWEEN '${dateFrom}' AND '${dateTo}'
                          AND ${pdpPlatformCondition}
                          AND ${pdpLocationCondition}
                          AND ${pdpCategoryCondition}
                          AND ${pdpBrandsCondition}
                        GROUP BY brand_name, crawl_date
                    `;

                const msBrandQuery = `
                        SELECT 
                            ${msDimCol} as brand_name,
                            ${dateAggregation.replace(/DATE/g, 'toDate(created_on)')} as crawl_date,
                            SUM(toFloat64OrZero(toString(sales))) as brand_total_sales
                        FROM rb_ms_olap
                        WHERE toDate(created_on) BETWEEN '${dateFrom}' AND '${dateTo}'
                          AND ${msPlatformCondition}
                          AND ${msLocationCondition}
                          AND ${msCategoryCondition}
                          AND ${msBrandsCondition}
                        GROUP BY brand_name, crawl_date
                    `;

                const msCatTotalQuery = `
                        SELECT 
                            ${dateAggregation.replace(/DATE/g, 'toDate(created_on)')} as crawl_date,
                            SUM(toFloat64OrZero(toString(sales))) as cat_total_sales
                        FROM rb_ms_olap
                        WHERE toDate(created_on) BETWEEN '${dateFrom}' AND '${dateTo}'
                          AND ${msPlatformCondition}
                          AND ${msLocationCondition}
                          AND ${msCategoryCondition}
                        GROUP BY crawl_date
                    `;

                try {
                    const [oRes, mRes, mtRes] = await Promise.all([
                        queryClickHouse(offtakeQuery).catch(e => { console.warn('offtakeQuery failed:', e.message); return []; }),
                        queryClickHouse(msBrandQuery).catch(e => { console.warn('msBrandQuery failed:', e.message); return []; }),
                        queryClickHouse(msCatTotalQuery).catch(e => { console.warn('msCatTotalQuery failed:', e.message); return []; })
                    ]);
                    offtakeResults = oRes || [];
                    msResults = mRes || [];
                    msTotalResults = mtRes || [];
                } catch (e) {
                    console.warn('[VisibilityService] Optional offtake/ms query error:', e.message);
                }
            }

            // Group results by brand (case-insensitive key mapping)
            const brandDataMap = {};
            brandResults.forEach(row => {
                const bKey = String(row.brand_name || '').toLowerCase().trim();
                if (!brandDataMap[bKey]) brandDataMap[bKey] = {};
                const date = dayjs(row.crawl_date);
                const dateStr = date.format(dateFormat);
                brandDataMap[bKey][dateStr] = {
                    brand_volume: Number(row.brand_volume) || 0,
                    sponsored_volume: Number(row.sponsored_volume) || 0,
                    organic_volume: Number(row.organic_volume) || 0,
                    display_volume: Number(row.display_volume) || 0
                };
            });

            const offtakeMap = {};
            if (offtakeResults) {
                offtakeResults.forEach(row => {
                    const bKey = String(row.brand_name || '').toLowerCase().trim();
                    if (!offtakeMap[bKey]) offtakeMap[bKey] = {};
                    const dateStr = dayjs(row.crawl_date).format(dateFormat);
                    offtakeMap[bKey][dateStr] = parseFloat(row.total_sales || 0);
                });
            }

            const catTotalMap = {};
            if (msTotalResults) {
                msTotalResults.forEach(row => {
                    const dateStr = dayjs(row.crawl_date).format(dateFormat);
                    catTotalMap[dateStr] = parseFloat(row.cat_total_sales || 0);
                });
            }

            const msMap = {};
            if (msResults) {
                msResults.forEach(row => {
                    const bKey = String(row.brand_name || '').toLowerCase().trim();
                    if (!msMap[bKey]) msMap[bKey] = {};
                    const dateStr = dayjs(row.crawl_date).format(dateFormat);
                    const brandSales = parseFloat(row.brand_total_sales || 0);
                    const totalSales = catTotalMap[dateStr] || 0;
                    const catShare = totalSales > 0 ? (brandSales / totalSales) * 100 : 0;
                    msMap[bKey][dateStr] = parseFloat(catShare.toFixed(2));
                });
            }

            const brandsResult = {};
            selectedItems.forEach((brandName, index) => {
                const bKey = String(brandName || '').toLowerCase().trim();
                const brandHistory = brandDataMap[bKey] || brandDataMap[brandName] || {};
                const offtakeHistory = offtakeMap[bKey] || offtakeMap[brandName] || {};
                const msHistory = msMap[bKey] || msMap[brandName] || {};

                const timeSeries = allDays.map(dateStr => {
                    const totalVol = volumeByDate[dateStr] || { overall: 1, spons: 1, organic: 1 };
                    const data = brandHistory[dateStr] || { brand_volume: 0, sponsored_volume: 0, organic_volume: 0, display_volume: 0 };
                    return {
                        date: dateStr,
                        overall_sos: Number(((data.brand_volume / totalVol.overall) * 100).toFixed(2)),
                        sponsored_sos: Number(((data.sponsored_volume / totalVol.spons) * 100).toFixed(2)),
                        organic_sos: Number(((data.organic_volume / totalVol.organic) * 100).toFixed(2)),
                        display_sos: Number(((data.display_volume / totalVol.spons) * 100).toFixed(2)),
                        offtake: offtakeHistory[dateStr] || null,
                        category_share: msHistory[dateStr] || null
                    };
                });

                brandsResult[brandName] = {
                    color: BRAND_COLORS[index % BRAND_COLORS.length],
                    timeSeries
                };
            });

            console.log('[VisibilityService] Returning trends for', Object.keys(brandsResult).length, 'brands');
            return {
                brands: brandsResult,
                days: allDays
            };
        } catch (error) {
            console.error('[VisibilityService] Error getting brand comparison trends (ClickHouse):', error);
            return { brands: {}, days: [] };
        }
    }

    /**
     * Get dynamic categories specifically for Visibility Analysis using keyword_category
     */
    async getVisibilityCategories(platform, startDate = null, endDate = null, period = null, maxAllowedDate = null) {
        try {
            let conds = [`keyword_category IS NOT NULL`, `keyword_category != ''`];
            const dateCondition = await resolveKwDateCondition({ startDate, endDate, period, maxAllowedDate });
            if (dateCondition !== '1=1') conds.push(dateCondition);

            const platformCond = buildCHCondition(platform, 'platform_name');
            if (platformCond !== '1=1') {
                conds.push(platformCond);
            }

            const query = `
                SELECT DISTINCT keyword_category as category 
                FROM rb_kw_olap 
                WHERE ${conds.join(' AND ')} 
                ORDER BY category ASC
            `;

            const results = await queryClickHouse(query);
            return results.map(r => r.category).filter(Boolean);
        } catch (error) {
            console.error('[VisibilityService] Error getting categories:', error);
            return ["Chocolates (Gifting)", "Chocolates (Non Gifting)", "GMFC"];
        }
    }

    /**
     * Get dynamic keywords specifically for Visibility Analysis
     */
    async getVisibilityKeywords(platform, category, brand, ownBrandsOnly = false, startDate = null, endDate = null, period = null, maxAllowedDate = null) {
        try {
            let conds = [`keyword IS NOT NULL`, `keyword != ''`];
            const dateCondition = await resolveKwDateCondition({ startDate, endDate, period, maxAllowedDate });
            if (dateCondition !== '1=1') conds.push(dateCondition);

            const platformCond = buildCHCondition(platform, 'platform_name');
            if (platformCond !== '1=1') conds.push(platformCond);

            const categoryCond = buildCHCondition(category, 'keyword_category', { isCategory: true });
            if (categoryCond !== '1=1') conds.push(categoryCond);

            if (brand && brand !== 'All') {
                const brandArr = Array.isArray(brand) ? brand : brand.split(',').map(b => b.trim()).filter(Boolean);
                conds.push(`brand IN (${brandArr.map(b => `'${escapeCH(b)}'`).join(',')})`);
            }
            if (ownBrandsOnly) {
                conds.push(`flag = 1`);
            }

            const query = `
                SELECT DISTINCT keyword 
                FROM rb_kw_olap 
                WHERE ${conds.join(' AND ')} 
                ORDER BY keyword ASC
            `;

            const results = await queryClickHouse(query);
            return results.map(k => k.keyword).filter(Boolean);
        } catch (error) {
            console.error('[VisibilityService] Error getting keywords:', error);
            return [];
        }
    }

    /**
     * Get dynamic keyword types specifically for Visibility Analysis
     * Fetches distinct keyword_type values from rb_kw_olap table
     */
    async getVisibilityKeywordTypes(platform, startDate = null, endDate = null, period = null, maxAllowedDate = null) {
        try {
            let conds = [`keyword_type IS NOT NULL`, `keyword_type != ''`];
            const dateCondition = await resolveKwDateCondition({ startDate, endDate, period, maxAllowedDate });
            if (dateCondition !== '1=1') conds.push(dateCondition);

            if (platform && platform !== 'All') {
                const platformArr = Array.isArray(platform) ? platform : platform.split(',').map(p => p.trim()).filter(Boolean);
                conds.push(`platform_name IN (${platformArr.map(p => `'${escapeCH(p)}'`).join(',')})`);
            }

            const query = `
                SELECT DISTINCT keyword_type 
                FROM rb_kw_olap 
                WHERE ${conds.join(' AND ')} 
                ORDER BY keyword_type ASC
            `;

            const results = await queryClickHouse(query);
            return results.map(k => k.keyword_type).filter(Boolean);
        } catch (error) {
            console.error('[VisibilityService] Error getting keyword types:', error);
            return [];
        }
    }

    /**
     * Get SKU-level Visibility Drilldown for a specific keyword
     */
    async getSkuDrilldown(filters) {
        const { keyword, platform, channel, keywordType, category, brand, ownBrandsOnly, rank } = filters;
        let { startDate, endDate } = filters;

        console.log(`[VisibilityService] getSkuDrilldown called for keyword: "${keyword}"`, { startDate, endDate, channel, rank });

        // If dates not provided, fetch latest available date from DB
        if (!startDate || !endDate) {
            const maxDateRes = await queryClickHouse(`SELECT MAX(DATE) as maxDate FROM rb_kw_olap WHERE DATE IS NOT NULL`);
            const maxDate = maxDateRes[0]?.maxDate;
            if (!maxDate || maxDate === '0000-00-00') return { skus: [] };
            startDate = startDate || maxDate;
            endDate = endDate || maxDate;
        }

        const platformCondition = buildCHCondition(platform, 'platform_name');
        const channelCondition = await buildChannelCondition(channel, 'platform_name', platform);
        const categoryValue = category;
        const categoryFilter = buildCHCondition(categoryValue, 'keyword_category', { isCategory: true });

        let rankCondition = '';
        if (rank && rank !== 'All') {
            const ranksArray = Array.isArray(rank) ? rank : [rank];
            const maxRank = Math.max(...ranksArray.map(r => Number(String(r).replace(/\D/g, ''))));
            if (!isNaN(maxRank) && maxRank > 0) {
                rankCondition = ` AND toInt32(POSITION) <= ${maxRank} AND toInt32(POSITION) > 0`;
            }
        }

        // First, get the total impressions for this keyword in the period to use as denominator
        // CRITICAL: Denominator MUST include all filters (Platform, Channel, Category, Rank) to match SOS logic
        const totalImpressionsQuery = `
            SELECT 
                sum(toInt32(overall)) as total_overall,
                sum(toInt32(spons)) as total_spons,
                sum(toInt32(organic)) as total_organic
            FROM rb_kw_olap
            WHERE lower(keyword) = lower({kw:String})
            AND DATE BETWEEN {sd:String} AND {ed:String}
            AND ${platformCondition}
            AND ${channelCondition}
            AND ${categoryFilter}
            ${rankCondition}
        `;
        const totalRes = await queryClickHouse(totalImpressionsQuery, { kw: keyword, sd: startDate, ed: endDate });
        const totalOverall = Number(totalRes[0]?.total_overall) || 0;
        const totalSpons = Number(totalRes[0]?.total_spons) || 0;
        const totalOrganic = Number(totalRes[0]?.total_organic) || 0;

        // If total is 0, we can't calculate SOS
        if (totalOverall === 0) return { skus: [] };

        let query = `
            SELECT 
                keyword_search_product AS skuName,
                brand AS brand,
                ROUND(sum(toInt32(overall)) * 100.0 / nullIf(${totalOverall}, 0), 2) AS overallSos,
                ROUND(sum(toInt32(spons)) * 100.0 / nullIf(${totalSpons}, 0), 2) AS paidSos,
                ROUND(sum(toInt32(organic)) * 100.0 / nullIf(${totalOrganic}, 0), 2) AS organicSos
            FROM rb_kw_olap
            WHERE lower(keyword) = lower({kw:String})
            AND DATE BETWEEN {sd:String} AND {ed:String}
            AND ${platformCondition}
            AND ${channelCondition}
            AND ${categoryFilter}
            ${rankCondition}
        `;


        if (ownBrandsOnly) {
            query += " AND flag = 1";
        }

        if (brand && brand !== 'All') {
            query += " AND lower(brand) = lower({brd:String})";
        }

        query += " GROUP BY skuName, brand ORDER BY overallSos DESC LIMIT 50";

        const params = { kw: keyword, sd: startDate, ed: endDate };
        if (brand && brand !== 'All') params.brd = brand;

        try {
            const skus = await queryClickHouse(query, params);
            console.log(`[VisibilityService] getSkuDrilldown returned ${skus.length} SKUs`);

            // Enrich SKUs with page_url and image_url from rb_sku_platform
            if (skus.length > 0) {
                try {
                    const esc = (s) => String(s).replace(/'/g, "''");
                    const pidList = skus.map(s => `'${esc(s.skuName)}'`).join(',');
                    const enrichQuery = `
                        SELECT lower(web_pid) as w_pid, any(web_pid) as orig_pid,
                               anyIf(image_url, image_url IS NOT NULL AND image_url != '') as img_url,
                               anyIf(page_url, page_url IS NOT NULL AND page_url != '') as page_url,
                               any(platform_name) as platform_name
                        FROM rb_sku_platform
                        WHERE lower(web_pid) IN (${pidList})
                        GROUP BY w_pid
                    `;
                    const enrichData = await queryClickHouse(enrichQuery);

                    const imgMap = {};
                    const urlMap = {};
                    enrichData.forEach(r => {
                        const key = String(r.w_pid).toLowerCase();
                        if (r.img_url) imgMap[key] = r.img_url;

                        // Priority 1: Pick exact page_url stored in rb_sku_platform DB table
                        let rawUrl = r.page_url && String(r.page_url).trim() !== '' ? String(r.page_url).trim() : null;

                        // Priority 2: Fallback to dynamic URL if missing in DB
                        if (!rawUrl && r.platform_name) {
                            const pidForUrl = r.orig_pid || r.w_pid;
                            rawUrl = buildDynamicSkuUrl(r.platform_name, pidForUrl);
                        }

                        if (rawUrl) {
                            if (!/^https?:\/\//i.test(rawUrl)) {
                                rawUrl = `https://${rawUrl}`;
                            }
                            urlMap[key] = rawUrl;
                        }
                    });

                    skus.forEach(s => {
                        const key = String(s.skuName).toLowerCase();
                        s.imageUrl = imgMap[key] || null;
                        s.page_url = urlMap[key] || null;
                    });
                } catch (enrichErr) {
                    console.error('[VisibilityService] Failed to enrich SKU drilldown with URLs:', enrichErr);
                }
            }

            return { skus };
        } catch (error) {
            console.error('[VisibilityService] Error getting SKU drilldown:', error);
            throw error;
        }
    }


    /**
     * Get City-level Visibility Drilldown for a specific SKU and keyword
     */
    async getCityDrilldown(filters) {
        const { keyword, sku, platform, channel, brand, rank } = filters;
        let { startDate, endDate } = filters;

        console.log(`[VisibilityService] getCityDrilldown called for SKU: "${sku}" at Keyword: "${keyword}"`, { startDate, endDate, channel, rank });

        // If dates not provided, fetch latest available date from DB
        if (!startDate || !endDate) {
            const maxDateRes = await queryClickHouse(`SELECT MAX(DATE) as maxDate FROM rb_kw_olap WHERE DATE IS NOT NULL`);
            const maxDate = maxDateRes[0]?.maxDate;
            if (!maxDate || maxDate === '0000-00-00') return { cities: [] };
            startDate = startDate || maxDate;
            endDate = endDate || maxDate;
        }

        const platformCondition = buildCHCondition(platform, 'platform_name', { isPlatform: true });
        const channelCondition = await buildChannelCondition(channel, 'platform_name', platform);

        let rankCondition = '';
        if (rank && rank !== 'All') {
            const ranksArray = Array.isArray(rank) ? rank : [rank];
            const maxRank = Math.max(...ranksArray.map(r => Number(String(r).replace(/\D/g, ''))));
            if (!isNaN(maxRank) && maxRank > 0) {
                rankCondition = ` AND toInt32(POSITION) <= ${maxRank} AND toInt32(POSITION) > 0`;
            }
        }

        // Shared platform detection helpers
        const isEcom = (plat) => {
            if (!plat || plat === 'All') return false;
            const plats = String(plat).split(',').map(p => p.trim().toLowerCase());
            return plats.some(p => ['amazon', 'flipkart'].includes(p));
        };
        const isQuickComm = (plat) => {
            if (!plat || plat === 'All') return false;
            const plats = String(plat).split(',').map(p => p.trim().toLowerCase());
            return plats.some(p => ['blinkit', 'zepto', 'instamart', 'swiggy instamart', 'swiggy'].includes(p));
        };

        const NATIONAL_LABELS = "'nation', 'national', 'all india', 'india', 'total', 'pan india'";
        let locationTypeFilter = "1=1";
        if (channel === 'Quick Commerce' || isQuickComm(platform)) {
            locationTypeFilter = `lower(location_name) NOT IN (${NATIONAL_LABELS})`;
        } else if (channel === 'Ecommerce' || isEcom(platform)) {
            locationTypeFilter = `lower(location_name) IN (${NATIONAL_LABELS})`;
        }

        let query = `
            SELECT 
                location_name AS city,
                COUNTIf(lower(keyword_search_product) = lower({sku:String})) AS num_overall,
                COUNTIf(lower(keyword_search_product) = lower({sku:String}) AND toInt32(spons) = 0) AS num_organic,
                COUNTIf(lower(keyword_search_product) = lower({sku:String}) AND toInt32(spons) = 1) AS num_spons,
                COUNT(*) AS den_overall,
                COUNTIf(toInt32(spons) = 0) AS den_organic,
                COUNTIf(toInt32(spons) = 1) AS den_spons,
                ROUND(num_overall * 100.0 / nullIf(den_overall, 0), 2) AS overallSos,
                ROUND(num_organic * 100.0 / nullIf(den_organic, 0), 2) AS organicSos,
                ROUND(num_spons * 100.0 / nullIf(den_spons, 0), 2) AS paidSos,
                ROUND(avgIf(toFloat64(POSITION), lower(keyword_search_product) = lower({sku:String}) AND toInt32(POSITION) > 0), 1) AS overallRank,
                ROUND(avgIf(toFloat64(POSITION), lower(keyword_search_product) = lower({sku:String}) AND toInt32(spons) = 1 AND toInt32(POSITION) > 0), 1) AS paidRank,
                ROUND(avgIf(toFloat64(POSITION), lower(keyword_search_product) = lower({sku:String}) AND toInt32(spons) = 0 AND toInt32(POSITION) > 0), 1) AS organicRank
            FROM rb_kw_olap
            WHERE DATE BETWEEN {sd:String} AND {ed:String}
            AND lower(keyword) = lower({kw:String})
            AND ${platformCondition}
            AND ${channelCondition}
            AND ${locationTypeFilter}
            ${rankCondition}
            GROUP BY city 
            HAVING den_overall > 0 
            ORDER BY overallSos DESC 
        `;

        const params = { sku: sku, kw: keyword, sd: startDate, ed: endDate };

        try {
            const fs = await import('fs');
            fs.appendFileSync('debug_drilldown.log', `\n[${new Date().toISOString()}] CITY DRILLDOWN Query: ${query}\nParams: ${JSON.stringify(params)}\n`);

            const cities = await queryClickHouse(query, params);

            fs.appendFileSync('debug_drilldown.log', `Result Count: ${cities.length}\n`);
            if (cities.length > 0) {
                fs.appendFileSync('debug_drilldown.log', `First Row: ${JSON.stringify(cities[0])}\n`);
            }

            console.log(`[VisibilityService] getCityDrilldown returned ${cities.length} cities`);
            return { cities };
        } catch (error) {
            console.error('[VisibilityService] Error getting City drilldown:', error);
            throw error;
        }
    }


    /**
     * Get SOS Gainers & Drainers — Brand → Keyword → Location hierarchy
     * Brand SOS: sum(brand_impressions) * 100 / (SELECT sum(all_impressions))  [user's exact pattern]
     * Keyword SOS: sumIf(col, brand='X') * 100 / sum(col)  grouped by keyword
     * Location SOS: sumIf(col, brand='X') * 100 / sum(col)  grouped by location
     * Classifies by delta sign: positive change = gainer, negative change = drainer
     */
    async getSOSGainersAndDrainers(filters) {
        console.log('[VisibilityService] getSOSGainersAndDrainers called with filters:', filters);
        try {
            let { startDate, endDate, platform, brand, location, keyword, keywordType, category, channel } = filters;

            // If dates not provided, fetch latest available date from DB
            if (!startDate || !endDate) {
                const maxDateRes = await queryClickHouse(`SELECT MAX(DATE) as maxDate FROM rb_kw_olap WHERE DATE IS NOT NULL`);
                const maxDate = maxDateRes[0]?.maxDate;
                if (!maxDate || maxDate === '0000-00-00') return { gain: [], drain: [] };
                endDate = endDate || maxDate;
                startDate = startDate || maxDate;
            }

            // Compute previous period: use compare dates if provided, else exact same dates of previous month
            const { prevStart: _pS, prevEnd: _pE } = getComparisonPeriodRange(filters, startDate, endDate);
            const prevStart = _pS.format('YYYY-MM-DD');
            const prevEnd = _pE.format('YYYY-MM-DD');

            // Build filter conditions — same helpers as calculateAllSOS
            const platformCond = buildCHCondition(platform, 'platform_name');
            const channelCond = await buildChannelCondition(channel, 'platform_name', platform);
            const locationCond = buildCHCondition(location, 'location_name');
            const keywordCond = buildCHCondition(keyword, 'keyword');
            const keywordTypeCond = buildCHCondition(processKeywordType(keywordType), 'keyword_type');
            const categoryCond = buildCHCondition(category, 'keyword_category', { isCategory: true });

            let rankCondition = '';
            if (filters.rank && filters.rank !== 'All') {
                const ranksArray = Array.isArray(filters.rank) ? filters.rank : [filters.rank];
                const maxRank = Math.max(...ranksArray.map(r => Number(String(r).replace(/\D/g, ''))));
                if (!isNaN(maxRank) && maxRank > 0) {
                    rankCondition = ` AND POSITION <= ${maxRank} AND POSITION > 0`;
                }
            }

            const globalFilterClause = `
                    AND ${platformCond}
                    AND ${channelCond}
                    AND ${locationCond}
                    AND ${categoryCond}
                    ${rankCondition}
                `;

            const filterClause = `
                    ${globalFilterClause}
                    AND ${keywordCond}
                    AND ${keywordTypeCond}
                `;

            // ── Step 1: Brand-level SOS — grouped by brand AND platform ──
            const brandQuery = `
                    SELECT 
                        brand,
                        lower(brand) AS brand_key,
                        lower(platform_name) AS platform, 
                        'current' AS period,
                        sum(toInt32(overall)) as b_overall,
                        sum(toInt32(organic)) as b_organic,
                        sum(toInt32(spons)) as b_sponsored,
                        SUM(b_overall) OVER(PARTITION BY lower(platform_name)) as p_overall,
                        SUM(b_organic) OVER(PARTITION BY lower(platform_name)) as p_organic,
                        SUM(b_sponsored) OVER(PARTITION BY lower(platform_name)) as p_sponsored,
                        ROUND(b_overall * 100.0 / nullIf(p_overall, 0), 2) AS overall_sos,
                        ROUND(b_organic * 100.0 / nullIf(p_organic, 0), 2) AS organic_sos,
                        ROUND(b_sponsored * 100.0 / nullIf(p_sponsored, 0), 2) AS paid_sos
                    FROM rb_kw_olap
                    WHERE DATE BETWEEN '${startDate}' AND '${endDate}' ${filterClause}
                    GROUP BY brand, brand_key, platform

                    UNION ALL

                    SELECT 
                        brand,
                        lower(brand) AS brand_key,
                        lower(platform_name) AS platform, 
                        'previous' AS period,
                        sum(toInt32(overall)) as b_overall,
                        sum(toInt32(organic)) as b_organic,
                        sum(toInt32(spons)) as b_sponsored,
                        SUM(b_overall) OVER(PARTITION BY lower(platform_name)) as p_overall,
                        SUM(b_organic) OVER(PARTITION BY lower(platform_name)) as p_organic,
                        SUM(b_sponsored) OVER(PARTITION BY lower(platform_name)) as p_sponsored,
                        ROUND(b_overall * 100.0 / nullIf(p_overall, 0), 2) AS overall_sos,
                        ROUND(b_organic * 100.0 / nullIf(p_organic, 0), 2) AS organic_sos,
                        ROUND(b_sponsored * 100.0 / nullIf(p_sponsored, 0), 2) AS paid_sos
                    FROM rb_kw_olap
                    WHERE DATE BETWEEN '${prevStart}' AND '${prevEnd}' ${filterClause}
                    GROUP BY brand, brand_key, platform
                `;
            const brandRows = await queryClickHouse(brandQuery);

            // Build brand map: { "brand||platform": { brand, platform, current: {...}, previous: {...} } }
            const brandMap = {};
            for (const row of brandRows) {
                const b = row.brand;
                const p = row.platform;
                if (!b || b.trim().toLowerCase() === 'other' || !p) continue;

                const key = `${b.toLowerCase()}||${p.toLowerCase()}`;
                if (!brandMap[key]) brandMap[key] = { brand: b, platform: p };
                brandMap[key][row.period] = {
                    overall: Number(row.overall_sos) || 0,
                    organic: Number(row.organic_sos) || 0,
                    paid: Number(row.paid_sos) || 0,
                };
            }

            // ── Step 2: Get keyword-level SOS per brand+platform for classification ──
            const allBrandKeys = Object.keys(brandMap);
            if (allBrandKeys.length === 0) return { gain: [], drain: [] };

            const brandListSQL = [...new Set(allBrandKeys.map(k => brandMap[k].brand.toLowerCase()))].map(b => `'${escapeCH(b)}'`).join(',');

            // Query A: Raw impression counts per (brand, keyword, platform)
            const brandKwCountsQuery = `
                    SELECT brand, lower(brand) AS brand_key, keyword AS kw, lower(platform_name) AS platform, 'current' AS period,
                        sum(toInt32(overall)) AS cnt_overall,
                        sum(toInt32(organic)) AS cnt_organic,
                        sum(toInt32(spons)) AS cnt_spons
                    FROM rb_kw_olap
                    WHERE DATE BETWEEN '${startDate}' AND '${endDate}' ${filterClause}
                      AND lower(brand) IN (${brandListSQL})
                    GROUP BY brand, brand_key, kw, platform
                    HAVING cnt_overall > 0

                    UNION ALL

                    SELECT brand, lower(brand) AS brand_key, keyword AS kw, lower(platform_name) AS platform, 'previous' AS period,
                        sum(toInt32(overall)) AS cnt_overall,
                        sum(toInt32(organic)) AS cnt_organic,
                        sum(toInt32(spons)) AS cnt_spons
                    FROM rb_kw_olap
                    WHERE DATE BETWEEN '${prevStart}' AND '${prevEnd}' ${filterClause}
                      AND lower(brand) IN (${brandListSQL})
                    GROUP BY brand, brand_key, kw, platform
                    HAVING cnt_overall > 0
                `;

            // Query B: Total impression counts per (keyword, platform)
            const kwTotalsQuery = `
                    SELECT keyword AS kw, lower(platform_name) AS platform, 'current' AS period,
                        sum(toInt32(overall)) AS total_overall,
                        sum(toInt32(organic)) AS total_organic,
                        sum(toInt32(spons)) AS total_spons
                    FROM rb_kw_olap
                    WHERE DATE BETWEEN '${startDate}' AND '${endDate}' ${filterClause}
                    GROUP BY kw, platform
                    HAVING total_overall > 0

                    UNION ALL

                    SELECT keyword AS kw, lower(platform_name) AS platform, 'previous' AS period,
                        sum(toInt32(overall)) AS total_overall,
                        sum(toInt32(organic)) AS total_organic,
                        sum(toInt32(spons)) AS total_spons
                    FROM rb_kw_olap
                    WHERE DATE BETWEEN '${prevStart}' AND '${prevEnd}' ${filterClause}
                    GROUP BY kw, platform
                    HAVING total_overall > 0
                `;
            const [brandKwRows, kwTotalRows] = await Promise.all([
                queryClickHouse(brandKwCountsQuery),
                queryClickHouse(kwTotalsQuery)
            ]);

            // Build keyword totals map: { "keyword||platform||period": { overall, organic, spons } }
            const kwTotals = {};
            for (const row of kwTotalRows) {
                const key = `${String(row.kw).toLowerCase()}||${String(row.platform).toLowerCase()}||${row.period}`;
                kwTotals[key] = {
                    overall: Number(row.total_overall) || 1,
                    organic: Number(row.total_organic) || 1,
                    spons: Number(row.total_spons) || 1,
                };
            }

            // Build keyword map with SOS
            const kwMap = {};
            for (const row of brandKwRows) {
                if (!row.brand || !row.kw || !row.platform) continue;
                const key = `${String(row.brand).toLowerCase()}||${String(row.platform).toLowerCase()}||${String(row.kw).toLowerCase()}`;
                const totKey = `${String(row.kw).toLowerCase()}||${String(row.platform).toLowerCase()}||${row.period}`;
                const tot = kwTotals[totKey] || { overall: 1, organic: 1, spons: 1 };

                if (!kwMap[key]) kwMap[key] = { brand: row.brand, platform: row.platform, kw: row.kw };
                kwMap[key][row.period] = {
                    overall: Number(((Number(row.cnt_overall) / tot.overall) * 100).toFixed(2)),
                    organic: Number(((Number(row.cnt_organic) / tot.organic) * 100).toFixed(2)),
                    paid: Number(((Number(row.cnt_spons) / tot.spons) * 100).toFixed(2)),
                };
            }

            // Compute keyword-level deltas and classify
            const kwList = Object.values(kwMap).map(item => {
                const curr = item.current || { overall: 0, organic: 0, paid: 0 };
                const prev = item.previous || { overall: 0, organic: 0, paid: 0 };
                return {
                    brand: item.brand,
                    platform: item.platform,
                    kw: item.kw,
                    overall: curr.overall,
                    organic: curr.organic,
                    paid: curr.paid,
                    dO: Number((curr.overall - prev.overall).toFixed(2)),
                    dOr: Number((curr.organic - prev.organic).toFixed(2)),
                    dP: Number((curr.paid - prev.paid).toFixed(2)),
                };
            });

            // Split keywords into gainers and drainers by their own delta
            const kwGainers = kwList.filter(k => k.dO > 0).sort((a, b) => b.dO - a.dO);
            const kwDrainers = kwList.filter(k => k.dO < 0).sort((a, b) => a.dO - b.dO);

            // Group keywords by brand+platform and build hierarchy
            const groupByBrand = (keywords) => {
                const grouped = {};
                for (const kw of keywords) {
                    const key = `${String(kw.brand).toLowerCase()}||${String(kw.platform).toLowerCase()}`;
                    if (!grouped[key]) grouped[key] = [];
                    grouped[key].push(kw);
                }
                // Build brand-level entries with aggregated SOS from brandMap
                return Object.entries(grouped).map(([key, kws]) => {
                    const bPeriods = brandMap[key] || {};
                    const curr = bPeriods.current || { overall: 0, organic: 0, paid: 0 };
                    const prev = bPeriods.previous || { overall: 0, organic: 0, paid: 0 };
                    return {
                        brand: bPeriods.brand || kws[0].brand,
                        platform: bPeriods.platform || kws[0].platform,
                        overall: curr.overall,
                        organic: curr.organic,
                        paid: curr.paid,
                        dOverall: Number((curr.overall - prev.overall).toFixed(2)),
                        dOrganic: Number((curr.organic - prev.organic).toFixed(2)),
                        dPaid: Number((curr.paid - prev.paid).toFixed(2)),
                        keywords: kws.slice(0, 10), // top 10 keywords
                    };
                });
            };

            // Filter gainer brands to those with positive overall delta, sorted by largest gain first
            let gainerBrands = groupByBrand(kwGainers).filter(b => b.dOverall > 0);
            gainerBrands.sort((a, b) => b.dOverall - a.dOverall);

            // Filter drainer brands to those with negative overall delta, sorted by largest loss first (most negative)
            let drainerBrands = groupByBrand(kwDrainers).filter(b => b.dOverall < 0);
            drainerBrands.sort((a, b) => a.dOverall - b.dOverall);

            // Limit to top 5 brands
            gainerBrands = gainerBrands.slice(0, 5);
            drainerBrands = drainerBrands.slice(0, 5);

            // ── Step 3: Location drill-down for each keyword ──
            const enrichBrandKws = async (brandItem, isGainer) => {
                const escapedBrand = escapeCH(brandItem.brand);
                const escapedPlatform = escapeCH(brandItem.platform);

                const keywords = await Promise.all(
                    brandItem.keywords.map(async (kwItem) => {
                        const escapedKw = escapeCH(kwItem.kw);

                        const locQuery = `
                                SELECT location_name AS loc, 'current' AS period,
                                    ROUND(sumIf(toInt32(overall), brand = '${escapedBrand}') * 100.0 /
                                        nullIf(sum(toInt32(overall)), 0), 2) AS overall_sos,
                                    ROUND(sumIf(toInt32(organic), brand = '${escapedBrand}') * 100.0 /
                                        nullIf(sum(toInt32(organic)), 0), 2) AS organic_sos,
                                    ROUND(sumIf(toInt32(spons), brand = '${escapedBrand}') * 100.0 /
                                        nullIf(sum(toInt32(spons)), 0), 2) AS paid_sos
                                FROM rb_kw_olap
                                WHERE keyword = '${escapedKw}'
                                  AND platform_name = '${escapedPlatform}'
                                  AND DATE BETWEEN '${startDate}' AND '${endDate}' ${filterClause.replace(`AND platform_name = '${escapedPlatform}'`, "").replace(/AND\s+IN\s+\([^)]+\)/g, "")}
                                GROUP BY location_name
                                HAVING sumIf(toInt32(overall), brand = '${escapedBrand}') > 0

                                UNION ALL

                                SELECT location_name AS loc, 'previous' AS period,
                                    ROUND(sumIf(toInt32(overall), brand = '${escapedBrand}') * 100.0 /
                                        nullIf(sum(toInt32(overall)), 0), 2) AS overall_sos,
                                    ROUND(sumIf(toInt32(organic), brand = '${escapedBrand}') * 100.0 /
                                        nullIf(sum(toInt32(organic)), 0), 2) AS organic_sos,
                                    ROUND(sumIf(toInt32(spons), brand = '${escapedBrand}') * 100.0 /
                                        nullIf(sum(toInt32(spons)), 0), 2) AS paid_sos
                                FROM rb_kw_olap
                                WHERE keyword = '${escapedKw}'
                                  AND platform_name = '${escapedPlatform}'
                                  AND DATE BETWEEN '${prevStart}' AND '${prevEnd}' ${filterClause.replace(`AND platform_name = '${escapedPlatform}'`, "").replace(/AND\s+IN\s+\([^)]+\)/g, "")}
                                GROUP BY location_name
                                HAVING sumIf(toInt32(overall), brand = '${escapedBrand}') > 0
                            `;

                        const locRows = await queryClickHouse(locQuery);
                        const locMap = {};
                        for (const row of locRows) {
                            const l = row.loc;
                            if (!l) continue;
                            if (!locMap[l]) locMap[l] = {};
                            locMap[l][row.period] = {
                                overall: Number(row.overall_sos) || 0,
                                organic: Number(row.organic_sos) || 0,
                                paid: Number(row.paid_sos) || 0,
                            };
                        }

                        const allLocations = Object.entries(locMap).map(([loc, periods]) => {
                            const curr = periods.current || { overall: 0, organic: 0, paid: 0 };
                            const prev = periods.previous || { overall: 0, organic: 0, paid: 0 };
                            return {
                                loc,
                                overall: curr.overall,
                                organic: curr.organic,
                                paid: curr.paid,
                                dO: Number((curr.overall - prev.overall).toFixed(2)),
                                dOr: Number((curr.organic - prev.organic).toFixed(2)),
                                dP: Number((curr.paid - prev.paid).toFixed(2)),
                            };
                        });

                        // Filter and sort locations matching keyword direction
                        const locations = isGainer
                            ? allLocations.filter(l => l.dO > 0).sort((a, b) => b.dO - a.dO).slice(0, 5)
                            : allLocations.filter(l => l.dO < 0).sort((a, b) => a.dO - b.dO).slice(0, 5);

                        return { ...kwItem, locations };
                    })
                );

                return { ...brandItem, keywords };
            };

            const [gain, drain] = await Promise.all([
                Promise.all(gainerBrands.map(b => enrichBrandKws(b, true))),
                Promise.all(drainerBrands.map(b => enrichBrandKws(b, false))),
            ]);

            console.log(`[VisibilityService] getSOSGainersAndDrainers returned ${gain.length} gainers, ${drain.length} drainers`);
            return { gain, drain };
        } catch (error) {
            console.error('[VisibilityService] Error in getSOSGainersAndDrainers:', error);
            return { gain: [], drain: [] };
        }
    }

    /**
     * Get Search Terms Performance (Top Search Terms segment with Keyword/SKU modes)
     * Queries rb_kw_olap for SOS metrics by keyword or SKU
     */
    async getSearchTermsPerformance(filters = {}) {
        console.log('[VisibilityService] getSearchTermsPerformance called');
        try {
            const {
                viewMode = 'keyword',
                platform = 'All',
                brand = 'All',
                location = 'All',
                keywordType = 'All',
                keywordTypeFilter = 'All',
                keyword = 'All',
                ownBrandsOnly = false,
                startDate,
                endDate,
                category = 'All',
                channel = 'All',
                sku = 'All'
            } = filters;

            const dateFrom = startDate ? dayjs(startDate).format('YYYY-MM-DD') : dayjs().subtract(30, 'day').format('YYYY-MM-DD');
            const dateTo = endDate ? dayjs(endDate).format('YYYY-MM-DD') : dayjs().format('YYYY-MM-DD');

            // Conditions
            const platformCondition = buildCHCondition(platform, 'platform_name');
            const channelCondition = await buildChannelCondition(channel, 'platform_name', platform);
            const brandCondition = buildCHCondition(brand, 'brand');
            const locationCondition = buildCHCondition(location, 'location_name');
            const globalKeywordTypeCondition = buildCHCondition(processKeywordType(keywordType), 'keyword_type');
            const localKeywordTypeCondition = buildCHCondition(processKeywordType(keywordTypeFilter), 'keyword_type');
            const categoryCondition = buildCHCondition(category, 'keyword_category', { isCategory: true });
            const keywordCondition = buildCHCondition(keyword, 'keyword');
            const skuCondition = buildCHCondition(sku, 'keyword_search_product', { noSplit: true });
            const ownBrandsCondition = ownBrandsOnly ? 'AND toInt32(flag) = 1' : 'AND 1=1';

            let rankCondition = '';
            if (filters.rank && filters.rank !== 'All') {
                const ranksArray = Array.isArray(filters.rank) ? filters.rank : [filters.rank];
                const maxRank = Math.max(...ranksArray.map(r => Number(String(r).replace(/\D/g, ''))));
                if (!isNaN(maxRank) && maxRank > 0) {
                    rankCondition = ` AND toInt32(POSITION) <= ${maxRank} AND toInt32(POSITION) > 0`;
                }
            }

             const dimColumn = viewMode === 'keyword' ? 'keyword' : (viewMode === 'brand' ? 'brand_name_th' : 'keyword_search_product');
            // Use own brand names from rb_pdp_olap (Comp_flag=0) instead of flag=1
            const ownBrandSubquery = ownSearchBrands;
            const numeratorCondition = (sku && sku !== 'All')
                ? `lowerUTF8(t1.keyword_search_product) = lowerUTF8('${escapeCH(sku)}')`
                : ((brand && brand !== 'All') || viewMode === 'brand' || viewMode === 'sku') ? '1=1' : `lower(t1.brand) IN (${ownBrandSubquery})`;

            const targetDb = filters.dbName || getCurrentDbName();
            let kwTable = 'rb_kw_olap';
            let hasWeightedImp = false;
            if (viewMode === 'keyword') {
                ({ kwTable, hasWeightedImp } = await resolveKwTableForSov(dateFrom, dateTo, {
                    dbName: targetDb,
                    extraConditions: [
                        platformCondition,
                        channelCondition,
                        locationCondition,
                        categoryCondition,
                        globalKeywordTypeCondition,
                        localKeywordTypeCondition,
                        keywordCondition,
                        skuCondition,
                        brandCondition,
                        ownBrandsCondition,
                        rankCondition,
                    ],
                }));
            }

            const weightedView = viewMode === 'keyword' && isMaricoDb(targetDb) && isAllValue(sku);
            const sovTable = weightedView && kwTable === 'rb_kw_olap_sow';
            if (sovTable) {
                kwTable = 'rb_kw_olap';
                hasWeightedImp = false;
            }

            const runSearchTermsQueries = async (activeTable, activeWeightedImp) => {
                const colsRes = await queryClickHouse(`SELECT name FROM system.columns WHERE database = '${targetDb}' AND table = '${activeTable}'`);
                const colNames = colsRes.map((c) => c.name);
                const hasVolSearch = colNames.includes('volume_search');
                const hasVolDist = colNames.includes('volume_search_distribution');
                const hasSearchVolPct = colNames.includes('search_volume_percentage');

                let searchVolumeSelect = '0';
                if (hasVolSearch) {
                    if (location && location !== 'All' && hasVolDist) {
                        searchVolumeSelect = `ROUND(coalesce(nullIf(AVG(toFloat64OrZero(toString(volume_search_distribution))), 0), nullIf(AVG(toFloat64OrZero(toString(volume_search))), 0), 0), 0)`;
                    } else {
                        searchVolumeSelect = `ROUND(any(toFloat64OrZero(toString(volume_search))), 0)`;
                    }
                } else if (hasSearchVolPct) {
                    searchVolumeSelect = `ROUND(AVG(toFloat64OrZero(toString(search_volume_percentage))), 2)`;
                }

                // Calculate total landscape volume for relative share (ignoring local segment filters)
                const landscapeVolQuery = `
                        SELECT sum(toInt32(overall)) as total_vol
                        FROM ${activeTable}
                        WHERE DATE BETWEEN '${dateFrom}' AND '${dateTo}'
                          AND ${platformCondition}
                          AND ${channelCondition}
                          AND ${locationCondition}
                          AND ${categoryCondition}
                          AND ${brandCondition}
                          AND ${globalKeywordTypeCondition}
                          AND ${skuCondition}
                          ${ownBrandsCondition}
                          ${rankCondition}
                          AND ${dimColumn} IS NOT NULL AND ${dimColumn} != ''
                    `;
                const landscapeRes = await queryClickHouse(landscapeVolQuery);
                const totalLandscapeVol = Number(landscapeRes[0]?.total_vol) || 0;

                // For SKU mode, use platform-level denominator (PARTITION BY platform_name pattern)
                // so that SOS = SKU's row count / total rows on that platform.
                // For keyword/brand modes, keep per-keyword denominator which is correct.
                // Build outer WHERE conditions for SKU mode (applied AFTER denominator is computed)
                const skuOuterFilters = [];
                if (ownBrandsOnly) skuOuterFilters.push('is_own_sku = 1');
                if (sku && sku !== 'All') {
                    skuOuterFilters.push(`lowerUTF8(keyword_search_product) = lowerUTF8('${escapeCH(sku)}')`);
                }
                const skuOuterWhere = skuOuterFilters.length > 0 ? `WHERE ${skuOuterFilters.join(' AND ')}` : '';

                const mainQuery = viewMode === 'sku' ? `
                        WITH product_counts AS (
                            SELECT
                                platform_name,
                                keyword_search_product,
                                any(web_pid) as web_pid,
                                arrayElement(arrayFilter(x -> lowerUTF8(x) NOT IN ('other', 'others', ''), topK(5)(brand)), 1) as brand_name,
                                COUNT(*) AS product_rows,
                                COUNTIf(toInt32(spons) = 1) AS ad_rows,
                                COUNTIf(toInt32(spons) = 0) AS organic_rows,
                                count(*) as impressions,
                                ${searchVolumeSelect} as search_volume,
                                COUNT(DISTINCT IF(toInt32(POSITION) > 0 AND toInt32(POSITION) <= 5, DATE, NULL)) as top_5_days,
                                COUNT(DISTINCT IF(toInt32(POSITION) > 0 AND toInt32(POSITION) <= 10, DATE, NULL)) as top_10_days,
                                COUNT(DISTINCT IF(toInt32(POSITION) > 0 AND toInt32(POSITION) <= 20, DATE, NULL)) as top_20_days,
                                arrayElement(topKIf(1)(toInt32(POSITION), toInt32(spons) = 1), 1) AS ad_position,
                                arrayElement(topKIf(1)(toInt32(POSITION), toInt32(organic) = 1), 1) AS organic_position,
                                max(toInt32(flag)) as is_own_sku
                            FROM rb_kw_olap
                            WHERE ${skuSearchWhere}
                            GROUP BY platform_name, keyword_search_product
                        )
                        SELECT
                            keyword_search_product as name,
                            any(brand_name) as brand_name,
                            any(web_pid) as web_pid,
                            sum(product_rows) as num_overall,
                            any(total_visible_rows) as den_overall,
                            ROUND(sum(product_rows) * 100.0 / nullIf(any(total_visible_rows), 0), 2) AS overall_sos,
                            
                            sum(organic_rows) as num_organic,
                            any(total_organic_rows) as den_organic,
                            ROUND(sum(organic_rows) * 100.0 / nullIf(any(total_organic_rows), 0), 2) AS organic_sos,
                            
                            sum(ad_rows) as num_spons,
                            any(total_ad_rows) as den_spons,
                            ROUND(sum(ad_rows) * 100.0 / nullIf(any(total_ad_rows), 0), 2) AS paid_sos,
                            
                            sum(impressions) as impressions,
                            any(search_volume) as search_volume,
                            max(top_5_days) as top_5_days,
                            max(top_10_days) as top_10_days,
                            max(top_20_days) as top_20_days,
                            ROUND(sum(product_rows) * 100.0 / nullIf(${totalLandscapeVol}, 0), 2) as max_vol_share,
                            arrayElement(topK(1)(ad_position), 1) as ad_position,
                            arrayElement(topK(1)(organic_position), 1) as organic_position
                        FROM (
                            SELECT
                                *,
                                SUM(product_rows) OVER (PARTITION BY platform_name) AS total_visible_rows,
                                SUM(ad_rows) OVER (PARTITION BY platform_name) AS total_ad_rows,
                                SUM(organic_rows) OVER (PARTITION BY platform_name) AS total_organic_rows
                            FROM product_counts
                        )
                        ${skuOuterWhere}
                        GROUP BY keyword_search_product
                        ORDER BY impressions DESC
                    ` : viewMode === 'brand' ? `
                        WITH brand_counts AS (
                            SELECT
                                platform_name,
                                brand_name_th,
                                SUM(overall) AS brand_overall,
                                SUM(spons) AS brand_sponsored,
                                SUM(organic) AS brand_organic,
                                count(*) as impressions,
                                ${searchVolumeSelect} as search_volume,
                                COUNT(DISTINCT IF(toInt32(POSITION) > 0 AND toInt32(POSITION) <= 5, DATE, NULL)) as top_5_days,
                                COUNT(DISTINCT IF(toInt32(POSITION) > 0 AND toInt32(POSITION) <= 10, DATE, NULL)) as top_10_days,
                                COUNT(DISTINCT IF(toInt32(POSITION) > 0 AND toInt32(POSITION) <= 20, DATE, NULL)) as top_20_days,
                                arrayElement(topKIf(1)(toInt32(POSITION), toInt32(spons) = 1), 1) AS ad_position,
                                arrayElement(topKIf(1)(toInt32(POSITION), toInt32(organic) = 1), 1) AS organic_position
                            FROM rb_kw_olap
                            WHERE DATE BETWEEN '${dateFrom}' AND '${dateTo}'
                              AND ${platformCondition}
                              AND ${channelCondition}
                              AND ${locationCondition}
                              AND ${categoryCondition}
                              AND ${globalKeywordTypeCondition}
                              AND ${localKeywordTypeCondition}
                              AND ${keywordCondition}
                              AND ${brandCondition}
                              ${rankCondition}
                              ${ownBrandsCondition}
                              AND brand_name_th IS NOT NULL AND brand_name_th != ''
                            GROUP BY platform_name, brand_name_th
                        )
                        SELECT
                            brand_name_th as name,
                            brand_name_th as brand_name,
                            '' as web_pid,
                            sum(brand_overall) as num_overall,
                            any(total_visible_rows) as den_overall,
                            ROUND(sum(brand_overall) * 100.0 / nullIf(any(total_visible_rows), 0), 2) AS overall_sos,
                            
                            sum(brand_organic) as num_organic,
                            any(total_organic_rows) as den_organic,
                            ROUND(sum(brand_organic) * 100.0 / nullIf(any(total_organic_rows), 0), 2) AS organic_sos,
                            
                            sum(brand_sponsored) as num_spons,
                            any(total_ad_rows) as den_spons,
                            ROUND(sum(brand_sponsored) * 100.0 / nullIf(any(total_ad_rows), 0), 2) AS paid_sos,
                            
                            sum(impressions) as impressions,
                            any(search_volume) as search_volume,
                            max(top_5_days) as top_5_days,
                            max(top_10_days) as top_10_days,
                            max(top_20_days) as top_20_days,
                            ROUND(sum(brand_overall) * 100.0 / nullIf(${totalLandscapeVol}, 0), 2) as max_vol_share,
                            arrayElement(topK(1)(ad_position), 1) as ad_position,
                            arrayElement(topK(1)(organic_position), 1) as organic_position
                        FROM (
                            SELECT
                                *,
                                SUM(brand_overall) OVER (PARTITION BY platform_name) AS total_visible_rows,
                                SUM(brand_sponsored) OVER (PARTITION BY platform_name) AS total_ad_rows,
                                SUM(brand_organic) OVER (PARTITION BY platform_name) AS total_organic_rows
                            FROM brand_counts
                        )
                        GROUP BY brand_name_th
                        ORDER BY impressions DESC
                    ` : `
                        SELECT 
                            name,
                            any(brand_name) as brand_name,
                            any(web_pid) as web_pid,
                            sum(num_keyword) as num_overall,
                            sum(den_keyword) as den_overall,
                            ROUND(num_overall * 100.0 / nullIf(den_overall, 0), 2) AS overall_sos,
                            
                            ${activeWeightedImp ? `
                            sum(num_sov_keyword) as num_sov,
                            sum(den_sov_keyword) as den_sov,
                            ROUND(coalesce(num_sov, 0) * 100.0 / nullIf(den_sov, 0), 2) AS overall_sov,

                            sum(num_ad_sov_keyword) as num_ad_sov,
                            sum(den_ad_sov_keyword) as den_ad_sov,
                            ROUND(coalesce(num_ad_sov, 0) * 100.0 / nullIf(den_ad_sov, 0), 2) AS ad_sov,

                            sum(num_organic_sov_keyword) as num_organic_sov,
                            sum(den_organic_sov_keyword) as den_organic_sov,
                            ROUND(coalesce(num_organic_sov, 0) * 100.0 / nullIf(den_organic_sov, 0), 2) AS organic_sov,
                            ` : `
                            null as overall_sov,
                            null as ad_sov,
                            null as organic_sov,
                            `}

                            sum(num_organic_keyword) as num_organic,
                            sum(den_organic_keyword) as den_organic,
                            ROUND(num_organic * 100.0 / nullIf(den_organic, 0), 2) AS organic_sos,
                            
                            sum(num_spons_keyword) as num_spons,
                            sum(den_spons_keyword) as den_spons,
                            ROUND(num_spons * 100.0 / nullIf(den_spons, 0), 2) AS paid_sos,
                            
                            sum(impressions_keyword) as impressions,
                            any(search_volume) as search_volume,
                            max(top_5_days) as top_5_days,
                            max(top_10_days) as top_10_days,
                            max(top_20_days) as top_20_days,
                            ROUND(sum(num_keyword) * 100.0 / nullIf(${totalLandscapeVol}, 0), 2) as max_vol_share,
                            arrayElement(topK(1)(ad_position_keyword), 1) as ad_position,
                            arrayElement(topK(1)(organic_position_keyword), 1) as organic_position
                        FROM (
                            SELECT 
                                t1.${dimColumn} as name,
                                t1.keyword as keyword,
                                any(t1.web_pid) as web_pid,
                                arrayElement(arrayFilter(x -> lowerUTF8(x) NOT IN ('other', 'others', ''), topK(5)(t1.brand)), 1) as brand_name,
                                COUNTIf(${numeratorCondition}) as num_keyword,
                                any(t2.total_overall) as den_keyword,
                                
                                COUNTIf((${numeratorCondition}) AND toInt32(t1.spons) = 0) as num_organic_keyword,
                                any(t2.total_organic) as den_organic_keyword,
                                
                                COUNTIf((${numeratorCondition}) AND toInt32(t1.spons) = 1) as num_spons_keyword,
                                any(t2.total_spons) as den_spons_keyword,
                                
                                ${activeWeightedImp ? `
                                COALESCE(SUMIf(toFloat64OrZero(toString(t1.weighted_impressions)), ${numeratorCondition}), 0) as num_sov_keyword,
                                any(t2.total_sov) as den_sov_keyword,

                                COALESCE(SUMIf(toFloat64OrZero(toString(t1.weighted_impressions)), (${numeratorCondition}) AND toInt32(t1.spons) = 1), 0) as num_ad_sov_keyword,
                                any(t2.total_ad_sov) as den_ad_sov_keyword,

                                COALESCE(SUMIf(toFloat64OrZero(toString(t1.weighted_impressions)), (${numeratorCondition}) AND toInt32(t1.spons) = 0), 0) as num_organic_sov_keyword,
                                any(t2.total_organic_sov) as den_organic_sov_keyword,
                                ` : ''}

                                count(*) as impressions_keyword,
                                ${searchVolumeSelect.replace(/volume_search_distribution/g, 't1.volume_search_distribution').replace(/volume_search/g, 't1.volume_search').replace(/search_volume_percentage/g, 't1.search_volume_percentage')} as search_volume,
                                COUNT(DISTINCT IF((${numeratorCondition}) AND toInt32(t1.POSITION) > 0 AND toInt32(t1.POSITION) <= 5, t1.DATE, NULL)) as top_5_days,
                                COUNT(DISTINCT IF((${numeratorCondition}) AND toInt32(t1.POSITION) > 0 AND toInt32(t1.POSITION) <= 10, t1.DATE, NULL)) as top_10_days,
                                COUNT(DISTINCT IF((${numeratorCondition}) AND toInt32(t1.POSITION) > 0 AND toInt32(t1.POSITION) <= 20, t1.DATE, NULL)) as top_20_days,
                                arrayElement(topKIf(1)(toInt32(t1.POSITION), toInt32(t1.spons) = 1 AND ${numeratorCondition}), 1) AS ad_position_keyword,
                                arrayElement(topKIf(1)(toInt32(t1.POSITION), toInt32(t1.organic) = 1 AND ${numeratorCondition}), 1) AS organic_position_keyword
                            FROM ${activeTable} t1
                            LEFT JOIN (
                                SELECT keyword, 
                                       COUNT(*) as total_overall,
                                       COUNTIf(toInt32(spons) = 0) as total_organic,
                                       COUNTIf(toInt32(spons) = 1) as total_spons
                                       ${activeWeightedImp ? `
                                       , SUM(toFloat64OrZero(toString(weighted_impressions))) as total_sov
                                       , SUMIf(toFloat64OrZero(toString(weighted_impressions)), toInt32(spons) = 1) as total_ad_sov
                                       , SUMIf(toFloat64OrZero(toString(weighted_impressions)), toInt32(spons) = 0) as total_organic_sov
                                       ` : ''}
                                FROM ${activeTable}
                                WHERE DATE BETWEEN '${dateFrom}' AND '${dateTo}'
                                  AND ${platformCondition}
                                  AND ${channelCondition}
                                  AND ${locationCondition}
                                  AND ${categoryCondition}
                                  AND ${globalKeywordTypeCondition}
                                  AND ${localKeywordTypeCondition}
                                  ${rankCondition}
                                GROUP BY keyword
                            ) t2 ON t1.keyword = t2.keyword
                            WHERE t1.DATE BETWEEN '${dateFrom}' AND '${dateTo}'
                              AND ${platformCondition.replace(/platform_name/g, 't1.platform_name')}
                              AND ${channelCondition.replace(/platform_name/g, 't1.platform_name')}
                              AND ${locationCondition.replace(/location_name/g, 't1.location_name')}
                              AND ${categoryCondition.replace(/keyword_category/g, 't1.keyword_category')}
                              AND ${globalKeywordTypeCondition.replace(/keyword_type/g, 't1.keyword_type')}
                              AND ${localKeywordTypeCondition.replace(/keyword_type/g, 't1.keyword_type')}
                              AND ${keywordCondition.replace(/keyword/g, 't1.keyword')}
                              AND ${skuCondition.replace(/keyword_search_product/g, 't1.keyword_search_product')}
                              AND ${brandCondition.replace(/brand/g, 't1.brand')}
                              ${ownBrandsCondition.replace(/flag/g, 't1.flag')}
                              ${rankCondition.replace(/POSITION/g, 't1.POSITION')}
                              AND t1.${dimColumn} IS NOT NULL AND t1.${dimColumn} != ''
                            GROUP BY name, keyword
                        )
                        GROUP BY name
                        ORDER BY impressions DESC
                    `;

                console.log('[VisibilityService] getSearchTermsPerformance query:', mainQuery.replace(/\s+/g, ' '));
                const queryResults = await queryClickHouse(mainQuery);
                console.log('[VisibilityService] getSearchTermsPerformance results count:', queryResults.length);
                return { results: queryResults, hasVolSearch, hasVolDist, hasSearchVolPct };
            };

            const skuSearchWhere = `DATE BETWEEN '${dateFrom}' AND '${dateTo}'
                          AND ${platformCondition}
                          AND ${channelCondition}
                          AND ${locationCondition}
                          AND ${categoryCondition}
                          AND ${globalKeywordTypeCondition}
                          AND ${localKeywordTypeCondition}
                          AND ${keywordCondition}
                          ${rankCondition}
                          AND keyword_search_product IS NOT NULL AND keyword_search_product != ''`;

            let { results, hasVolSearch, hasVolDist, hasSearchVolPct } = await runSearchTermsQueries(kwTable, hasWeightedImp);
            if (viewMode === 'keyword' && kwTable !== 'rb_kw_olap' && results.length === 0) {
                console.log(`[VisibilityService] ${kwTable} returned 0 rows for ${dateFrom} to ${dateTo}, falling back to rb_kw_olap`);
                kwTable = 'rb_kw_olap';
                hasWeightedImp = await tableHasWeightedImpressions(targetDb, 'rb_kw_olap');
                ({ results, hasVolSearch, hasVolDist, hasSearchVolPct } = await runSearchTermsQueries(kwTable, hasWeightedImp));
            }

            // Group by name if keyword view (since keywords can have multiple brands)
            // We want the leading brand (one with highest impressions for that keyword)
            const itemsMap = {};
            results.forEach(row => {
                itemsMap[row.name] = {
                    name: row.name,
                    leadingBrand: row.brand_name || 'Other',
                    web_pid: row.web_pid,
                    overallSOS: Number(row.overall_sos) || 0,
                    overallSOV: row.overall_sov != null ? Number(row.overall_sov) : null,
                    adSOV: row.ad_sov != null ? Number(row.ad_sov) : null,
                    organicSOV: row.organic_sov != null ? Number(row.organic_sov) : null,
                    organicSOS: Number(row.organic_sos) || 0,
                    paidSOS: Number(row.paid_sos) || 0,
                    volShare: Number(row.max_vol_share) || 0,
                    searchVolume: Number(row.search_volume) || 0,
                    top5Days: Number(row.top_5_days) || 0,
                    top10Days: Number(row.top_10_days) || 0,
                    top20Days: Number(row.top_20_days) || 0,
                    impressions: Number(row.impressions),
                    adPosition: Number(row.ad_position) || null,
                    organicPosition: Number(row.organic_position) || null,
                    imageUrl: null,
                    offtakeShare: null,
                    sales: 0
                };
            });

            // Fetch SKU images, page_url from rb_sku_platform and calculate Offtake Share from rb_pdp_olap
            if (viewMode === 'sku') {
                if (filters.includeWeightedMetrics && ownBrandsOnly && results.length) {
                    try {
                        const metrics = await getKeywordSkuWeightedMetrics({ skuSearchWhere, dateFrom, dateTo, location, brand });
                        for (const row of metrics) {
                            const item = itemsMap[row.name];
                            if (!item) continue;
                            const values = { weightedOsa: row.weighted_osa, weightedDiscount: row.weighted_discount };
                            if (Number(row.is_total)) Object.assign(item, values);
                            else {
                                item.weightedByCity ??= Object.create(null);
                                item.weightedByCity[row.city] = values;
                            }
                        }
                    } catch (error) {
                        console.error('[VisibilityService] Failed to load weighted SKU metrics:', error);
                    }
                }
                const webPids = Object.values(itemsMap).map(i => i.web_pid).filter(Boolean);
                if (webPids.length > 0) {
                    try {
                        const imgQuery = `
                                SELECT lower(web_pid) as w_pid, any(web_pid) as orig_pid,
                                       anyIf(image_url, image_url IS NOT NULL AND image_url != '') as img,
                                       anyIf(page_url, page_url IS NOT NULL AND page_url != '') as page_url,
                                       any(platform_name) as platform_name
                                FROM rb_sku_platform
                                WHERE lower(web_pid) IN (${webPids.map(id => `'${escapeCH(String(id).toLowerCase())}'`).join(',')})
                                GROUP BY w_pid
                            `;
                        const imgData = await queryClickHouse(imgQuery);
                        const imgMap = new Map();
                        const urlMap = new Map();
                        imgData.forEach(row => {
                            const key = String(row.w_pid).toLowerCase();
                            imgMap.set(key, row.img);

                            // Priority 1: Pick exact page_url stored in rb_sku_platform DB table
                            let rawUrl = row.page_url && String(row.page_url).trim() !== '' ? String(row.page_url).trim() : null;

                            // Priority 2: Fallback to dynamic URL if missing in DB
                            if (!rawUrl && row.platform_name) {
                                const pidForUrl = row.orig_pid || row.w_pid;
                                rawUrl = buildDynamicSkuUrl(row.platform_name, pidForUrl);
                            }

                            if (rawUrl) {
                                if (!/^https?:\/\//i.test(rawUrl)) {
                                    rawUrl = `https://${rawUrl}`;
                                }
                                urlMap.set(key, rawUrl);
                            }
                        });

                        Object.values(itemsMap).forEach(item => {
                            if (item.web_pid) {
                                const key = String(item.web_pid).toLowerCase();
                                const imgUrl = imgMap.has(key)
                                    ? (String(imgMap.get(key)).split(',')[0].trim() || null)
                                    : null;
                                item.imageUrl = imgUrl;
                                item.page_url = urlMap.get(key) || null;
                            }
                        });
                        console.log(`[VisibilityService] Fetched ${imgData.length} SKU images/urls from rb_sku_platform using web_pid`);
                    } catch (imgError) {
                        console.error('[VisibilityService] Failed to fetch SKU images from rb_sku_platform:', imgError);
                    }
                }

                // Calculate Offtake Share based on Sales in rb_pdp_olap (matching OSA % detail view logic)
                try {
                    const pdpPlatformCondition = buildCHCondition(platform, 'Platform');
                    const pdpLocationCondition = buildCHCondition(location, 'Location');
                    const pdpCategoryCondition = buildCHCondition(category, 'Category', { isCategory: true });
                    const pdpBrandCondition = buildCHCondition(brand, 'Brand');

                    const salesQuery = `
                        SELECT 
                            lower(Web_Pid) as w_pid,
                            lowerUTF8(Product) as prod_name,
                            SUM(ifNull(toFloat64OrZero(toString(Sales)), 0)) as sku_sales
                        FROM rb_pdp_olap
                        WHERE toDate(DATE) BETWEEN '${dateFrom}' AND '${dateTo}'
                          AND ${pdpPlatformCondition}
                          AND ${pdpLocationCondition}
                          AND ${pdpCategoryCondition}
                          AND ${pdpBrandCondition}
                          AND toInt32(Comp_flag) = 0
                        GROUP BY w_pid, prod_name
                    `;
                    const salesData = await queryClickHouse(salesQuery);

                    // Total sales across all own SKUs under current filters (matching OSA % detail view calculation)
                    const totalBrandSales = salesData.reduce((sum, row) => sum + (Number(row.sku_sales) || 0), 0);

                    const salesByWebPid = new Map();
                    const salesByProdName = new Map();

                    salesData.forEach(row => {
                        const s = Number(row.sku_sales) || 0;
                        if (row.w_pid) {
                            const pKey = String(row.w_pid).trim().toLowerCase();
                            salesByWebPid.set(pKey, (salesByWebPid.get(pKey) || 0) + s);
                        }
                        if (row.prod_name) {
                            const nKey = String(row.prod_name).trim().toLowerCase();
                            salesByProdName.set(nKey, (salesByProdName.get(nKey) || 0) + s);
                        }
                    });

                    Object.values(itemsMap).forEach(item => {
                        const pidKey = item.web_pid ? String(item.web_pid).trim().toLowerCase() : null;
                        const nameKey = item.name ? String(item.name).trim().toLowerCase() : null;

                        const skuSales = (pidKey && salesByWebPid.has(pidKey))
                            ? salesByWebPid.get(pidKey)
                            : (nameKey && salesByProdName.has(nameKey) ? salesByProdName.get(nameKey) : 0);

                        item.sales = skuSales;
                        // Offtake share: (skuSales / totalBrandSales) * 100, exactly as in OSA % detail view
                        item.offtakeShare = (skuSales > 0 && totalBrandSales > 0)
                            ? Number(((skuSales / totalBrandSales) * 100).toFixed(2))
                            : null;
                    });
                    console.log(`[VisibilityService] Computed offtake share for ${Object.keys(itemsMap).length} SKUs, totalBrandSales: ${totalBrandSales}`);
                } catch (pdpErr) {
                    console.error('[VisibilityService] Failed to calculate offtake share from rb_pdp_olap:', pdpErr);
                }
            }

            // Fetch Brand images from rb_brands only when in Brand view mode
            if (viewMode === 'brand') {
                const brandNames = Object.keys(itemsMap).filter(Boolean);
                if (brandNames.length > 0) {
                    try {
                        const imgQuery = `
                                SELECT lowerUTF8(brand_name) as brand_name_lower, any(brand_description) as img
                                FROM rb_brands
                                WHERE brand_name_lower IN (${brandNames.map(n => `'${escapeCH(String(n).toLowerCase())}'`).join(',')})
                                GROUP BY brand_name_lower
                            `;
                        const imgData = await queryClickHouse(imgQuery);

                        // Create a map of lowercase brand names for easy lookup
                        const brandImgMap = {};
                        imgData.forEach(row => {
                            if (row.brand_name_lower) {
                                brandImgMap[row.brand_name_lower] = row.img;
                            }
                        });

                        // Enrich itemsMap using lowercase keys
                        Object.keys(itemsMap).forEach(brandKey => {
                            const lowerKey = brandKey.toLowerCase();
                            if (brandImgMap[lowerKey]) {
                                itemsMap[brandKey].imageUrl = brandImgMap[lowerKey] || null;
                            }
                        });
                        console.log(`[VisibilityService] Fetched ${imgData.length} brand images from rb_brands (case-insensitive)`);
                    } catch (imgError) {
                        console.error('[VisibilityService] Failed to fetch brand images from rb_brands:', imgError);
                    }
                }
            }

            const items = Object.values(itemsMap).sort((a, b) => b.overallSOS - a.overallSOS);

            // ── Summary row: aggregate SOS across all keywords at filter level (keyword mode only) ──
            let summary = null;
            if (viewMode === 'keyword') {
                try {
                    // Query 1: Aggregate SOS + leading brand + keyword count across all keywords
                    const summaryQuery = `
                            SELECT
                                arrayElement(arrayFilter(x -> lowerUTF8(x) NOT IN ('other', 'others', ''), topK(5)(brand)), 1) as leading_brand,
                                count(DISTINCT keyword) as total_keywords,
                                count(*) as total_impressions,
                                ${hasSearchVolPct ? `ROUND(AVG(toFloat64OrZero(toString(search_volume_percentage))), 2)` : `COUNT(*)`} as total_search_volume,
                                COUNTIf(lower(brand) IN (${ownBrandSubquery})) as num_overall,
                                COUNT(*) as den_overall,
                                ROUND(num_overall * 100.0 / nullIf(den_overall, 0), 2) AS overall_sos,

                                ${hasWeightedImp ? `
                                COALESCE(SUMIf(toFloat64OrZero(toString(weighted_impressions)), lower(brand) IN (${ownBrandSubquery})), 0) as num_sov,
                                SUM(toFloat64OrZero(toString(weighted_impressions))) as den_sov,
                                ROUND(coalesce(num_sov, 0) * 100.0 / nullIf(den_sov, 0), 2) AS overall_sov,

                                COALESCE(SUMIf(toFloat64OrZero(toString(weighted_impressions)), lower(brand) IN (${ownBrandSubquery}) AND toInt32(spons) = 1), 0) as num_ad_sov,
                                SUMIf(toFloat64OrZero(toString(weighted_impressions)), toInt32(spons) = 1) as den_ad_sov,
                                ROUND(coalesce(num_ad_sov, 0) * 100.0 / nullIf(den_ad_sov, 0), 2) AS ad_sov,

                                COALESCE(SUMIf(toFloat64OrZero(toString(weighted_impressions)), lower(brand) IN (${ownBrandSubquery}) AND toInt32(spons) = 0), 0) as num_organic_sov,
                                SUMIf(toFloat64OrZero(toString(weighted_impressions)), toInt32(spons) = 0) as den_organic_sov,
                                ROUND(coalesce(num_organic_sov, 0) * 100.0 / nullIf(den_organic_sov, 0), 2) AS organic_sov,
                                ` : `
                                null as overall_sov,
                                null as ad_sov,
                                null as organic_sov,
                                `}

                                COUNTIf(lower(brand) IN (${ownBrandSubquery}) AND toInt32(spons) = 0) as num_organic,
                                COUNTIf(toInt32(spons) = 0) as den_organic,
                                ROUND(num_organic * 100.0 / nullIf(den_organic, 0), 2) AS organic_sos,

                                COUNTIf(lower(brand) IN (${ownBrandSubquery}) AND toInt32(spons) = 1) as num_spons,
                                COUNTIf(toInt32(spons) = 1) as den_spons,
                                ROUND(num_spons * 100.0 / nullIf(den_spons, 0), 2) AS paid_sos
                            FROM ${kwTable}
                            WHERE DATE BETWEEN '${dateFrom}' AND '${dateTo}'
                              AND ${platformCondition}
                              AND ${channelCondition}
                              AND ${locationCondition}
                              AND ${categoryCondition}
                              AND ${brandCondition}
                              AND ${globalKeywordTypeCondition}
                              AND ${localKeywordTypeCondition}
                              AND ${keywordCondition}
                              AND ${skuCondition}
                              ${ownBrandsCondition}
                              ${rankCondition}
                              AND keyword IS NOT NULL AND keyword != ''
                        `;

                    // Query 2: Location-level breakdown for summary drill-down
                    const summaryLocQuery = `
                            SELECT
                                location_name as city,
                                ${hasVolDist ? `ROUND(AVG(toFloat64OrZero(toString(volume_search_distribution))), 0) AS search_volume,` : (hasVolSearch ? `ROUND(AVG(toFloat64OrZero(toString(volume_search))), 0) AS search_volume,` : `null AS search_volume,`)}
                                COUNTIf(lower(brand) IN (${ownBrandSubquery})) as num_overall,
                                COUNT(*) as den_overall,
                                ROUND(num_overall * 100.0 / nullIf(den_overall, 0), 2) AS overall_sos,

                                ${hasWeightedImp ? `
                                COALESCE(SUMIf(toFloat64OrZero(toString(weighted_impressions)), lower(brand) IN (${ownBrandSubquery})), 0) as num_sov,
                                SUM(toFloat64OrZero(toString(weighted_impressions))) as den_sov,
                                ROUND(coalesce(num_sov, 0) * 100.0 / nullIf(den_sov, 0), 2) AS overall_sov,

                                COALESCE(SUMIf(toFloat64OrZero(toString(weighted_impressions)), lower(brand) IN (${ownBrandSubquery}) AND toInt32(spons) = 1), 0) as num_ad_sov,
                                SUMIf(toFloat64OrZero(toString(weighted_impressions)), toInt32(spons) = 1) as den_ad_sov,
                                ROUND(coalesce(num_ad_sov, 0) * 100.0 / nullIf(den_ad_sov, 0), 2) AS ad_sov,

                                COALESCE(SUMIf(toFloat64OrZero(toString(weighted_impressions)), lower(brand) IN (${ownBrandSubquery}) AND toInt32(spons) = 0), 0) as num_organic_sov,
                                SUMIf(toFloat64OrZero(toString(weighted_impressions)), toInt32(spons) = 0) as den_organic_sov,
                                ROUND(coalesce(num_organic_sov, 0) * 100.0 / nullIf(den_organic_sov, 0), 2) AS organic_sov,
                                ` : `
                                null as overall_sov,
                                null as ad_sov,
                                null as organic_sov,
                                `}

                                COUNTIf(lower(brand) IN (${ownBrandSubquery}) AND toInt32(spons) = 0) as num_organic,
                                COUNTIf(toInt32(spons) = 0) as den_organic,
                                ROUND(num_organic * 100.0 / nullIf(den_organic, 0), 2) AS organic_sos,

                                COUNTIf(lower(brand) IN (${ownBrandSubquery}) AND toInt32(spons) = 1) as num_spons,
                                COUNTIf(toInt32(spons) = 1) as den_spons,
                                ROUND(num_spons * 100.0 / nullIf(den_spons, 0), 2) AS paid_sos
                            FROM ${kwTable}
                            WHERE DATE BETWEEN '${dateFrom}' AND '${dateTo}'
                              AND ${platformCondition}
                              AND ${channelCondition}
                              AND ${locationCondition}
                              AND ${categoryCondition}
                              AND ${brandCondition}
                              AND ${globalKeywordTypeCondition}
                              AND ${localKeywordTypeCondition}
                              AND ${keywordCondition}
                              AND ${skuCondition}
                              ${ownBrandsCondition}
                              ${rankCondition}
                              AND keyword IS NOT NULL AND keyword != ''
                              AND location_name IS NOT NULL AND location_name != ''
                            GROUP BY location_name
                            ORDER BY overall_sos DESC
                        `;

                    const [summaryRes, locRes] = await Promise.all([
                        queryClickHouse(summaryQuery),
                        queryClickHouse(summaryLocQuery)
                    ]);

                    const sRow = summaryRes[0];
                    if (sRow) {
                        const locations = (locRes || [])
                            .filter(l => l.city && l.city.toLowerCase() !== 'other' && l.city.toLowerCase() !== 'others')
                            .map(l => ({
                                city: l.city,
                                searchVolume: l.search_volume != null ? Number(l.search_volume) : null,
                                overallSOS: Number(l.overall_sos) || 0,
                                overallSOV: l.overall_sov != null ? Number(l.overall_sov) : null,
                                adSOV: l.ad_sov != null ? Number(l.ad_sov) : null,
                                organicSOV: l.organic_sov != null ? Number(l.organic_sov) : null,
                                organicSOS: Number(l.organic_sos) || 0,
                                paidSOS: Number(l.paid_sos) || 0
                            }));

                        summary = {
                            leadingBrand: sRow.leading_brand || 'Other',
                            overallSOS: Number(sRow.overall_sos) || 0,
                            overallSOV: sRow.overall_sov != null ? Number(sRow.overall_sov) : null,
                            adSOV: sRow.ad_sov != null ? Number(sRow.ad_sov) : null,
                            organicSOV: sRow.organic_sov != null ? Number(sRow.organic_sov) : null,
                            organicSOS: Number(sRow.organic_sos) || 0,
                            paidSOS: Number(sRow.paid_sos) || 0,
                            totalKeywords: Number(sRow.total_keywords) || 0,
                            totalSearchVolume: Number(sRow.total_search_volume) || 0,
                            filterLabel: keywordTypeFilter !== 'All' ? keywordTypeFilter : 'All',
                            locations
                        };
                    }
                    console.log('[VisibilityService] Summary computed:', summary ? `Overall SOS: ${summary.overallSOS}%, Overall SOV: ${summary.overallSOV}%, Keywords: ${summary.totalKeywords}` : 'null');
                } catch (sumErr) {
                    console.error('[VisibilityService] Error computing summary row:', sumErr);
                    // Non-critical — continue without summary
                }
            }

            if (weightedView) {
                const where = `DATE BETWEEN '${dateFrom}' AND '${dateTo}'
                    AND ${platformCondition} AND ${channelCondition} AND ${locationCondition}
                    AND ${categoryCondition} AND ${globalKeywordTypeCondition}
                    AND ${localKeywordTypeCondition} AND ${keywordCondition} ${rankCondition}`;
                const weighted = await getWeightedSearchTerms({ where, brand, sovTable });
                if (weighted) {
                    for (const item of items) Object.assign(item, weighted.keywords.get(item.name));
                    if (summary) {
                        const { searchVolume, ...metrics } = weighted.summary;
                        Object.assign(summary, metrics, { totalSearchVolume: searchVolume });
                        for (const loc of summary.locations) Object.assign(loc, weighted.cities.get(loc.city));
                    }
                }
            }
            return { items, mode: viewMode, summary };
        } catch (error) {
            console.error('[VisibilityService] Error in getSearchTermsPerformance:', error);
            return { items: [], mode: filters.viewMode || 'keyword', summary: null };
        }
    }
    /**
     * Get Search Terms Location Drilldown
     * Queries rb_kw_olap for SOS metrics by location for a specific keyword/SKU
     */
    async getSearchTermsLocationDrilldown(filters = {}) {
        console.log('[VisibilityService] getSearchTermsLocationDrilldown called');
        try {
            const {
                platform = 'All',
                channel = 'All',
                location = 'All',
                category = 'All',
                keywordType = 'All',
                keywordTypeFilter = 'All',
                sku = null,
                brand = null,
                keyword = null,
                startDate,
                endDate,
                rank = 'All',
                viewMode = 'keyword'
            } = filters;

            const dateFrom = startDate ? dayjs(startDate).format('YYYY-MM-DD') : dayjs().subtract(30, 'day').format('YYYY-MM-DD');
            const dateTo = endDate ? dayjs(endDate).format('YYYY-MM-DD') : dayjs().format('YYYY-MM-DD');

            const platformCondition = buildCHCondition(platform, 'platform_name', { isPlatform: true });
            const channelCondition = await buildChannelCondition(channel, 'platform_name', platform);

            let rankCondition = '1=1';
            if (rank && rank !== 'All') {
                const ranksArray = Array.isArray(rank) ? rank : [rank];
                const maxRank = Math.max(...ranksArray.map(r => Number(String(r).replace(/\D/g, ''))));
                if (!isNaN(maxRank) && maxRank > 0) {
                    rankCondition = `toInt32(POSITION) <= ${maxRank} AND toInt32(POSITION) > 0`;
                }
            }

            // Location type filter based on channel/platform
            const isEcomPlatform = (plat) => {
                if (!plat || plat === 'All') return false;
                const plats = String(plat).split(',').map(p => p.trim().toLowerCase());
                return plats.some(p => ['amazon', 'flipkart'].includes(p));
            };
            const isQuickCommPlatform = (plat) => {
                if (!plat || plat === 'All') return false;
                const plats = String(plat).split(',').map(p => p.trim().toLowerCase());
                return plats.some(p => ['blinkit', 'zepto', 'instamart', 'swiggy instamart', 'swiggy'].includes(p));
            };

            const NATIONAL_LABELS = "'nation', 'national', 'all india', 'india', 'total', 'pan india'";
            let locationTypeFilter = "1=1";
            if (channel === 'Quick Commerce' || isQuickCommPlatform(platform)) {
                locationTypeFilter = `lower(location_name) NOT IN (${NATIONAL_LABELS})`;
            } else if (channel === 'Ecommerce' || isEcomPlatform(platform)) {
                locationTypeFilter = `lower(location_name) IN (${NATIONAL_LABELS})`;
            }

            // Build keyword WHERE clause filter (scopes BOTH numerator and denominator to the keyword)
            let keywordWhereCondition = '1=1';
            if (keyword && keyword !== 'All') {
                keywordWhereCondition = buildCHCondition(keyword, 'keyword', { noSplit: true });
            }

            // Build numerator-specific COUNTIf condition based on viewMode
            // SKU mode: keyword_search_product = 'sku_name'
            // Keyword/Brand mode: always use flag=1 (own brand rows) for SOS numerator
            // The brand filter is a global filter and should NOT override the numerator condition,
            // because flag=1 captures ALL own-brand rows (e.g., fevikwik, fevicol, pidilite, m-seal)
            // while filtering by brand name would only match a single brand.
            let numCondition = 'toInt32(flag) = 1';
            if (viewMode === 'sku' && sku && sku !== 'All') {
                const skuCond = buildCHCondition(sku, 'keyword_search_product', { isDimension: true, noSplit: true });
                numCondition = `${skuCond}`;
            } else if (brand && brand !== 'All') {
                numCondition = buildCHCondition(brand, 'brand', { isBrand: false });
            } else {
                const ownBrandSubquery = `SELECT DISTINCT lower(Brand) FROM rb_pdp_olap WHERE Comp_flag = 0 AND Brand IS NOT NULL AND Brand != '' AND lower(Brand) NOT IN ('other', 'others')`;
                numCondition = `lower(brand) IN (${ownBrandSubquery})`;
            }

            const targetDb = filters.dbName || getCurrentDbName();
            let kwTable = 'rb_kw_olap';
            let hasWeightedImp = false;
            if (viewMode === 'keyword' || keyword) {
                ({ kwTable, hasWeightedImp } = await resolveKwTableForSov(dateFrom, dateTo, {
                    dbName: targetDb,
                    extraConditions: [
                        platformCondition,
                        channelCondition,
                        keywordWhereCondition,
                        rankCondition,
                        locationTypeFilter,
                    ],
                }));
            }

            const weightedView = viewMode === 'keyword' && isMaricoDb(targetDb) && isAllValue(sku);
            const sovTable = weightedView && kwTable === 'rb_kw_olap_sow';
            if (sovTable) {
                kwTable = 'rb_kw_olap';
                hasWeightedImp = false;
            }
            const keywordFilters = weightedView ? `
                AND ${buildCHCondition(location, 'location_name')}
                AND ${buildCHCondition(category, 'keyword_category', { isCategory: true })}
                AND ${buildCHCondition(keywordType, 'keyword_type')}
                AND ${buildCHCondition(keywordTypeFilter, 'keyword_type')}` : '';
            const where = `DATE BETWEEN '${dateFrom}' AND '${dateTo}'
                      AND ${platformCondition}
                      AND ${channelCondition}
                      AND ${keywordWhereCondition}
                      AND ${rankCondition}
                      AND ${locationTypeFilter}
                      ${keywordFilters}
                      AND location_name IS NOT NULL AND location_name != '' AND lower(location_name) NOT IN ('other', 'others')`;

            const runDrilldownQuery = async (activeTable, activeWeightedImp) => {
                let volColSelect = 'null AS search_volume';
                try {
                    const volColsRes = await queryClickHouse(`SELECT name FROM system.columns WHERE database = '${targetDb}' AND table = '${activeTable}' AND name IN ('volume_search_distribution', 'volume_search', 'search_volume_percentage')`);
                    const colNames = volColsRes.map(c => c.name);
                    if (colNames.includes('volume_search_distribution')) {
                        volColSelect = `ROUND(coalesce(nullIf(AVG(toFloat64OrZero(toString(volume_search_distribution))), 0), nullIf(AVG(toFloat64OrZero(toString(volume_search))), 0), 0), 0) AS search_volume`;
                    } else if (colNames.includes('volume_search')) {
                        volColSelect = `ROUND(AVG(toFloat64OrZero(toString(volume_search))), 0) AS search_volume`;
                    } else if (colNames.includes('search_volume_percentage')) {
                        volColSelect = `ROUND(AVG(toFloat64OrZero(toString(search_volume_percentage))), 2) AS search_volume`;
                    }
                } catch (e) {
                    console.warn('[VisibilityService] Error checking volume columns in drilldown:', e.message);
                }

                const query = `
                    SELECT
                        location_name AS city,
                        ${volColSelect},
                        COUNTIf(${numCondition}) AS num_overall,
                        COUNTIf(${numCondition} AND toInt32(spons) = 0) AS num_organic,
                        COUNTIf(${numCondition} AND toInt32(spons) = 1) AS num_spons,
                        COUNT(*) AS den_overall,
                        COUNTIf(toInt32(spons) = 0) AS den_organic,
                        COUNTIf(toInt32(spons) = 1) AS den_spons,
                        ROUND(num_overall * 100.0 / NULLIF(den_overall, 0), 2) AS overall_sos,
                        ${activeWeightedImp ? `
                        COALESCE(SUMIf(toFloat64OrZero(toString(weighted_impressions)), ${numCondition}), 0) AS num_sov,
                        SUM(toFloat64OrZero(toString(weighted_impressions))) AS den_sov,
                        ROUND(coalesce(num_sov, 0) * 100.0 / NULLIF(den_sov, 0), 2) AS overall_sov,

                        COALESCE(SUMIf(toFloat64OrZero(toString(weighted_impressions)), ${numCondition} AND toInt32(spons) = 1), 0) AS num_ad_sov,
                        SUMIf(toFloat64OrZero(toString(weighted_impressions)), toInt32(spons) = 1) AS den_ad_sov,
                        ROUND(coalesce(num_ad_sov, 0) * 100.0 / NULLIF(den_ad_sov, 0), 2) AS ad_sov,

                        COALESCE(SUMIf(toFloat64OrZero(toString(weighted_impressions)), ${numCondition} AND toInt32(spons) = 0), 0) AS num_organic_sov,
                        SUMIf(toFloat64OrZero(toString(weighted_impressions)), toInt32(spons) = 0) AS den_organic_sov,
                        ROUND(coalesce(num_organic_sov, 0) * 100.0 / NULLIF(den_organic_sov, 0), 2) AS organic_sov,
                        ` : `
                        null AS overall_sov,
                        null AS ad_sov,
                        null AS organic_sov,
                        `}
                        ROUND(num_organic * 100.0 / NULLIF(den_organic, 0), 2) AS organic_sos,
                        ROUND(num_spons * 100.0 / NULLIF(den_spons, 0), 2) AS paid_sos,
                        ROUND(avgIf(toFloat64(POSITION), ${numCondition} AND toInt32(POSITION) > 0), 1) AS overallRank,
                        ROUND(avgIf(toFloat64(POSITION), ${numCondition} AND toInt32(spons) = 1 AND toInt32(POSITION) > 0), 1) AS paidRank,
                        ROUND(avgIf(toFloat64(POSITION), ${numCondition} AND toInt32(spons) = 0 AND toInt32(POSITION) > 0), 1) AS organicRank,
                        COUNT(DISTINCT IF((${numCondition}) AND toInt32(POSITION) > 0 AND toInt32(POSITION) <= 5, DATE, NULL)) AS top_5_days,
                        COUNT(DISTINCT IF((${numCondition}) AND toInt32(POSITION) > 0 AND toInt32(POSITION) <= 10, DATE, NULL)) AS top_10_days,
                        COUNT(DISTINCT IF((${numCondition}) AND toInt32(POSITION) > 0 AND toInt32(POSITION) <= 20, DATE, NULL)) AS top_20_days
                    FROM ${activeTable}
                    WHERE ${where}
                    GROUP BY city
                    HAVING den_overall > 0
                    ORDER BY overall_sos DESC
                `;

                console.log('[VisibilityService] Location Drilldown | viewMode:', viewMode, '| sku:', sku, '| keyword:', keyword, '| rank:', rank, '| rankCondition:', rankCondition);
                console.log('[VisibilityService] Location Drilldown query:', query.replace(/\s+/g, ' '));
                return queryClickHouse(query);
            };

            let results = await runDrilldownQuery(kwTable, hasWeightedImp);
            if ((viewMode === 'keyword' || keyword) && kwTable !== 'rb_kw_olap' && results.length === 0) {
                console.log(`[VisibilityService] Location Drilldown ${kwTable} returned 0 rows for ${dateFrom} to ${dateTo}, falling back to rb_kw_olap`);
                kwTable = 'rb_kw_olap';
                hasWeightedImp = await tableHasWeightedImpressions(targetDb, 'rb_kw_olap');
                results = await runDrilldownQuery(kwTable, hasWeightedImp);
            }

            if (viewMode === 'sku' && sku && sku !== 'All') {
                try {
                    const pdpPlatformCondition = buildCHCondition(platform, 'Platform');
                    const pdpCategoryCondition = buildCHCondition(category, 'Category', { isCategory: true });
                    const pdpBrandCondition = buildCHCondition(brand, 'Brand');
                    const pdpSkuCondition = `(lowerUTF8(Product) = lowerUTF8('${escapeCH(sku)}') OR lower(Web_Pid) = lower('${escapeCH(sku)}'))`;

                    const citySalesQuery = `
                        SELECT 
                            lower(Location) as city,
                            SUM(ifNull(toFloat64OrZero(toString(Sales)), 0)) as city_sales
                        FROM rb_pdp_olap
                        WHERE toDate(DATE) BETWEEN '${dateFrom}' AND '${dateTo}'
                          AND ${pdpPlatformCondition}
                          AND ${pdpCategoryCondition}
                          AND ${pdpBrandCondition}
                          AND ${pdpSkuCondition}
                          AND toInt32(Comp_flag) = 0
                        GROUP BY city
                    `;
                    const citySalesData = await queryClickHouse(citySalesQuery);
                    const totalSkuSales = citySalesData.reduce((acc, r) => acc + (Number(r.city_sales) || 0), 0);
                    const citySalesMap = new Map();
                    citySalesData.forEach(r => {
                        citySalesMap.set(String(r.city).toLowerCase(), Number(r.city_sales) || 0);
                    });

                    results.forEach(loc => {
                        const cKey = String(loc.city).toLowerCase();
                        const cSales = citySalesMap.get(cKey) || 0;
                        loc.offtake_share = (cSales > 0 && totalSkuSales > 0)
                            ? Number(((cSales / totalSkuSales) * 100).toFixed(2))
                            : null;
                    });
                } catch (e) {
                    console.warn('[VisibilityService] Error computing city offtake share:', e.message);
                }
            }

            const weighted = weightedView
                ? await getWeightedSearchTerms({ where, brand, sovTable, drilldown: true })
                : null;
            return {
                locations: results.map(row => ({
                    city: row.city,
                    searchVolume: row.search_volume != null ? Number(row.search_volume) : null,
                    overallSOS: Number(row.overall_sos) || 0,
                    overallSOV: row.overall_sov != null ? Number(row.overall_sov) : null,
                    adSOV: row.ad_sov != null ? Number(row.ad_sov) : null,
                    organicSOV: row.organic_sov != null ? Number(row.organic_sov) : null,
                    organicSOS: Number(row.organic_sos) || 0,
                    paidSOS: Number(row.paid_sos) || 0,
                    overallRank: Number(row.overallRank) || 0,
                    paidRank: Number(row.paidRank) || 0,
                    organicRank: Number(row.organicRank) || 0,
                    top5Days: Number(row.top_5_days) || 0,
                    top10Days: Number(row.top_10_days) || 0,
                    top20Days: Number(row.top_20_days) || 0,
                    offtakeShare: row.offtake_share != null ? Number(row.offtake_share) : null,
                    ...weighted?.cities.get(row.city)
                }))
            };
        } catch (error) {
            console.error('[VisibilityService] Error in getSearchTermsLocationDrilldown:', error);
            return { locations: [] };
        }
    }

    /**
     * Get Search Terms Brand Breakdown
     * Returns SOS for all brands for a specific keyword/platform
     */
    async getSearchTermsBrandBreakdown(filters = {}) {
        console.log('[VisibilityService] getSearchTermsBrandBreakdown called');
        try {
            const {
                platform = 'All',
                keyword = 'All',
                startDate,
                endDate,
                channel = 'All',
                location = 'All',
                category = 'All',
                keywordType = 'All',
                keywordTypeFilter = 'All',
                rank = 'All'
            } = filters;

            if (keyword === 'All') return [];

            const dateFrom = startDate ? dayjs(startDate).format('YYYY-MM-DD') : dayjs().subtract(30, 'day').format('YYYY-MM-DD');
            const dateTo = endDate ? dayjs(endDate).format('YYYY-MM-DD') : dayjs().format('YYYY-MM-DD');

            // Calculate previous period
            const { prevStart: _pS, prevEnd: _pE } = getComparisonPeriodRange(filters, dateFrom, dateTo);
            const prevStart = _pS.format('YYYY-MM-DD');
            const prevEnd = _pE.format('YYYY-MM-DD');

            // Standard conditions to match getSearchTermsPerformance
            const platformCondition = buildCHCondition(platform, 'platform_name');
            const channelCondition = await buildChannelCondition(channel, 'platform_name', platform);
            const locationCondition = buildCHCondition(location, 'location_name');
            const categoryCondition = buildCHCondition(category, 'keyword_category', { isCategory: true });
            const globalKeywordTypeCondition = buildCHCondition(processKeywordType(keywordType), 'keyword_type');
            const localKeywordTypeCondition = buildCHCondition(processKeywordType(keywordTypeFilter), 'keyword_type');

            let rankCondition = '1=1';
            if (rank && rank !== 'All') {
                const ranksArray = Array.isArray(rank) ? rank : [rank];
                const maxRank = Math.max(...ranksArray.map(r => Number(String(r).replace(/\D/g, ''))));
                if (!isNaN(maxRank) && maxRank > 0) {
                    rankCondition = `toInt32(POSITION) <= ${maxRank} AND toInt32(POSITION) > 0`;
                }
            }

            const baseFilters = (start, end) => `
                DATE BETWEEN '${start}' AND '${end}'
                AND ${platformCondition}
                AND ${channelCondition}
                AND ${locationCondition}
                AND ${categoryCondition}
                AND ${globalKeywordTypeCondition}
                AND ${localKeywordTypeCondition}
                AND ${rankCondition}
                AND keyword = '${escapeCH(keyword)}'
            `;

            const query = `
                WITH brand_stats AS (
                    SELECT 
                        brand,
                        'current' as period,
                        sum(toInt32(overall)) as brand_volume,
                        sum(toInt32(organic)) as org_volume,
                        sum(toInt32(spons)) as paid_volume
                    FROM rb_kw_olap
                    WHERE ${baseFilters(dateFrom, dateTo)}
                    GROUP BY brand

                    UNION ALL

                    SELECT 
                        brand,
                        'previous' as period,
                        sum(toInt32(overall)) as brand_volume,
                        sum(toInt32(organic)) as org_volume,
                        sum(toInt32(spons)) as paid_volume
                    FROM rb_kw_olap
                    WHERE ${baseFilters(prevStart, prevEnd)}
                    GROUP BY brand
                ),
                period_totals AS (
                    SELECT 
                        period,
                        sum(brand_volume) as total_volume,
                        sum(org_volume) as total_organic_volume,
                        sum(paid_volume) as total_spons_volume
                    FROM brand_stats
                    GROUP BY period
                )
                SELECT 
                    s.brand,
                    s.period,
                    ROUND(s.brand_volume * 100.0 / nullIf(t.total_volume, 0), 2) as overall_sos,
                    ROUND(s.org_volume * 100.0 / nullIf(t.total_organic_volume, 0), 2) as organic_sos,
                    ROUND(s.paid_volume * 100.0 / nullIf(t.total_spons_volume, 0), 2) as paid_sos
                FROM brand_stats s
                JOIN period_totals t ON s.period = t.period
                WHERE lower(s.brand) NOT IN ('other', 'others', '') AND s.brand IS NOT NULL
            `;

            const results = await queryClickHouse(query);

            // Pivot results to brands
            const brandMap = {};
            results.forEach(row => {
                if (!brandMap[row.brand]) {
                    brandMap[row.brand] = { current: null, previous: null };
                }
                brandMap[row.brand][row.period] = row;
            });

            const brands = Object.entries(brandMap).map(([brand, periods]) => {
                const curr = periods.current || { overall_sos: 0, organic_sos: 0, paid_sos: 0 };
                const prev = periods.previous || { overall_sos: 0, organic_sos: 0, paid_sos: 0 };

                return {
                    brand,
                    overallSOS: Number(curr.overall_sos) || 0,
                    organicSOS: Number(curr.organic_sos) || 0,
                    paidSOS: Number(curr.paid_sos) || 0,
                    overallDelta: Number((curr.overall_sos - prev.overall_sos).toFixed(2)),
                    organicDelta: Number((curr.organic_sos - prev.organic_sos).toFixed(2)),
                    paidDelta: Number((curr.paid_sos - prev.paid_sos).toFixed(2))
                };
            });

            return brands.sort((a, b) => b.overallSOS - a.overallSOS);
        } catch (error) {
            console.error('[VisibilityService] Error in getSearchTermsBrandBreakdown:', error);
            return [];
        }
    }

    /**
     * Get BSR Data for proprietary SKUs
     * Returns: SKU, Current BSR (integer Avg), Previous BSR (integer Avg), BSR Delta, Current Discount, Previous Discount, Discount Delta
     * @param {Object} filters - Global filters
     */
    async getBSRData(filters = {}) {
        console.log('[VisibilityService] getBSRData called with filters:', JSON.stringify(filters));
        const cacheKey = generateCacheKey('visibility_bsr_data_v10', filters);

        return await getCachedOrCompute(cacheKey, async () => {
            try {
                // Discover actual column names for rb_pdp_olap
                const pdpCols = await getTableColumns('rb_pdp_olap');
                const r = (exp, fallback = null) => resolveColumn(pdpCols, exp, fallback);

                // Define standard column mappings (case-insensitive resolution)
                const skuCol = r('Product', 'Product');
                const bsrCol = r('best_seller_rank', 'best_seller_rank');
                const discountCol = r('Discount', 'Discount');
                const channelCol = r('channel', 'channel');
                const flagCol = r('Comp_flag', 'Comp_flag');
                const dateCol = r('DATE', 'DATE');
                const pltCol = r('Platform', 'Platform');
                const brdCol = r('Brand', 'Brand');
                const locCol = r('Location', 'Location');
                const catCol = r('Category', 'Category');

                console.log('[BSR] Resolved Columns for rb_pdp_olap:', {
                    skuCol, bsrCol, discountCol, channelCol, flagCol, dateCol, pltCol, brdCol, locCol, catCol
                });

                const endDate = filters.endDate || (filters.maxAllowedDate ? dayjs(filters.maxAllowedDate).format('YYYY-MM-DD') : dayjs().format('YYYY-MM-DD'));
                const startDate = filters.startDate || dayjs(endDate).subtract(30, 'day').format('YYYY-MM-DD');

                // Build filters for rb_pdp_olap
                let filterConditions = ['1=1'];

                // Build channel condition (case-insensitive to handle both 'Ecommerce'/'ecommerce' across DBs)
                if (filters.channel && filters.channel !== 'All') {
                    const ch = (Array.isArray(filters.channel) ? filters.channel.join(',') : String(filters.channel)).toLowerCase();
                    if (['ecommerce', 'e-commerce', 'ecom'].some(e => ch.includes(e))) {
                        filterConditions.push(`lower(${channelCol}) = 'ecommerce'`);
                    } else if (ch.includes('quick')) {
                        filterConditions.push(`lower(${channelCol}) = 'quickcomm'`);
                    }
                }

                if (filters.platform && filters.platform !== 'All') {
                    filterConditions.push(`lower(${pltCol}) = lower('${escapeCH(filters.platform)}')`);
                }
                if (filters.brand && filters.brand !== 'All') {
                    filterConditions.push(`lower(${brdCol}) = lower('${escapeCH(filters.brand)}')`);
                }
                if (filters.location && filters.location !== 'All') {
                    filterConditions.push(`lower(${locCol}) = lower('${escapeCH(filters.location)}')`);
                }
                if (filters.category && filters.category !== 'All') {
                    filterConditions.push(`lower(${catCol}) = lower('${escapeCH(filters.category)}')`);
                }

                const filterClause = filterConditions.join(' AND ');

                console.log('[BSR] Date range:', startDate, 'to', endDate);
                console.log('[BSR] Filter Clause:', filterClause);

                // Use CTEs to get current and previous period data
                const query = `
                    WITH
                        current_period AS (
                            SELECT 
                                ${skuCol} as sku,
                                any(${catCol}) as category,
                                any(${pltCol}) as platform,
                                AVG(toInt64OrZero(${bsrCol})) as avg_bsr,
                                AVG(${discountCol}) as avg_discount
                            FROM rb_pdp_olap
                            WHERE ${dateCol} BETWEEN '${startDate}' AND '${endDate}'
                              AND ${filterClause}
                              AND ${flagCol} = 0
                              AND ${skuCol} IS NOT NULL AND ${skuCol} != ''
                            GROUP BY sku
                        ),
                        previous_period AS (
                            SELECT 
                                ${skuCol} as sku,
                                AVG(toInt64OrZero(${bsrCol})) as avg_bsr,
                                AVG(${discountCol}) as avg_discount
                            FROM rb_pdp_olap
                            WHERE ${filters.compareStartDate && filters.compareEndDate
                        ? `${dateCol} BETWEEN '${dayjs(filters.compareStartDate).format('YYYY-MM-DD')}' AND '${dayjs(filters.compareEndDate).format('YYYY-MM-DD')}'`
                        : `${dateCol} BETWEEN (toDate('${startDate}') - (toDate('${endDate}') - toDate('${startDate}') + 1)) AND (toDate('${startDate}') - 1)`
                    }
                              AND ${filterClause}
                              AND ${flagCol} = 0
                              AND ${skuCol} IS NOT NULL AND ${skuCol} != ''
                            GROUP BY sku
                        )
                    SELECT 
                        c.sku as sku,
                        c.category as category,
                        c.platform as platform,
                        ROUND(c.avg_bsr) as current_bsr,
                        ROUND(p.avg_bsr) as prev_bsr,
                        ROUND(c.avg_discount, 1) as current_discount,
                        ROUND(p.avg_discount, 1) as prev_discount
                    FROM current_period c
                    LEFT JOIN previous_period p ON c.sku = p.sku
                    ORDER BY c.sku ASC
                `;

                console.log('[BSR] Executing Query (Dynamic)...');
                const results = await queryClickHouse(query);
                console.log('[BSR] Query returned', results.length, 'rows');

                const skusResult = results.map(row => {
                    const rawBSR = Number(row.current_bsr);
                    const rawPrevBSR = Number(row.prev_bsr);
                    const currentBSR = (rawBSR > 0) ? rawBSR : null;
                    const prevBSR = (rawPrevBSR > 0) ? rawPrevBSR : null;

                    const currentDiscount = Number(row.current_discount) || 0;
                    const prevDiscount = Number(row.prev_discount) || 0;

                    return {
                        sku: row.sku,
                        category: row.category,
                        platform: row.platform,
                        currentBSR,
                        prevBSR,
                        bsrDelta: (currentBSR !== null && prevBSR !== null) ? (currentBSR - prevBSR) : null,
                        currentDiscount,
                        prevDiscount,
                        discountDelta: (currentDiscount - prevDiscount)
                    };
                });

                // ==========================================
                // Fetch SKU images from rb_sku_platform
                // ==========================================
                const skuNamesForImg = skusResult.map(r => r.sku).filter(Boolean);
                if (skuNamesForImg.length > 0) {
                    try {
                        const imgQuery = `
                            SELECT sku_name, any(image_url) as img
                            FROM rb_sku_platform
                            WHERE sku_name IN (${skuNamesForImg.map(n => `'${escapeCH(n)}'`).join(',')})
                            GROUP BY sku_name
                        `;
                        const imgData = await queryClickHouse(imgQuery);
                        const imgMap = {};
                        imgData.forEach(row => {
                            if (row.sku_name) {
                                imgMap[row.sku_name] = row.img ? String(row.img).split(',')[0].trim() : null;
                            }
                        });
                        skusResult.forEach(item => {
                            item.imageUrl = imgMap[item.sku] || null;
                        });
                        console.log(`[BSR] Fetched ${imgData.length} SKU images from rb_sku_platform`);
                    } catch (imgError) {
                        console.error('[BSR] Failed to fetch SKU images:', imgError);
                    }
                }

                // ==========================================
                // Calculate BSR SOS using the web_pid logic
                // ==========================================
                let globalSov = 0, prevGlobalSov = 0;
                let categorySovs = {};

                const pidCol = r('Web_Pid', 'Web_Pid');
                const targetPlatform = (filters.platform && filters.platform !== 'All') ? filters.platform : 'amazon';

                // Build CTE filter clause for rb_pdp_olap
                let pdpFilterConditions = ['1=1'];
                if (filters.channel && filters.channel !== 'All') {
                    const ch = (Array.isArray(filters.channel) ? filters.channel.join(',') : String(filters.channel)).toLowerCase();
                    if (['ecommerce', 'e-commerce', 'ecom'].some(e => ch.includes(e))) {
                        pdpFilterConditions.push(`lower(${channelCol}) = 'ecommerce'`);
                    } else if (ch.includes('quick')) {
                        pdpFilterConditions.push(`lower(${channelCol}) = 'quickcomm'`);
                    }
                }
                pdpFilterConditions.push(`lower(${pltCol}) = lower('${escapeCH(targetPlatform)}')`);
                if (filters.brand && filters.brand !== 'All') {
                    pdpFilterConditions.push(`lower(${brdCol}) = lower('${escapeCH(filters.brand)}')`);
                }
                if (filters.location && filters.location !== 'All') {
                    pdpFilterConditions.push(`lower(${locCol}) = lower('${escapeCH(filters.location)}')`);
                }
                if (filters.category && filters.category !== 'All') {
                    pdpFilterConditions.push(`lower(${catCol}) = lower('${escapeCH(filters.category)}')`);
                }
                const pdpFilterClauseForSOS = pdpFilterConditions.join(' AND ');

                // Build filter clause for rb_kw_olap
                const kwPlatformCond = buildCHCondition(targetPlatform, 'platform_name');
                const kwChannelCond = await buildChannelCondition(filters.channel, 'platform_name', targetPlatform);
                const kwCategoryCond = buildCHCondition(filters.category, 'keyword_category', { isCategory: true });
                const kwLocationCond = buildCHCondition(filters.location, 'location_name');

                const kwFilterClauseList = [kwPlatformCond, kwChannelCond, kwCategoryCond, kwLocationCond].filter(c => c && c !== '1=1');
                const kwFilterClause = kwFilterClauseList.length > 0 ? kwFilterClauseList.join(' AND ') : '1=1';

                const prevStartDate = filters.compareStartDate && filters.compareEndDate
                    ? dayjs(filters.compareStartDate).format('YYYY-MM-DD')
                    : dayjs(startDate).subtract(dayjs(endDate).diff(dayjs(startDate), 'day') + 1, 'day').format('YYYY-MM-DD');
                const prevEndDate = filters.compareStartDate && filters.compareEndDate
                    ? dayjs(filters.compareEndDate).format('YYYY-MM-DD')
                    : dayjs(startDate).subtract(1, 'day').format('YYYY-MM-DD');

                const newSovQuery = `
                    WITH current_bsr_pids AS (
                        SELECT DISTINCT ${pidCol} as Web_Pid
                        FROM rb_pdp_olap
                        WHERE ${dateCol} BETWEEN '${startDate}' AND '${endDate}'
                          AND ${flagCol} = 0
                          AND ${pdpFilterClauseForSOS}
                          AND ${pidCol} IS NOT NULL AND ${pidCol} != ''
                          AND toInt64OrZero(${bsrCol}) > 0
                    ),
                    previous_bsr_pids AS (
                        SELECT DISTINCT ${pidCol} as Web_Pid
                        FROM rb_pdp_olap
                        WHERE ${dateCol} BETWEEN '${prevStartDate}' AND '${prevEndDate}'
                          AND ${flagCol} = 0
                          AND ${pdpFilterClauseForSOS}
                          AND ${pidCol} IS NOT NULL AND ${pidCol} != ''
                          AND toInt64OrZero(${bsrCol}) > 0
                    )
                    SELECT
                        'current' as period,
                        multiIf(keyword_category = '', 'Uncategorized', keyword_category) as category,
                        COUNT(*) AS total_rows,
                        COUNTIf(web_pid IN (SELECT Web_Pid FROM current_bsr_pids)) AS bsr_rows
                    FROM rb_kw_olap
                    WHERE DATE BETWEEN '${startDate}' AND '${endDate}'
                      AND ${kwFilterClause}
                    GROUP BY category

                    UNION ALL

                    SELECT
                        'previous' as period,
                        multiIf(keyword_category = '', 'Uncategorized', keyword_category) as category,
                        COUNT(*) AS total_rows,
                        COUNTIf(web_pid IN (SELECT Web_Pid FROM previous_bsr_pids)) AS bsr_rows
                    FROM rb_kw_olap
                    WHERE DATE BETWEEN '${prevStartDate}' AND '${prevEndDate}'
                      AND ${kwFilterClause}
                    GROUP BY category
                `;

                console.log('[BSR] Executing BSR SOS Query...');
                const newSovResults = await queryClickHouse(newSovQuery);

                let globalCNum = 0, globalCDen = 0, globalPNum = 0, globalPDen = 0;

                newSovResults.forEach(r => {
                    const period = r.period;
                    const cat = r.category || 'Uncategorized';
                    const num = Number(r.bsr_rows) || 0;
                    const den = Number(r.total_rows) || 0;

                    if (!categorySovs[cat]) categorySovs[cat] = { current: 0, prev: 0, delta: 0 };

                    if (period === 'current') {
                        globalCNum += num;
                        globalCDen += den;
                        categorySovs[cat].current = den > 0 ? (num * 100 / den) : 0;
                    } else {
                        globalPNum += num;
                        globalPDen += den;
                        categorySovs[cat].prev = den > 0 ? (num * 100 / den) : 0;
                    }
                });

                Object.keys(categorySovs).forEach(cat => {
                    categorySovs[cat].delta = categorySovs[cat].current - categorySovs[cat].prev;
                });

                globalSov = globalCDen > 0 ? (globalCNum * 100 / globalCDen) : 0;
                prevGlobalSov = globalPDen > 0 ? (globalPNum * 100 / globalPDen) : 0;

                return {
                    skus: skusResult,
                    bsrSov: {
                        global: {
                            current: globalSov,
                            prev: prevGlobalSov,
                            delta: globalSov - prevGlobalSov
                        },
                        categories: categorySovs
                    }
                };
            } catch (error) {
                console.error('[BSR] ❌ ERROR in getBSRData:', error.message);
                console.error('[BSR] ❌ Full error:', error);
                return [];
            }
        }, CACHE_TTL.METRICS);
    }

    /**
     * BSR Trends — daily KPI trends grouped by category
     * KPIs: Products in BSR, Avg Position, BSR SOS %, Top 10 BSR Products
     */
    async getBSRTrends(filters = {}) {
        console.log('[VisibilityService] getBSRTrends called with filters:', JSON.stringify(filters));
        const cacheKey = generateCacheKey('visibility_bsr_trends_v2', filters);

        return await getCachedOrCompute(cacheKey, async () => {
            try {
                const pdpCols = await getTableColumns('rb_pdp_olap');
                const r = (exp, fallback = null) => resolveColumn(pdpCols, exp, fallback);

                const skuCol = r('Product', 'Product');
                const bsrCol = r('best_seller_rank', 'best_seller_rank');
                const channelCol = r('channel', 'channel');
                const flagCol = r('Comp_flag', 'Comp_flag');
                const dateCol = r('DATE', 'DATE');
                const pltCol = r('Platform', 'Platform');
                const brdCol = r('Brand', 'Brand');
                const locCol = r('Location', 'Location');
                const catCol = r('Category', 'Category');

                const endDate = filters.endDate || (filters.maxAllowedDate ? dayjs(filters.maxAllowedDate).format('YYYY-MM-DD') : dayjs().format('YYYY-MM-DD'));
                const startDate = filters.startDate || dayjs(endDate).subtract(30, 'day').format('YYYY-MM-DD');

                // Build filters for rb_pdp_olap
                let filterConditions = ['1=1'];
                if (filters.channel && filters.channel !== 'All') {
                    const ch = (Array.isArray(filters.channel) ? filters.channel.join(',') : String(filters.channel)).toLowerCase();
                    if (['ecommerce', 'e-commerce', 'ecom'].some(e => ch.includes(e))) {
                        filterConditions.push(`lower(${channelCol}) = 'ecommerce'`);
                    } else if (ch.includes('quick')) {
                        filterConditions.push(`lower(${channelCol}) = 'quickcomm'`);
                    }
                }
                if (filters.platform && filters.platform !== 'All') {
                    filterConditions.push(`lower(${pltCol}) = lower('${escapeCH(filters.platform)}')`);
                }
                if (filters.brand && filters.brand !== 'All') {
                    filterConditions.push(`lower(${brdCol}) = lower('${escapeCH(filters.brand)}')`);
                }
                if (filters.location && filters.location !== 'All') {
                    filterConditions.push(`lower(${locCol}) = lower('${escapeCH(filters.location)}')`);
                }
                if (filters.category && filters.category !== 'All') {
                    filterConditions.push(`lower(${catCol}) = lower('${escapeCH(filters.category)}')`);
                }
                if (filters.sku && filters.sku !== 'All') {
                    filterConditions.push(`lower(${skuCol}) = lower('${escapeCH(filters.sku)}')`);
                }
                const filterClause = filterConditions.join(' AND ');

                // Query 1: Daily BSR metrics grouped by DATE only
                const bsrTrendQuery = `
                    SELECT
                        toDate(${dateCol}) as day,
                        'Aggregate' as category,
                        COUNT(DISTINCT ${skuCol}) as products_in_bsr,
                        ROUND(AVG(toInt64OrZero(${bsrCol})), 1) as avg_position,
                        COUNT(DISTINCT IF(toInt64OrZero(${bsrCol}) <= 10, ${skuCol}, NULL)) as top_10_count
                    FROM rb_pdp_olap
                    WHERE ${dateCol} BETWEEN '${startDate}' AND '${endDate}'
                      AND ${filterClause}
                      AND ${flagCol} = 0
                      AND ${skuCol} IS NOT NULL AND ${skuCol} != ''
                      AND toInt64OrZero(${bsrCol}) > 0
                    GROUP BY day
                    ORDER BY day ASC
                `;

                console.log('[BSR Trends] Executing daily trends query...');
                const bsrResults = await queryClickHouse(bsrTrendQuery);
                console.log('[BSR Trends] Got', bsrResults.length, 'rows');

                // Query 2: Daily BSR SOS % — from rb_kw_olap using the new logic
                const pidCol = r('Web_Pid', 'Web_Pid');
                const targetPlatform = (filters.platform && filters.platform !== 'All') ? filters.platform : 'amazon';

                // Build CTE filter clause for rb_pdp_olap
                let pdpFilterConditions = ['1=1'];
                if (filters.channel && filters.channel !== 'All') {
                    const ch = (Array.isArray(filters.channel) ? filters.channel.join(',') : String(filters.channel)).toLowerCase();
                    if (['ecommerce', 'e-commerce', 'ecom'].some(e => ch.includes(e))) {
                        pdpFilterConditions.push(`lower(${channelCol}) = 'ecommerce'`);
                    } else if (ch.includes('quick')) {
                        pdpFilterConditions.push(`lower(${channelCol}) = 'quickcomm'`);
                    }
                }
                pdpFilterConditions.push(`lower(${pltCol}) = lower('${escapeCH(targetPlatform)}')`);
                if (filters.brand && filters.brand !== 'All') {
                    pdpFilterConditions.push(`lower(${brdCol}) = lower('${escapeCH(filters.brand)}')`);
                }
                if (filters.location && filters.location !== 'All') {
                    pdpFilterConditions.push(`lower(${locCol}) = lower('${escapeCH(filters.location)}')`);
                }
                if (filters.category && filters.category !== 'All') {
                    pdpFilterConditions.push(`lower(${catCol}) = lower('${escapeCH(filters.category)}')`);
                }
                if (filters.sku && filters.sku !== 'All') {
                    pdpFilterConditions.push(`lower(${skuCol}) = lower('${escapeCH(filters.sku)}')`);
                }
                const pdpFilterClauseForSOS = pdpFilterConditions.join(' AND ');

                // Build kw_olap specific filter
                const kwChannelCond = await buildChannelCondition(filters.channel, 'platform_name', targetPlatform);
                const kwPlatformCond = buildCHCondition(targetPlatform, 'platform_name');
                const kwCategoryCond = buildCHCondition(filters.category, 'keyword_category', { isCategory: true });
                const kwLocationCond = buildCHCondition(filters.location, 'location_name');
                const kwFilterList = [kwChannelCond, kwPlatformCond, kwCategoryCond, kwLocationCond].filter(c => c && c !== '1=1');
                const kwFilterClause = kwFilterList.length > 0 ? kwFilterList.join(' AND ') : '1=1';

                const sosTrendQuery = `
                    WITH daily_bsr_pids AS (
                        SELECT DISTINCT toDate(${dateCol}) as day, ${pidCol} as Web_Pid
                        FROM rb_pdp_olap
                        WHERE ${dateCol} BETWEEN '${startDate}' AND '${endDate}'
                          AND ${flagCol} = 0
                          AND ${pdpFilterClauseForSOS}
                          AND ${pidCol} IS NOT NULL AND ${pidCol} != ''
                          AND toInt64OrZero(${bsrCol}) > 0
                    )
                    SELECT
                        toDate(kw.DATE) as day,
                        'Aggregate' as category,
                        COUNT(*) AS total_overall,
                        COUNTIf(isNotNull(p.Web_Pid)) AS bsr_overall
                    FROM rb_kw_olap kw
                    LEFT JOIN daily_bsr_pids p ON toDate(kw.DATE) = p.day AND kw.web_pid = p.Web_Pid
                    WHERE kw.DATE BETWEEN '${startDate}' AND '${endDate}'
                      AND ${kwFilterClause}
                    GROUP BY day
                    ORDER BY day ASC
                `;

                console.log('[BSR Trends] Executing SOS trend query using new logic...');
                const sosTrendData = await queryClickHouse(sosTrendQuery);
                console.log('[BSR Trends] SOS got', sosTrendData.length, 'rows');

                // Build SOS lookup: { day_category: sosPercent }
                const sosLookup = {};
                sosTrendData.forEach(r => {
                    const key = `${r.day}_${r.category}`;
                    const total = Number(r.total_overall) || 0;
                    const bsr = Number(r.bsr_overall) || 0;
                    sosLookup[key] = total > 0 ? parseFloat(((bsr * 100) / total).toFixed(2)) : 0;
                });

                // Build result structure: { days: [...], categories: { [cat]: { color, timeSeries: [] } } }
                const COLORS = ['#6366f1', '#f43f5e', '#10b981', '#f59e0b', '#3b82f6', '#8b5cf6', '#ec4899', '#14b8a6'];
                const daysSet = new Set();
                const categoriesMap = {};

                bsrResults.forEach(row => {
                    const day = String(row.day).substring(0, 10);
                    const cat = row.category || 'Uncategorized';
                    daysSet.add(day);

                    if (!categoriesMap[cat]) {
                        const idx = Object.keys(categoriesMap).length;
                        categoriesMap[cat] = {
                            color: COLORS[idx % COLORS.length],
                            timeSeries: []
                        };
                    }

                    const sosKey = `${day}_${cat}`;
                    categoriesMap[cat].timeSeries.push({
                        date: day,
                        products_in_bsr: Number(row.products_in_bsr) || 0,
                        avg_position: Number(row.avg_position) || 0,
                        bsr_sos_pct: sosLookup[sosKey] || 0,
                        top_10_count: Number(row.top_10_count) || 0
                    });
                });

                const days = Array.from(daysSet).sort();

                return { days, categories: categoriesMap };
            } catch (error) {
                console.error('[BSR Trends] ❌ ERROR:', error.message);
                return { days: [], categories: {} };
            }
        }, CACHE_TTL.METRICS);
    }

}
export default new VisibilityService();
