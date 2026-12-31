import { queryClickHouse, getCurrentDbName } from '../config/clickhouse.js';
import dayjs from 'dayjs';
import { getCachedOrCompute, generateCacheKey, CACHE_TTL } from '../utils/cacheHelper.js';
import { getTableColumns, resolveColumn, columnExists } from '../utils/schemaHelper.js';
import { getComparisonPeriodRange } from '../helper/qcDateHelper.js';


// Helper to escape string for SQL
const escapeStr = (str) => str ? str.replace(/'/g, "''") : '';

// Dynamic SQL snippet builders that use resolved column names
const buildProductCategorySql = (categoryCol, brandCol, productCol) => `if(${categoryCol} IS NOT NULL AND ${categoryCol} != '' AND ${categoryCol} != '0', 
    ${categoryCol}, 
    multiIf(LOWER(${brandCol}) IN ('orbit', 'doublemint', 'boomer', 'skittles'), 'gmfc', 
            LOWER(${brandCol}) IN ('snickers', 'galaxy', 'bounty', 'twix', 'mars', 'm&m'), 
                if(LOWER(toString(${productCol})) LIKE '%gift%' OR LOWER(toString(${productCol})) LIKE '%tin pack%', 
                   'chocolates (gifting)', 
                   'chocolates (non gifting)'), 
            'Others')
)`;

const buildCityNormSql = (locationCol) => locationCol;

// Keep static versions for backward compatibility in functions that haven't been migrated
const PRODUCT_CATEGORY_SQL = buildProductCategorySql('Category', 'Brand', 'Product');
const CITY_NORMALIZATION_SQL = buildCityNormSql('p.Location');

/**
 * Dynamic schema resolution for rb_pdp_olap table.
 * Discovers actual column names at runtime to support different DB schemas.
 */
async function getPricingSource() {
    const cols = await getTableColumns('rb_pdp_olap');
    const r = (name) => resolveColumn(cols, name);

    const sellingPriceCol = r('Selling_Price');
    const mrpCol = r('MRP');
    const brandCol = r('Brand');
    const productCol = r('Product');
    const platformCol = r('Platform');
    const locationCol = r('Location');
    const salesCol = r('Sales');
    const discountCol = r('Discount');
    const compFlagCol = r('Comp_flag');
    const channelCol = r('channel'); // auto-resolves to 'channel' or 'Channel'
    const webPidCol = r('Web_Pid');
    const dateCol = r('DATE');
    const categoryCol = r('Category');
    const weightCol = r('Weight');
    const listingPercentCol = r('listing_percent');
    const nenoOsaCol = r('neno_osa');
    const denoOsaCol = r('deno_osa');
    const qtySoldCol = r('Qty_Sold');
    const ppuCol = r('PPU');

    let hasSkuPlatform = false;
    let skuPlatformGramCol = null;
    let skuPlatformWebPidCol = null;
    let skuPlatformCols = null;
    try {
        skuPlatformCols = await getTableColumns('rb_sku_platform');
        if (skuPlatformCols && skuPlatformCols.size > 0) {
            hasSkuPlatform = true;
            skuPlatformGramCol = columnExists(skuPlatformCols, 'gram') ? resolveColumn(skuPlatformCols, 'gram')
                : (columnExists(skuPlatformCols, 'weight') ? resolveColumn(skuPlatformCols, 'weight') : null);
            skuPlatformWebPidCol = columnExists(skuPlatformCols, 'web_pid') ? resolveColumn(skuPlatformCols, 'web_pid') : 'web_pid';
        }
    } catch (e) {
        // rb_sku_platform might not exist in some DBs
    }

    const skuPlatformJoin = (() => {
        if (!hasSkuPlatform || !skuPlatformWebPidCol) return '';
        const aggSelects = [`lower(toString(rsp.${skuPlatformWebPidCol})) AS _l_web_pid`];
        if (skuPlatformGramCol) {
            aggSelects.push(`any(rsp.${skuPlatformGramCol}) AS ${skuPlatformGramCol}`);
        }
        ['image_url', 'page_url', 'platform_name'].forEach((col) => {
            if (columnExists(skuPlatformCols, col)) {
                aggSelects.push(`any(rsp.${resolveColumn(skuPlatformCols, col)}) AS ${col}`);
            }
        });
        if (columnExists(skuPlatformCols, 'web_pid')) {
            aggSelects.push(`any(rsp.${skuPlatformWebPidCol}) AS _s_web_pid`);
        }
        return `LEFT JOIN (SELECT ${aggSelects.join(', ')} FROM rb_sku_platform AS rsp GROUP BY _l_web_pid) s ON lower(toString(p.${webPidCol})) = s._l_web_pid`;
    })();

    const hasWeight = columnExists(cols, 'Weight');
    const rawGrammageSql = hasSkuPlatform && skuPlatformGramCol
        ? `if(s.${skuPlatformGramCol} IS NOT NULL AND s.${skuPlatformGramCol} != '', s.${skuPlatformGramCol}, ${hasWeight ? `toString(p.${weightCol})` : "''"})`
        : (hasWeight ? `toString(p.${weightCol})` : `''`);

    const weightExpr = `toFloat64OrZero(extract(${rawGrammageSql}, '^[0-9.]+'))`;
    const weightGramExpr = `if(extract(${rawGrammageSql}, '(?i)([0-9.]+)\\\\s*(?:kg|kilo)') != '', toFloat64OrZero(extract(${rawGrammageSql}, '(?i)([0-9.]+)\\\\s*(?:kg|kilo)')) * 1000, if(extract(${rawGrammageSql}, '(?i)([0-9.]+)\\\\s*(?:lt\\\\b|ltr|litre|liter|l$)') != '', toFloat64OrZero(extract(${rawGrammageSql}, '(?i)([0-9.]+)\\\\s*(?:lt\\\\b|ltr|litre|liter|l$)')) * 1000, if(extract(${rawGrammageSql}, '(?i)([0-9.]+)\\\\s*(?:g|gm|grams?|ml\\\\b)') != '', toFloat64OrZero(extract(${rawGrammageSql}, '(?i)([0-9.]+)\\\\s*(?:g|gm|grams?|ml\\\\b)')), if(extract(${rawGrammageSql}, '(?i)([0-9.]+)\\\\s*pcs?') != '', null, toFloat64OrZero(extract(${rawGrammageSql}, '([0-9.]+)'))))))`;

    const wrap = (col) => `ifNull(toFloat64OrZero(toString(p.${col})), 0)`;

    // Build dynamic PRODUCT_CATEGORY_SQL and CITY_NORMALIZATION_SQL
    const prodCatSql = buildProductCategorySql(categoryCol, brandCol, productCol);
    const p_prodCatSql = buildProductCategorySql(`p.${categoryCol}`, `p.${brandCol}`, `p.${productCol}`);
    const cityNormSql = buildCityNormSql(`p.${locationCol}`);

    return {
        table: 'rb_pdp_olap',
        cols,
        hasWeight,
        hasSkuPlatform,
        skuPlatformCols,
        skuPlatformGramCol,
        skuPlatformWebPidCol,
        skuPlatformJoin,
        rawGrammageSql,
        f: {
            sellingPrice: sellingPriceCol,
            mrp: mrpCol,
            brand: brandCol,
            product: productCol,
            platform: platformCol,
            location: locationCol,
            sales: salesCol,
            discount: discountCol,
            compFlag: compFlagCol,
            channel: channelCol,
            webPid: webPidCol,
            date: dateCol,
            category: categoryCol,
            weight: weightCol,
            listingPercent: listingPercentCol,
            nenoOsa: nenoOsaCol,
            denoOsa: denoOsaCol,
            qtySold: qtySoldCol,
            weightExpr,
            weightGramExpr,
            rawGrammageSql,
            // Wrapped expressions for SQL
            wSellingPrice: wrap(sellingPriceCol),
            wMrp: wrap(mrpCol),
            wSales: wrap(salesCol),
            wQtySold: wrap(qtySoldCol),
            wDiscount: wrap(discountCol),
            wListingPercent: `toFloat64OrZero(toString(p.${listingPercentCol}))`,
            wNenoOsa: wrap(nenoOsaCol),
            wDenoOsa: wrap(denoOsaCol),
            wPpu: wrap(ppuCol),
        },
        prodCatSql,
        p_prodCatSql,
        cityNormSql
    };
}

/**
 * Dynamic schema resolution for rb_brand_ms table.
 */
async function getBrandMsSource() {
    const cols = await getTableColumns('rb_brand_ms');
    const r = (name) => resolveColumn(cols, name);

    return {
        table: 'rb_brand_ms',
        cols,
        f: {
            webPid: r('web_pid'),
            createdOn: r('created_on'),
            sales: r('sales'),
            location: r('location')
        }
    };
}

/**
 * Helper to parse multiselect filter values
 * Handles: arrays, ;; -separated strings (for SKUs that may contain commas),
 * comma-separated strings, or single values.
 *
 * IMPORTANT: When filter values can themselves contain commas (e.g. SKU names),
 * the frontend must join multiple selections with ';;' so we can split safely here.
 * For other filters whose values never contain commas, the legacy ',' delimiter still works.
 *
 * @param {string|array} value - Filter value(s)
 * @returns {array|null} - Array of values or null if empty/All
 */
const parseMultiSelectFilter = (value) => {
    if (!value || value === 'All') return null;
    if (Array.isArray(value)) {
        const filtered = value.filter(v => v && v !== 'All');
        return filtered.length > 0 ? filtered : null;
    }
    if (typeof value === 'string') {
        // Use ;; as delimiter when present (safe for values that contain commas, e.g. SKU names).
        // Fall back to comma for legacy / simple filters.
        const delimiter = value.includes(';;') ? ';;' : ',';
        const filtered = value.split(delimiter).map(v => v.trim()).filter(v => v && v !== 'All');
        return filtered.length > 0 ? filtered : null;
    }
    return [value];
};

/**
 * Dedicated parser for SKU filter values.
 * SKU names can contain commas (e.g. ingredient lists in product titles), so we MUST NOT
 * split by comma.  The frontend joins multiple selected SKUs with ';;'.
 * A single selected SKU is passed as-is (no separator needed).
 *
 * @param {string|string[]} value
 * @returns {string[]|null}
 */
const parseSkuFilter = (value) => {
    if (!value || value === 'All') return null;
    if (Array.isArray(value)) {
        const filtered = value.filter(v => v && v !== 'All');
        return filtered.length > 0 ? filtered : null;
    }
    if (typeof value === 'string') {
        // Split ONLY by ;; — safe even when the individual SKU name contains commas
        const filtered = value.split(';;').map(v => v.trim()).filter(v => v && v !== 'All');
        return filtered.length > 0 ? filtered : null;
    }
    return [value];
};

/**
 * Passes through location filter values as present in the database without aliasing/converting
 */
const normalizeLocations = (locations) => {
    if (!locations) return null;
    const cleaned = locations.map(l => String(l).trim()).filter(Boolean);
    return cleaned.length > 0 ? cleaned : null;
};

/**
 * Normalizes channel names from frontend to match database values
 */
const normalizeChannels = (channels) => {
    if (!channels) return null;
    return channels.map(c => {
        if (c === "Ecommerce" || c === "E-commerce") return "Ecommerce";
        return c;
    });
};

/**
 * Helper to build SQL IN clause for multiselect
 * @param {string} column - Column name
 * @param {array} values - Array of values
 * @returns {string} - SQL condition string
 */
const buildInClause = (column, values) => {
    if (!values || values.length === 0) return null;
    const escaped = values.map(v => `'${escapeStr(v.toLowerCase())}'`).join(',');
    return `lower(${column}) IN (${escaped})`;
};

const buildMslCondition = (mslValue, columnPath = 'p.msl') => {
    const parsed = parseMultiSelectFilter(mslValue);
    if (!parsed || parsed.length === 0) return null;
    if (parsed.includes('1') && !parsed.includes('0')) {
        return `toString(${columnPath}) = '1'`;
    }
    return null;
};

const buildSubBrandCondition = (subBrandValue, pdpCols, columnPrefix = 'p.') => {
    const subBrands = parseMultiSelectFilter(subBrandValue);
    if (!subBrands || subBrands.length === 0) return null;
    const hasSubCol = columnExists(pdpCols, 'sub_brand') || columnExists(pdpCols, 'subbrand');
    if (!hasSubCol) return null;
    const actualSubCol = columnExists(pdpCols, 'sub_brand') ? resolveColumn(pdpCols, 'sub_brand') : resolveColumn(pdpCols, 'subbrand');
    const escaped = subBrands.map(v => `'${escapeStr(v.toLowerCase())}'`).join(',');
    return `lower(trim(BOTH '\t\n ' FROM toString(${columnPrefix}${actualSubCol}))) IN (${escaped})`;
};

const resolveSubCategoryColumn = (pdpCols) => {
    if (!pdpCols || pdpCols.size === 0) return null;
    if (columnExists(pdpCols, 'sub_category')) {
        return resolveColumn(pdpCols, 'sub_category');
    }
    if (columnExists(pdpCols, 'subcategory')) {
        return resolveColumn(pdpCols, 'subcategory');
    }
    return null;
};

const buildSubCategoryCondition = (subCategoryValue, pdpCols, columnPrefix = 'p.') => {
    const subCategories = parseMultiSelectFilter(subCategoryValue);
    if (!subCategories || subCategories.length === 0) return null;
    const actualSubCatCol = resolveSubCategoryColumn(pdpCols);
    if (!actualSubCatCol) return null;
    const escaped = subCategories.map(v => `'${escapeStr(v.toLowerCase())}'`).join(',');
    return `lower(trim(BOTH '\\t\\n\\r ' FROM toString(${columnPrefix}${actualSubCatCol}))) IN (${escaped})`;
};

const buildProductTypeCondition = (productTypeFilter, pdpCols, columnPrefix = 'p.') => {
    const items = parseMultiSelectFilter(productTypeFilter);
    if (!items || items.length === 0) return null;
    const ptCol = columnExists(pdpCols, 'Product_type') ? resolveColumn(pdpCols, 'Product_type') : (columnExists(pdpCols, 'product_type') ? resolveColumn(pdpCols, 'product_type') : 'Product_type');
    const escaped = items.map(v => `'${escapeStr(v.toLowerCase())}'`).join(',');
    return `lower(trim(BOTH '\t\n ' FROM toString(${columnPrefix}${ptCol}))) IN (${escaped})`;
};


/**
 * Get ECP Comparison between two time periods
 * @param {Object} filters - { platform, location, startDate, endDate, compareStartDate, compareEndDate }
 * @returns {Object} { data: [...], filters: {...} }
 */
async function getEcpComparison(filters = {}) {
    console.log('[PricingAnalysisService] getEcpComparison called with filters:', filters);
    const cacheKey = generateCacheKey('pricing_ecp_comparison', filters);

    return await getCachedOrCompute(cacheKey, async () => {
        try {

            // Current period (selected date range)
            const endDate = filters.endDate || dayjs().format('YYYY-MM-DD');
            const startDate = filters.startDate || dayjs().subtract(15, 'days').format('YYYY-MM-DD');

            // Comparison period (previous date range)
            const { prevStart: _cStart, prevEnd: _cEnd } = getComparisonPeriodRange(filters, startDate, endDate);
            const compareStartDate = _cStart.format('YYYY-MM-DD');
            const compareEndDate = _cEnd.format('YYYY-MM-DD');

            const platform = filters.platform || null;
            const location = filters.location || null;
            const channel = filters.channel || null;
            const category = filters.category || null;

            const src = await getPricingSource();
            const f = src.f;
            const gramCol = columnExists(src.cols, 'gram') ? 's.gram' : "''";

            // Build dynamic WHERE conditions
            let whereConditions = [
                `${f.wSellingPrice} > 0`,
                `p.${f.brand} IS NOT NULL`,
                `p.${f.platform} IS NOT NULL`
            ];

            // Platform filter (supports multiselect)
            const platforms = parseMultiSelectFilter(platform);
            if (platforms) {
                whereConditions.push(buildInClause(`p.${f.platform}`, platforms));
            }

            // Location filter (supports multiselect)
            const locations = normalizeLocations(parseMultiSelectFilter(location));
            if (locations) {
                whereConditions.push(buildInClause(`p.${f.location}`, locations));
            }

            const channels = normalizeChannels(parseMultiSelectFilter(channel));
            if (channels) {
                whereConditions.push(buildInClause(`p.${f.channel}`, channels));
            }

            const categories = parseMultiSelectFilter(category);
            if (categories) {
                const escaped = categories.map(v => `'${escapeStr(v.toLowerCase())}'`).join(',');
                whereConditions.push(`lower(${src.p_prodCatSql}) IN (${escaped})`);
            }

            const mslCond = buildMslCondition(filters.msl, `p.${f.msl || 'msl'}`);
            if (mslCond) {
                whereConditions.push(mslCond);
            }

            const subBrandCond = buildSubBrandCondition(filters.subBrand || filters.sub_brand, src.cols, 'p.');
            if (subBrandCond) {
                whereConditions.push(subBrandCond);
            }

            const subCategoryCond = buildSubCategoryCondition(filters.subCategory || filters.sub_category, src.cols, 'p.');
            if (subCategoryCond) {
                whereConditions.push(subCategoryCond);
            }

            const productTypeCond = buildProductTypeCondition(filters.productType || filters.product_type, src.cols, 'p.');
            if (productTypeCond) {
                whereConditions.push(productTypeCond);
            }

            const whereClause = whereConditions.join(' AND ');


            // SQL query to calculate ECP, MRP, and Discount for both periods
            // Join with rb_sku_platform to get pack size (gram)
            const query = `
            WITH comp_avg_ref AS (
                SELECT 
                    ${src.f.platform} as Platform, 
                    ${src.prodCatSql} as Category, 
                    AVG(ifNull(toFloat64OrZero(toString(${src.f.sellingPrice})), 0)) as avg_comp_val_curr,
                    AVG(CASE WHEN ${src.f.date} BETWEEN '${compareStartDate}' AND '${compareEndDate}' THEN ifNull(toFloat64OrZero(toString(${src.f.sellingPrice})), 0) ELSE NULL END) as avg_comp_val_prev
                FROM ${src.table}
                WHERE ${src.f.date} BETWEEN '${compareStartDate}' AND '${endDate}'
                  AND ${src.f.compFlag} = '1'
                  AND ifNull(toFloat64OrZero(toString(${src.f.sellingPrice})), 0) > 0
                GROUP BY Platform, Category
            )
            SELECT
                p.${src.f.brand} AS Brand,
                p.${src.f.product} AS product,
                ${src.hasWeight ? `p.${src.f.weight}` : "'N/A'"} AS pack_size,
                p.${src.f.platform} AS Platform,
                
                -- Current Period Our Metrics
                AVG(CASE WHEN p.${src.f.date} BETWEEN '${startDate}' AND '${endDate}' THEN ifNull(toFloat64OrZero(toString(p.${src.f.sellingPrice})), 0) ELSE NULL END) AS ecp_curr,
                AVG(CASE WHEN p.${src.f.date} BETWEEN '${startDate}' AND '${endDate}' THEN ifNull(toFloat64OrZero(toString(p.${src.f.mrp})), 0) ELSE NULL END) AS mrp_curr,
                (SUM(CASE WHEN p.${src.f.date} BETWEEN '${startDate}' AND '${endDate}' THEN ${f.wMrp} ELSE 0 END) - SUM(CASE WHEN p.${src.f.date} BETWEEN '${startDate}' AND '${endDate}' THEN ${f.wSellingPrice} ELSE 0 END)) / NULLIF(SUM(CASE WHEN p.${src.f.date} BETWEEN '${startDate}' AND '${endDate}' THEN ${f.wMrp} ELSE 0 END), 0) * 100 AS discount_curr,
                any(c.avg_comp_val_curr) as comp_avg_curr,

                -- Previous Period Our Metrics
                AVG(CASE WHEN p.${src.f.date} BETWEEN '${compareStartDate}' AND '${compareEndDate}' THEN ifNull(toFloat64OrZero(toString(p.${src.f.sellingPrice})), 0) ELSE NULL END) AS ecp_prev,
                AVG(CASE WHEN p.${src.f.date} BETWEEN '${compareStartDate}' AND '${compareEndDate}' THEN ifNull(toFloat64OrZero(toString(p.${src.f.mrp})), 0) ELSE NULL END) AS mrp_prev,
                (SUM(CASE WHEN p.${src.f.date} BETWEEN '${compareStartDate}' AND '${compareEndDate}' THEN ${f.wMrp} ELSE 0 END) - SUM(CASE WHEN p.${src.f.date} BETWEEN '${compareStartDate}' AND '${compareEndDate}' THEN ${f.wSellingPrice} ELSE 0 END)) / NULLIF(SUM(CASE WHEN p.${src.f.date} BETWEEN '${compareStartDate}' AND '${compareEndDate}' THEN ${f.wMrp} ELSE 0 END), 0) * 100 AS discount_prev,
                any(c.avg_comp_val_prev) as comp_avg_prev
            FROM ${src.table} p
            LEFT JOIN rb_sku_platform s ON p.${f.webPid} = s.web_pid
            LEFT JOIN comp_avg_ref c ON p.${src.f.platform} = c.Platform AND ${src.p_prodCatSql} = c.Category
            WHERE p.${src.f.date} BETWEEN '${compareStartDate}' AND '${endDate}'
              AND p.${src.f.brand} IS NOT NULL
              AND p.${src.f.brand} != ''
              AND p.${src.f.compFlag} = '0'
              AND ${whereClause}
            GROUP BY Brand, product, pack_size, Platform
            HAVING ecp_prev IS NOT NULL AND ecp_curr IS NOT NULL
            ORDER BY Brand, product
            `;

            console.log('[PricingAnalysisService] Executing enhanced ECP comparison query...');
            const queryStart = Date.now();

            const results = await queryClickHouse(query);


            console.log(`[PricingAnalysisService] Query completed in ${Date.now() - queryStart}ms, found ${results?.length || 0} results`);

            // Process results and add trend labels
            const data = (results || []).map(row => {
                const ecpPrev = parseFloat(row.ecp_prev) || 0;
                const ecpCurr = parseFloat(row.ecp_curr) || 0;
                const mrpCurr = parseFloat(row.mrp_curr) || 0;
                const mrpPrev = parseFloat(row.mrp_prev) || 0;
                const discountCurr = parseFloat(row.discount_curr) || 0;
                const discountPrev = parseFloat(row.discount_prev) || 0;

                const change = ecpCurr - ecpPrev;
                const changePercent = ecpPrev > 0 ? ((change / ecpPrev) * 100) : 0;

                // Label as "up" if ecp_curr increased, "down" if decreased
                let trend = 'neutral';
                if (change > 0) {
                    trend = 'up';
                } else if (change < 0) {
                    trend = 'down';
                }

                // Calculate RPI: Our Brand SP / Competition Brand SP
                // In product-level comparison, we compare this specific SKU against the average of competitors in the same context
                // However, for SKU-level, we might want to keep SP/MRP if it's more relevant?
                // The user requested RPI as Our Brand / Competition Price.
                // In getEcpComparison, we have brand/product rows.
                // We will use SP / MRP for SKU-level as a baseline or implement a competition comparison if possible.
                // Given the request, I will use SP/MRP for individual SKU items but global RPI for brand overview.
                // Actually, if it's a "Pricing Overview" segment change, I should focus on the aggregate KPIs first.
                // But let's stay consistent.
                const compAvgPrev = parseFloat(row.comp_avg_prev) || 0;
                const rpiPrev = compAvgPrev > 0 ? (ecpPrev / compAvgPrev) : 1.0;

                const compAvgCurr = parseFloat(row.comp_avg_curr) || 0;
                const rpiCurr = compAvgCurr > 0 ? (ecpCurr / compAvgCurr) : 1.0;

                return {
                    brand: row.Brand,
                    product: row.product,
                    packSize: row.pack_size || 'N/A',
                    platform: row.Platform,
                    ecp_prev: ecpPrev,
                    ecp_curr: ecpCurr,
                    mrp_prev: mrpPrev,
                    mrp_curr: mrpCurr,
                    discount_prev: discountPrev,
                    discount_curr: discountCurr,
                    rpi_prev: parseFloat(rpiPrev.toFixed(2)),
                    rpi_curr: parseFloat(rpiCurr.toFixed(2)),
                    trend,
                    change: parseFloat(change.toFixed(2)),
                    changePercent: parseFloat(changePercent.toFixed(2)),
                    discountChange: parseFloat((discountCurr - discountPrev).toFixed(1)),
                    rpiChange: parseFloat((rpiCurr - rpiPrev).toFixed(2)),
                    topCities: []
                };
            });

            // Populate topCities for top items to avoid huge data transfer
            // We'll pick top 20 gainers and top 20 drainers overall to enrich
            const topGainers = [...data].sort((a, b) => b.changePercent - a.changePercent).slice(0, 20);
            const topDrainers = [...data].sort((a, b) => a.changePercent - b.changePercent).slice(0, 20);
            const topProducts = [...new Set([...topGainers, ...topDrainers].map(p => p.product))];

            if (topProducts.length > 0) {
                try {
                    const scanMinDate = compareStartDate < startDate ? compareStartDate : startDate;
                    const scanMaxDate = compareEndDate > endDate ? compareEndDate : endDate;
                    const productEscaped = topProducts.map(p => `'${escapeStr(p)}'`).join(',');
                    const cityQuery = `
                        SELECT
                            p.${f.product} as product,
                            p.${f.location} as city,
                            ROUND(
                                SUM(CASE WHEN p.${f.date} BETWEEN '${compareStartDate}' AND '${compareEndDate}' THEN ${f.wSellingPrice} ELSE 0 END)
                                / NULLIF(COUNT(CASE WHEN p.${f.date} BETWEEN '${compareStartDate}' AND '${compareEndDate}' AND ${f.wSellingPrice} > 0 THEN 1 END), 0),
                                2
                            ) AS ecp_prev,
                            ROUND(
                                SUM(CASE WHEN p.${f.date} BETWEEN '${startDate}' AND '${endDate}' THEN ${f.wSellingPrice} ELSE 0 END)
                                / NULLIF(COUNT(CASE WHEN p.${f.date} BETWEEN '${startDate}' AND '${endDate}' AND ${f.wSellingPrice} > 0 THEN 1 END), 0),
                                2
                            ) AS ecp_curr,
                            ROUND(
                                (SUM(CASE WHEN p.${f.date} BETWEEN '${startDate}' AND '${endDate}' THEN ${f.wMrp} ELSE 0 END) - SUM(CASE WHEN p.${f.date} BETWEEN '${startDate}' AND '${endDate}' THEN ${f.wSellingPrice} ELSE 0 END)) / NULLIF(SUM(CASE WHEN p.${f.date} BETWEEN '${startDate}' AND '${endDate}' THEN ${f.wMrp} ELSE 0 END), 0) * 100,
                                2
                            ) AS discount_curr
                        FROM ${src.table} p
                        WHERE p.${f.date} BETWEEN '${scanMinDate}' AND '${scanMaxDate}'
                          AND p.${f.product} IN (${productEscaped})
                          ${platforms ? `AND ${buildInClause(`p.${f.platform}`, platforms)}` : ''}
                          ${locations ? `AND ${buildInClause(`p.${f.location}`, locations)}` : ''}
                          ${channels ? `AND ${buildInClause(`p.${f.channel}`, channels)}` : ''}
                          ${categories ? `AND ${src.p_prodCatSql} IN (${categories.map(v => `'${escapeStr(v)}'`).join(',')})` : ''}
                          ${subCategoryCond ? `AND ${subCategoryCond}` : ''}
                        GROUP BY p.${f.product}, p.${f.location}
                        HAVING ecp_prev IS NOT NULL AND ecp_curr IS NOT NULL
                    `;

                    const cityResults = await queryClickHouse(cityQuery);

                    // Group city impacts by product
                    const cityImpactMap = {};
                    cityResults.forEach(r => {
                        if (!cityImpactMap[r.product]) cityImpactMap[r.product] = [];

                        const cp = parseFloat(r.ecp_prev);
                        const cc = parseFloat(r.ecp_curr);
                        const chg = cc - cp;
                        const pct = cp > 0 ? ((chg / cp) * 100).toFixed(1) : 0;

                        cityImpactMap[r.product].push({
                            city: r.city,
                            metric: `ECP ₹${cc.toFixed(0)}`,
                            change: `${chg > 0 ? '+' : ''}${pct}%`
                        });
                    });

                    // Assign top cities (sorted by magnitude of change)
                    data.forEach(item => {
                        if (cityImpactMap[item.product]) {
                            item.topCities = cityImpactMap[item.product]
                                .sort((a, b) => Math.abs(parseFloat(b.change)) - Math.abs(parseFloat(a.change)))
                                .slice(0, 2);
                        }
                    });
                } catch (cityError) {
                    console.error('[PricingAnalysisService] Error fetching city impacts:', cityError);
                }
            }

            console.log(`[PricingAnalysisService] Returning ${data.length} ECP comparison records`);

            return {
                success: true,
                data,
                filters: {
                    startDate,
                    endDate,
                    compareStartDate,
                    compareEndDate,
                    platform: platform || 'All',
                    location: location || 'All'
                },
                summary: {
                    total: data.length,
                    upCount: data.filter(d => d.trend === 'up').length,
                    downCount: data.filter(d => d.trend === 'down').length,
                    neutralCount: data.filter(d => d.trend === 'neutral').length
                }
            };

        } catch (error) {
            console.error('[PricingAnalysisService] Error in getEcpComparison:', error);
            return {
                success: false,
                data: [],
                error: error.message,
                filters: {
                    startDate: filters.startDate,
                    endDate: filters.endDate,
                    compareStartDate: filters.compareStartDate,
                }
            };
        }
    }, CACHE_TTL.ONE_HOUR);
}

/**
 * Get Pricing KPIs based on formulas:
 * Discount = (MRP - SP)/MRP
 * Weighted Discount = Discount * Offtake share (Sales)
 * Price Per Unit = Price / Grammage
 * RPI = Pricing Index (SP / MRP)
 * @param {Object} filters
 */
async function getPricingKpis(filters = {}) {
    console.log('[PricingAnalysisService] getPricingKpis called with filters:', filters);
    const cacheKey = generateCacheKey('pricing_kpis', filters);

    return await getCachedOrCompute(cacheKey, async () => {
        try {
            const endDate = filters.endDate || dayjs().format('YYYY-MM-DD');
            const startDate = filters.startDate || dayjs().startOf('month').format('YYYY-MM-DD');

            // Comparison period (previous date range)
            const { prevStart: _cStart, prevEnd: _cEnd } = getComparisonPeriodRange(filters, startDate, endDate);
            const compareStartDate = _cStart.format('YYYY-MM-DD');
            const compareEndDate = _cEnd.format('YYYY-MM-DD');

            const platform = filters.platform || null;
            const location = filters.location || null;
            const brand = filters.brand || null;
            const category = filters.category || null;
            const channel = filters.channel || null;

            const src = await getPricingSource();
            const f = src.f;

            let whereConditions = [];

            const platforms = parseMultiSelectFilter(platform);
            if (platforms) whereConditions.push(buildInClause(`p.${f.platform}`, platforms));

            const locations = normalizeLocations(parseMultiSelectFilter(location));
            if (locations) whereConditions.push(buildInClause(`p.${f.location}`, locations));

            const brands = parseMultiSelectFilter(brand);
            // ✅ Removed Brand from WHERE clause to allow RPI comparison against all Competitors (p.Comp_flag = 1)
            // Brand filters will be applied inside CASE statements for individual KPIs
            // if (brands) whereConditions.push(buildInClause(`p.${f.brand}`, brands));

            const categories = parseMultiSelectFilter(category);
            if (categories) {
                const escaped = categories.map(v => `'${escapeStr(v.toLowerCase())}'`).join(',');
                whereConditions.push(`lower(${src.p_prodCatSql}) IN (${escaped})`);
            }

            const channels = normalizeChannels(parseMultiSelectFilter(channel));
            if (channels) whereConditions.push(buildInClause(`p.${f.channel}`, channels));

            const mslCond = buildMslCondition(filters.msl, `p.${f.msl || 'msl'}`);
            if (mslCond) {
                whereConditions.push(mslCond);
            }

            const sapCodes = parseMultiSelectFilter(filters.sapCode || filters.skuCode);
            if (sapCodes) {
                const pdpCols = await getTableColumns(src.table);
                const sapCol = columnExists(pdpCols, 'sap_code') ? resolveColumn(pdpCols, 'sap_code') : (columnExists(pdpCols, 'Web_Pid') ? resolveColumn(pdpCols, 'Web_Pid') : (f.skuCode || 'sku_code'));
                whereConditions.push(buildInClause(`p.${sapCol}`, sapCodes));
            }

            const subBrandCond = buildSubBrandCondition(filters.subBrand || filters.sub_brand, src.cols, 'p.');
            if (subBrandCond) {
                whereConditions.push(subBrandCond);
            }

            const subCategoryCond = buildSubCategoryCondition(filters.subCategory || filters.sub_category, src.cols, 'p.');
            if (subCategoryCond) {
                whereConditions.push(subCategoryCond);
            }

            const productTypeCond = buildProductTypeCondition(filters.productType || filters.product_type, src.cols, 'p.');
            if (productTypeCond) {
                whereConditions.push(productTypeCond);
            }

            const whereClause = whereConditions.length > 0 ? whereConditions.join(' AND ') : '1=1';

            const brandCondition = brands ? buildInClause(`p.${f.brand}`, brands) : `p.${f.compFlag} = '0'`;
            const scanMinDate = (compareStartDate && compareStartDate < startDate) ? compareStartDate : startDate;
            const scanMaxDate = (compareEndDate && compareEndDate > endDate) ? compareEndDate : endDate;

            const query = `
            SELECT
                -- Current Period Our Brands Metrics (Filtered by selected Brands or all Our Brands)
                (SUM(CASE WHEN p.${f.date} BETWEEN '${startDate}' AND '${endDate}' AND ${f.wMrp} > 0 AND ${brandCondition} THEN ${f.wMrp} ELSE 0 END) - SUM(CASE WHEN p.${f.date} BETWEEN '${startDate}' AND '${endDate}' AND ${f.wMrp} > 0 AND ${brandCondition} THEN ${f.wSellingPrice} ELSE 0 END)) / NULLIF(SUM(CASE WHEN p.${f.date} BETWEEN '${startDate}' AND '${endDate}' AND ${f.wMrp} > 0 AND ${brandCondition} THEN ${f.wMrp} ELSE 0 END), 0) * 100 AS discount_curr,
                
                SUM(CASE WHEN p.${f.date} BETWEEN '${startDate}' AND '${endDate}' 
                         AND ${brandCondition}
                    THEN ((${f.wMrp} - ${f.wSellingPrice}) / NULLIF(${f.wMrp}, 0)) * ${f.wSales} 
                    ELSE 0 END) / 
                NULLIF(SUM(CASE WHEN p.${f.date} BETWEEN '${startDate}' AND '${endDate}' AND ${brandCondition} THEN ${f.wSales} ELSE 0 END), 0) * 100 AS weighted_discount_curr,
                
                AVG(CASE WHEN p.${f.date} BETWEEN '${startDate}' AND '${endDate}' 
                         AND ${f.wPpu} > 0 
                         AND ${brandCondition}
                    THEN ${f.wPpu} 
                    ELSE NULL END) AS price_per_unit_curr,
                
                -- ✅ NEW RPI Logic: Our Brand SP / Competition Brand SP
                (
                    AVG(CASE WHEN p.${f.date} BETWEEN '${startDate}' AND '${endDate}' AND ${brandCondition} THEN ${f.wSellingPrice} ELSE NULL END)
                    /
                    NULLIF(AVG(CASE WHEN p.${f.date} BETWEEN '${startDate}' AND '${endDate}' AND p.${f.compFlag} = '1' THEN ${f.wSellingPrice} ELSE NULL END), 0)
                ) AS rpi_curr,
                         AVG(CASE WHEN p.${f.date} BETWEEN '${startDate}' AND '${endDate}' 
                         AND ${brandCondition}
                         AND ${f.wSellingPrice} > 0
                         AND ${f.wNenoOsa} > 0
                    THEN ${f.wSellingPrice} 
                    ELSE NULL END) AS asp_curr,

                AVG(CASE WHEN p.${f.date} BETWEEN '${startDate}' AND '${endDate}' 
                         AND ${brandCondition}
                         AND ${f.wMrp} > 0
                    THEN ${f.wMrp} 
                    ELSE NULL END) AS mrp_curr,

                -- Previous Period
                (SUM(CASE WHEN p.${f.date} BETWEEN '${compareStartDate}' AND '${compareEndDate}' AND ${f.wMrp} > 0 AND ${brandCondition} THEN ${f.wMrp} ELSE 0 END) - SUM(CASE WHEN p.${f.date} BETWEEN '${compareStartDate}' AND '${compareEndDate}' AND ${f.wMrp} > 0 AND ${brandCondition} THEN ${f.wSellingPrice} ELSE 0 END)) / NULLIF(SUM(CASE WHEN p.${f.date} BETWEEN '${compareStartDate}' AND '${compareEndDate}' AND ${f.wMrp} > 0 AND ${brandCondition} THEN ${f.wMrp} ELSE 0 END), 0) * 100 AS discount_prev,
                
                SUM(CASE WHEN p.${f.date} BETWEEN '${compareStartDate}' AND '${compareEndDate}' 
                         AND ${brandCondition}
                    THEN ((${f.wMrp} - ${f.wSellingPrice}) / NULLIF(${f.wMrp}, 0)) * ${f.wSales} 
                    ELSE 0 END) / 
                NULLIF(SUM(CASE WHEN p.${f.date} BETWEEN '${compareStartDate}' AND '${compareEndDate}' AND ${brandCondition} THEN ${f.wSales} ELSE 0 END), 0) * 100 AS weighted_discount_prev,
                
                AVG(CASE WHEN p.${f.date} BETWEEN '${compareStartDate}' AND '${compareEndDate}' 
                         AND ${f.wPpu} > 0 
                         AND ${brandCondition}
                    THEN ${f.wPpu} 
                    ELSE NULL END) AS price_per_unit_prev,
                
                -- ✅ NEW RPI Logic (Previous Period)
                (
                    AVG(CASE WHEN p.${f.date} BETWEEN '${compareStartDate}' AND '${compareEndDate}' AND ${brandCondition} THEN ${f.wSellingPrice} ELSE NULL END)
                    /
                    NULLIF(AVG(CASE WHEN p.${f.date} BETWEEN '${compareStartDate}' AND '${compareEndDate}' AND p.${f.compFlag} = '1' THEN ${f.wSellingPrice} ELSE NULL END), 0)
                ) AS rpi_prev,
                
                AVG(CASE WHEN p.${f.date} BETWEEN '${compareStartDate}' AND '${compareEndDate}' 
                         AND ${brandCondition}
                         AND ${f.wSellingPrice} > 0
                         AND ${f.wNenoOsa} > 0
                    THEN ${f.wSellingPrice} 
                    ELSE NULL END) AS asp_prev,

                AVG(CASE WHEN p.${f.date} BETWEEN '${compareStartDate}' AND '${compareEndDate}' 
                         AND ${brandCondition}
                         AND ${f.wMrp} > 0
                    THEN ${f.wMrp} 
                    ELSE NULL END) AS mrp_prev

            FROM ${src.table} p
            WHERE p.${f.date} BETWEEN '${compareStartDate}' AND '${endDate}'
              AND ${whereClause}
            `;

            const trendQuery = `
            SELECT 
                p.${f.date} AS date,
                (SUM(CASE WHEN ${f.wMrp} > 0 AND ${brandCondition} THEN ${f.wMrp} ELSE 0 END) - SUM(CASE WHEN ${f.wMrp} > 0 AND ${brandCondition} THEN ${f.wSellingPrice} ELSE 0 END)) / NULLIF(SUM(CASE WHEN ${f.wMrp} > 0 AND ${brandCondition} THEN ${f.wMrp} ELSE 0 END), 0) * 100 AS discount_curr,
                
                SUM(CASE WHEN ${brandCondition} THEN ((${f.wMrp} - ${f.wSellingPrice}) / NULLIF(${f.wMrp}, 0)) * ${f.wSales} ELSE 0 END) / NULLIF(SUM(CASE WHEN ${brandCondition} THEN ${f.wSales} ELSE 0 END), 0) * 100 AS weighted_discount_curr,
                
                AVG(CASE WHEN ${f.wPpu} > 0 AND ${brandCondition} THEN ${f.wPpu} ELSE NULL END) AS price_per_unit_curr,
                
                AVG(CASE WHEN ${brandCondition} AND ${f.wSellingPrice} > 0 AND ${f.wNenoOsa} > 0 THEN ${f.wSellingPrice} ELSE NULL END) AS asp_curr,

                AVG(CASE WHEN ${brandCondition} AND ${f.wMrp} > 0 THEN ${f.wMrp} ELSE NULL END) AS mrp_curr
            FROM ${src.table} p
            WHERE p.${f.date} BETWEEN '${startDate}' AND '${endDate}'
              AND ${whereClause}
            GROUP BY p.${f.date}
            ORDER BY p.${f.date} ASC
            `;

            console.log('[PricingAnalysisService] Executing KPI query and Trend Query...');
            const [results, trendResults] = await Promise.all([
                queryClickHouse(query),
                queryClickHouse(trendQuery)
            ]);

            if (!results || results.length === 0) {
                return { success: false, data: null };
            }

            const r = results[0];

            const formatVal = (val) => {
                if (val === null || val === undefined) return null;
                const parsed = parseFloat(val);
                return isNaN(parsed) ? null : parsed;
            };
            const calcChange = (curr, prev) => {
                if (curr === null || prev === null || curr === undefined || prev === undefined) return null;
                return (prev > 0 ? ((curr - prev) / prev) * 100 : 0);
            };
            const calcPointsChange = (curr, prev) => {
                if (curr === null || prev === null || curr === undefined || prev === undefined) return null;
                return curr - prev;
            };

            const discountTrend = [];
            const weightedDiscountTrend = [];
            const aspTrend = [];
            const mrpTrend = [];
            const trendDates = [];

            if (trendResults && trendResults.length > 0) {
                trendResults.forEach(row => {
                    const formattedDate = row.date ? dayjs(row.date).format('DD MMM YYYY') : '';
                    discountTrend.push({
                        value: formatVal(row.discount_curr),
                        label: formattedDate,
                        date: row.date
                    });
                    weightedDiscountTrend.push({
                        value: formatVal(row.weighted_discount_curr),
                        label: formattedDate,
                        date: row.date
                    });
                    aspTrend.push({
                        value: formatVal(row.asp_curr),
                        label: formattedDate,
                        date: row.date
                    });
                    mrpTrend.push({
                        value: formatVal(row.mrp_curr),
                        label: formattedDate,
                        date: row.date
                    });
                    trendDates.push(formattedDate);
                });
            }

            const data = {
                discount: {
                    value: formatVal(r.discount_curr),
                    prev: formatVal(r.discount_prev),
                    change: calcPointsChange(formatVal(r.discount_curr), formatVal(r.discount_prev)),
                    sparklineData: discountTrend,
                    dates: trendDates
                },
                weightedDiscount: {
                    value: formatVal(r.weighted_discount_curr),
                    prev: formatVal(r.weighted_discount_prev),
                    change: calcPointsChange(formatVal(r.weighted_discount_curr), formatVal(r.weighted_discount_prev)),
                    sparklineData: weightedDiscountTrend,
                    dates: trendDates
                },
                pricePerUnit: {
                    value: formatVal(r.price_per_unit_curr),
                    prev: formatVal(r.price_per_unit_prev),
                    change: calcChange(formatVal(r.price_per_unit_curr), formatVal(r.price_per_unit_prev))
                },
                // rpi: {
                //     value: formatVal(r.rpi_curr),
                //     prev: formatVal(r.rpi_prev),
                //     change: calcChange(formatVal(r.rpi_curr), formatVal(r.rpi_prev))
                // },
                asp: {
                    value: formatVal(r.asp_curr),
                    prev: formatVal(r.asp_prev),
                    change: calcChange(formatVal(r.asp_curr), formatVal(r.asp_prev)),
                    sparklineData: aspTrend,
                    dates: trendDates
                },
                mrp: {
                    value: formatVal(r.mrp_curr),
                    prev: formatVal(r.mrp_prev),
                    change: calcChange(formatVal(r.mrp_curr), formatVal(r.mrp_prev)),
                    sparklineData: mrpTrend,
                    dates: trendDates
                }
            };

            return { success: true, data };
        } catch (error) {
            console.error('[PricingAnalysisService] Error in getPricingKpis:', error);
            return { success: false, error: error.message };
        }
    }, CACHE_TTL.ONE_HOUR);
}

/**
 * Get Pricing Insights (Price Drops & Hikes for My SKUs and Competitors)
 */
async function getPricingInsights(filters = {}) {
    console.log('[PricingAnalysisService] getPricingInsights called with filters:', filters);
    const cacheKey = generateCacheKey('pricing_insights', filters);

    // return await getCachedOrCompute(cacheKey, async () => {
    return await (async () => {
        try {
            const endDate = filters.endDate || dayjs().format('YYYY-MM-DD');
            const startDate = filters.startDate || dayjs().subtract(15, 'days').format('YYYY-MM-DD');

            // Comparison period (previous date range)
            const { prevStart: _cStart, prevEnd: _cEnd } = getComparisonPeriodRange(filters, startDate, endDate);
            const compareStartDate = _cStart.format('YYYY-MM-DD');
            const compareEndDate = _cEnd.format('YYYY-MM-DD');

            const platform = filters.platform || null;
            const location = filters.location || null;
            const brand = filters.brand || null;
            const category = filters.category || null;
            const channel = filters.channel || null;

            const src = await getPricingSource();
            const f = src.f;

            let whereConditions = [
                `${f.wSellingPrice} > 0`,
                `p.${f.brand} IS NOT NULL`
            ];

            const platforms = parseMultiSelectFilter(platform);
            if (platforms) whereConditions.push(buildInClause(`p.${f.platform}`, platforms));

            const locations = normalizeLocations(parseMultiSelectFilter(location));
            if (locations) whereConditions.push(buildInClause(`p.${f.location}`, locations));

            const brands = parseMultiSelectFilter(brand);
            if (brands) whereConditions.push(buildInClause(`p.${f.brand}`, brands));

            const categories = parseMultiSelectFilter(category);
            if (categories) whereConditions.push(`${src.p_prodCatSql} IN (${categories.map(v => `'${escapeStr(v)}'`).join(',')})`);

            const channels = normalizeChannels(parseMultiSelectFilter(channel));
            if (channels) whereConditions.push(buildInClause(`p.${f.channel}`, channels));

            const mslCond = buildMslCondition(filters.msl, `p.${f.msl || 'msl'}`);
            if (mslCond) whereConditions.push(mslCond);

            const sapCodes = parseMultiSelectFilter(filters.sapCode || filters.skuCode);
            if (sapCodes) {
                const pdpCols = await getTableColumns(src.table);
                const sapCol = columnExists(pdpCols, 'sap_code') ? resolveColumn(pdpCols, 'sap_code') : (columnExists(pdpCols, 'Web_Pid') ? resolveColumn(pdpCols, 'Web_Pid') : (f.skuCode || 'sku_code'));
                whereConditions.push(buildInClause(`p.${sapCol}`, sapCodes));
            }

            const subBrandCond = buildSubBrandCondition(filters.subBrand || filters.sub_brand, src.cols, 'p.');
            if (subBrandCond) whereConditions.push(subBrandCond);

            const subCategoryCond = buildSubCategoryCondition(filters.subCategory || filters.sub_category, src.cols, 'p.');
            if (subCategoryCond) whereConditions.push(subCategoryCond);

            const productTypeCond = buildProductTypeCondition(filters.productType || filters.product_type, src.cols, 'p.');
            if (productTypeCond) whereConditions.push(productTypeCond);

            const whereClause = whereConditions.join(' AND ');

            // Comp_flag = 0 means My SKUs, 1 means Competitor
            // We calculate Average Discount change per SKU
            const query = `
            SELECT
                p.${f.brand} AS Brand,
                p.${f.product} AS Product,
                ${src.prodCatSql} AS Category,
                p.${f.compFlag} AS Comp_flag,
                p.${f.platform} AS Platform,
                (SUM(CASE WHEN p.${f.date} BETWEEN '${startDate}' AND '${endDate}' AND ${f.wMrp} > 0 THEN ${f.wMrp} ELSE 0 END) - SUM(CASE WHEN p.${f.date} BETWEEN '${startDate}' AND '${endDate}' AND ${f.wMrp} > 0 THEN ${f.wSellingPrice} ELSE 0 END)) / NULLIF(SUM(CASE WHEN p.${f.date} BETWEEN '${startDate}' AND '${endDate}' AND ${f.wMrp} > 0 THEN ${f.wMrp} ELSE 0 END), 0) * 100 AS discount_curr,
                AVG(CASE WHEN p.${f.date} BETWEEN '${startDate}' AND '${endDate}'
                    THEN ${f.wSellingPrice}
                    ELSE NULL END) AS sp_curr,
                AVG(CASE WHEN p.${f.date} BETWEEN '${startDate}' AND '${endDate}'
                    THEN ${f.wListingPercent}
                    ELSE NULL END) AS listing_curr,
                (SUM(CASE WHEN p.${f.date} BETWEEN '${startDate}' AND '${endDate}' THEN ${f.wNenoOsa} ELSE 0 END) / 
                 NULLIF(SUM(CASE WHEN p.${f.date} BETWEEN '${startDate}' AND '${endDate}' THEN ${f.wDenoOsa} ELSE 0 END), 0)) * 100 AS osa_curr,
                
                -- Offtakes calculation: SUM(Sales)
                SUM(CASE WHEN p.${f.date} BETWEEN '${startDate}' AND '${endDate}' THEN ${f.wSales} ELSE 0 END) AS offtakes_curr,
                
                (SUM(CASE WHEN p.${f.date} BETWEEN '${compareStartDate}' AND '${compareEndDate}' AND ${f.wMrp} > 0 THEN ${f.wMrp} ELSE 0 END) - SUM(CASE WHEN p.${f.date} BETWEEN '${compareStartDate}' AND '${compareEndDate}' AND ${f.wMrp} > 0 THEN ${f.wSellingPrice} ELSE 0 END)) / NULLIF(SUM(CASE WHEN p.${f.date} BETWEEN '${compareStartDate}' AND '${compareEndDate}' AND ${f.wMrp} > 0 THEN ${f.wMrp} ELSE 0 END), 0) * 100 AS discount_prev,
                AVG(CASE WHEN p.${f.date} BETWEEN '${compareStartDate}' AND '${compareEndDate}'
                    THEN ${f.wSellingPrice}
                    ELSE NULL END) AS sp_prev
            FROM ${src.table} p
            WHERE p.${f.date} BETWEEN '${compareStartDate}' AND '${endDate}'
              AND ${whereClause}
            GROUP BY p.${f.brand}, p.${f.product}, Category, p.${f.compFlag}, Platform
            HAVING sp_curr IS NOT NULL AND sp_prev IS NOT NULL AND discount_curr IS NOT NULL AND discount_prev IS NOT NULL
            `;

            const computePricingDeltas = (row) => {
                const dc = parseFloat(row.discount_curr) || 0;
                const dp = parseFloat(row.discount_prev) || 0;
                const spCurr = parseFloat(row.sp_curr) || 0;
                const spPrev = parseFloat(row.sp_prev) || 0;
                const discountChange = dc - dp; // positive = discount increased, negative = discount decreased
                const priceChangePct = (spPrev > 0 && spCurr > 0)
                    ? ((spCurr - spPrev) / spPrev) * 100
                    : -discountChange;
                return { dc, discountChange, priceChangePct };
            };

            console.log('[PricingAnalysisService] Executing Insights query...');
            const results = await queryClickHouse(query);

            const processed = (results || []).map(r => {
                const { dc, discountChange, priceChangePct } = computePricingDeltas(r);
                return {
                    brand: r.Brand,
                    title: r.Product,
                    cat: r.Category || "Uncategorized",
                    platform: r.Platform,
                    isMySku: parseInt(r.Comp_flag) === 0,
                    discount: dc,
                    delta: parseFloat(priceChangePct.toFixed(2)),
                    discountDelta: parseFloat((-discountChange).toFixed(2)),
                    listing: parseFloat(parseFloat(r.listing_curr || 0).toFixed(1)),
                    osa: parseFloat(parseFloat(r.osa_curr || 0).toFixed(1)),
                    offtakes: parseFloat(parseFloat(r.offtakes_curr || 0).toFixed(0))
                };
            }).filter(r => Math.abs(r.delta) >= 0.1); // Only significant Selling Price changes

            // Sort by absolute Selling Price % change
            processed.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));

            // Price Drop = delta < 0 (Selling Price dropped)
            // Price Hike = delta > 0 (Selling Price increased)
            // Limit to top 5 as requested
            const my_skus_drop = processed.filter(r => r.isMySku && r.delta < 0).slice(0, 5);
            const my_skus_hike = processed.filter(r => r.isMySku && r.delta > 0).slice(0, 5);
            const comp_skus_drop = processed.filter(r => !r.isMySku && r.delta < 0).slice(0, 5);
            const comp_skus_hike = processed.filter(r => !r.isMySku && r.delta > 0).slice(0, 5);

            const allTopSkus = [...my_skus_drop, ...my_skus_hike, ...comp_skus_drop, ...comp_skus_hike];
            const productsList = allTopSkus.map(s => s.title);

            let cityDataMap = {};
            // Initialize cityDataMap for all products to prevent crashes
            allTopSkus.forEach(s => { cityDataMap[`${s.platform}|${s.title}`] = []; });
            if (productsList.length > 0) {
                const productEscaped = productsList.map(p => `'${escapeStr(p)}'`).join(',');
                const cityQuery = `
                    SELECT
                        p.${f.product} as product,
                        p.${f.platform} as platform,
                        p.${f.location} as city,
                        (SUM(CASE WHEN p.${f.date} BETWEEN '${startDate}' AND '${endDate}' AND ${f.wMrp} > 0 THEN ${f.wMrp} ELSE 0 END) - SUM(CASE WHEN p.${f.date} BETWEEN '${startDate}' AND '${endDate}' AND ${f.wMrp} > 0 THEN ${f.wSellingPrice} ELSE 0 END)) / NULLIF(SUM(CASE WHEN p.${f.date} BETWEEN '${startDate}' AND '${endDate}' AND ${f.wMrp} > 0 THEN ${f.wMrp} ELSE 0 END), 0) * 100 AS discount_curr,
                        AVG(CASE WHEN p.${f.date} BETWEEN '${startDate}' AND '${endDate}'
                            THEN ${f.wSellingPrice}
                            ELSE NULL END) AS sp_curr,
                        AVG(CASE WHEN p.${f.date} BETWEEN '${startDate}' AND '${endDate}'
                            THEN ${f.wListingPercent}
                            ELSE NULL END) AS listing_curr,
                        (SUM(CASE WHEN p.${f.date} BETWEEN '${startDate}' AND '${endDate}' THEN ${f.wNenoOsa} ELSE 0 END) / 
                         NULLIF(SUM(CASE WHEN p.${f.date} BETWEEN '${startDate}' AND '${endDate}' THEN ${f.wDenoOsa} ELSE 0 END), 0)) * 100 AS osa_curr,
                        
                        -- Offtakes calculation: SUM(Sales)
                        SUM(CASE WHEN p.${f.date} BETWEEN '${startDate}' AND '${endDate}' THEN ${f.wSales} ELSE 0 END) AS offtakes_curr,

                        (SUM(CASE WHEN p.${f.date} BETWEEN '${compareStartDate}' AND '${compareEndDate}' AND ${f.wMrp} > 0 THEN ${f.wMrp} ELSE 0 END) - SUM(CASE WHEN p.${f.date} BETWEEN '${compareStartDate}' AND '${compareEndDate}' AND ${f.wMrp} > 0 THEN ${f.wSellingPrice} ELSE 0 END)) / NULLIF(SUM(CASE WHEN p.${f.date} BETWEEN '${compareStartDate}' AND '${compareEndDate}' AND ${f.wMrp} > 0 THEN ${f.wMrp} ELSE 0 END), 0) * 100 AS discount_prev,
                        AVG(CASE WHEN p.${f.date} BETWEEN '${compareStartDate}' AND '${compareEndDate}'
                            THEN ${f.wSellingPrice}
                            ELSE NULL END) AS sp_prev
                    FROM ${src.table} p
                    WHERE p.${f.date} BETWEEN '${compareStartDate}' AND '${endDate}'
                      AND p.${f.product} IN (${productEscaped})
                      ${platforms ? `AND ${buildInClause(`p.${f.platform}`, platforms)}` : ''}
                      ${locations ? `AND ${buildInClause(`p.${f.location}`, locations)}` : ''}
                      ${channels ? `AND ${buildInClause(`p.${f.channel}`, channels)}` : ''}
                      ${categories ? `AND ${src.p_prodCatSql} IN (${categories.map(v => `'${escapeStr(v)}'`).join(',')})` : ''}
                      ${mslCond ? `AND ${mslCond}` : ''}
                      ${subCategoryCond ? `AND ${subCategoryCond}` : ''}
                    GROUP BY p.${f.product}, p.${f.platform}, p.${f.location}
                    HAVING discount_curr IS NOT NULL
                `;

                const cityResults = await queryClickHouse(cityQuery);
                cityResults.forEach(r => {
                    const product = r.product;
                    const platform = r.platform;
                    const key = `${platform}|${product}`;
                    const { dc, discountChange, priceChangePct } = computePricingDeltas(r);

                    if (!cityDataMap[key]) cityDataMap[key] = [];

                    cityDataMap[key].push({
                        name: r.city,
                        discount: parseFloat(dc.toFixed(2)),
                        change: parseFloat(priceChangePct.toFixed(2)),
                        discountChange: parseFloat(discountChange.toFixed(2)),
                        listing: parseFloat(parseFloat(r.listing_curr || 0).toFixed(1)),
                        osa: parseFloat(parseFloat(r.osa_curr || 0).toFixed(1)),
                        offtakes: parseFloat(parseFloat(r.offtakes_curr || 0).toFixed(0))
                    });
                });

                // For each product, sort cities by the magnitude of delta and pick the top one
                Object.keys(cityDataMap).forEach(product => {
                    cityDataMap[product].sort((a, b) => Math.abs(b.change) - Math.abs(a.change));
                });
            }

            const enrichSku = (skus, label) => skus.map((s, i) => {
                const key = `${s.platform}|${s.title}`;
                return {
                    ...s,
                    id: `${s.brand}_${s.platform}_${label}_${i}`,
                    badge: `${label} ${i + 1}`,
                    cities: cityDataMap[key] ? cityDataMap[key].slice(0, 20) : [
                        { name: "Global Avg", discount: s.discount, change: s.delta, discountChange: parseFloat((-s.discountDelta).toFixed(2)) }
                    ]
                };
            });

            return {
                success: true,
                data: {
                    pd_my: enrichSku(my_skus_drop, "Drop"),
                    pi_my: enrichSku(my_skus_hike, "Hike"),
                    pd_comp: enrichSku(comp_skus_drop, "Drop"),
                    pi_comp: enrichSku(comp_skus_hike, "Hike")
                }
            };
        } catch (error) {
            console.error('[PricingAnalysisService] Error in getPricingInsights:', error);
            return { success: false, error: error.message };
        }
    })();
}

/**
 * Helper to construct a product detail page (PDP) URL dynamically if none exists in the DB.
 * Adapts to client country context (AED/amazon.ae for Hayatna, INR/amazon.in for India clients) and platform.
 */
export function buildDynamicSkuUrl(platformName, webPid) {
    if (!platformName || !webPid) return null;
    const platform = platformName.toLowerCase().trim();
    const pid = webPid.trim();
    const dbName = getCurrentDbName().toLowerCase();
    const isHayatna = dbName.includes('hayatna');

    if (platform.includes('amazon')) {
        // Amazon ASINs are always uppercase (e.g. B0CGXQSHJZ)
        return `https://www.amazon.${isHayatna ? 'ae' : 'in'}/dp/${pid.toUpperCase()}`;
    }
    if (platform.includes('noon')) {
        // Noon product IDs are uppercase
        return `https://www.noon.com/uae-en/${pid.toUpperCase()}/p/`;
    }
    if (platform.includes('carrefour')) {
        return `https://www.carrefouruae.com/p/${pid}`;
    }
    if (platform.includes('blinkit')) {
        return `https://blinkit.com/prn/x/id/${pid}`;
    }
    if (platform.includes('zepto')) {
        // Zepto product pages accept the wildcard slug 'x' when followed by /pvid/UUID.
        // The UUID must be in lowercase for Zepto's router to prevent 404 errors.
        return `https://www.zeptonow.com/pn/x/pvid/${pid.toLowerCase()}`;
    }
    if (platform.includes('instamart') || platform.includes('swiggy')) {
        // Swiggy Instamart items require a slug prefix followed by a dash and the item ID (e.g. product-itemId).
        // A bare itemId will fail in the web router.
        return `https://www.swiggy.com/instamart/item/product-${pid}`;
    }
    if (platform.includes('bigbasket')) {
        return `https://www.bigbasket.com/pd/${pid}`;
    }
    if (platform.includes('flipkart')) {
        // Flipkart direct PID URL
        return `https://www.flipkart.com/product/p/itm?pid=${pid}`;
    }
    return null;
}


const resolveDimensionGrouping = (dimensionParam, src) => {
    const f = src.f;
    const dimLower = String(dimensionParam || 'category').trim().toLowerCase();
    const isPlatform = dimLower === 'platform';
    const isSku = dimLower === 'sku';
    const isLocation = dimLower === 'location' || dimLower === 'city';
    const isSubCategory = dimLower === 'subcategory' || dimLower === 'sub-category' || dimLower === 'sub_category';
    const subCatCol = resolveSubCategoryColumn(src.cols);
    const hasSubCategory = Boolean(subCatCol);

    if (isSubCategory) {
        if (!subCatCol) {
            return {
                isPlatform,
                isSku,
                isLocation,
                isSubCategory,
                hasSubCategory: false,
                groupByExpr: null,
                subCategoryFilters: [],
            };
        }
        const subCatTrimExpr = `trim(BOTH '\\t\\n\\r ' FROM toString(p.${subCatCol}))`;
        return {
            isPlatform,
            isSku,
            isLocation,
            isSubCategory,
            hasSubCategory: true,
            groupByExpr: subCatTrimExpr,
            subCategoryFilters: [
                `isNotNull(p.${subCatCol})`,
                `${subCatTrimExpr} NOT IN ('', '0', 'null', 'NULL', 'na', 'NA', 'n/a', 'N/A', '\\n', '\\\\n', '\\\\\\\\n')`,
            ],
        };
    }

    const groupByExpr = isPlatform ? `p.${f.platform}` :
        isSku ? `p.${f.product}` :
            (isLocation ? src.cityNormSql : src.prodCatSql);

    return {
        isPlatform,
        isSku,
        isLocation,
        isSubCategory: false,
        hasSubCategory,
        groupByExpr,
        subCategoryFilters: [],
    };
};

/**
 * Get Pricing Dimension Overview (Grouping by Category or Location)
 * @param {Object} filters - platform, location, brand, category, channel, startDate, endDate, dimension ('category' or 'location')
 */
const getDimensionOverview = async (filters = {}) => {
    console.log('[PricingAnalysisService] getDimensionOverview called with filters:', filters);
    // return await getCachedOrCompute(cacheKey, async () => {
    return await (async () => {
        try {
            const startDate = filters.startDate || dayjs().startOf('month').format('YYYY-MM-DD');
            const endDate = filters.endDate || dayjs().format('YYYY-MM-DD');

            const src = await getPricingSource();
            const f = src.f;

            const dimensionParam = filters.dimension || 'category';
            const {
                isPlatform,
                isSku,
                isSubCategory,
                hasSubCategory,
                groupByExpr,
                subCategoryFilters,
            } = resolveDimensionGrouping(dimensionParam, src);

            if (isSubCategory && !hasSubCategory) {
                return { success: true, data: [], hasSubCategory: false };
            }

            // Comparison period (previous date range)
            const { prevStart: _cStart, prevEnd: _cEnd } = getComparisonPeriodRange(filters, startDate, endDate);
            const compareStartDate = _cStart.format('YYYY-MM-DD');
            const compareEndDate = _cEnd.format('YYYY-MM-DD');

            const platform = filters.platform || null;
            const location = filters.location || null;
            const brand = filters.brand || null;
            const category = filters.category || null;
            const channel = filters.channel || null;

            let whereConditions = [
                `p.${f.brand} IS NOT NULL`,
                `p.${f.brand} != ''`,
                ...subCategoryFilters,
            ];

            const platforms = parseMultiSelectFilter(platform);
            if (platforms) whereConditions.push(buildInClause(`p.${f.platform}`, platforms));

            const locations = normalizeLocations(parseMultiSelectFilter(location));
            if (locations) whereConditions.push(buildInClause(`p.${f.location}`, locations));

            const brands = parseMultiSelectFilter(brand);
            // ✅ Removed Brand from WHERE clause to allow RPI comparison against all Competitors
            // if (brands) whereConditions.push(buildInClause(`p.${f.brand}`, brands));

            const categories = parseMultiSelectFilter(category);
            if (categories) whereConditions.push(`lower(${src.p_prodCatSql}) IN (${categories.map(v => `'${escapeStr(v.toLowerCase())}'`).join(',')})`);

            const channels = normalizeChannels(parseMultiSelectFilter(channel));
            if (channels) whereConditions.push(buildInClause(`p.${f.channel}`, channels));

            const skus = parseSkuFilter(filters.sku);
            if (skus) whereConditions.push(buildInClause(`p.${f.product}`, skus));

            const sapCodes = parseMultiSelectFilter(filters.sapCode || filters.skuCode);
            if (sapCodes) {
                const pdpCols = await getTableColumns(src.table);
                const sapCol = columnExists(pdpCols, 'sap_code') ? resolveColumn(pdpCols, 'sap_code') : (columnExists(pdpCols, 'Web_Pid') ? resolveColumn(pdpCols, 'Web_Pid') : (f.skuCode || 'sku_code'));
                whereConditions.push(buildInClause(`p.${sapCol}`, sapCodes));
            }

            // ✅ Only show own brands for SKU dimension unless explicitly filtered
            if (isSku) {
                whereConditions.push(`p.${f.compFlag} = '0'`);
            }

            const mslCond = buildMslCondition(filters.msl, `p.${f.msl || 'msl'}`);
            if (mslCond) {
                whereConditions.push(mslCond);
            }

            const subBrandCond = buildSubBrandCondition(filters.subBrand || filters.sub_brand, src.cols, 'p.');
            if (subBrandCond) {
                whereConditions.push(subBrandCond);
            }

            const subCategoryCond = buildSubCategoryCondition(filters.subCategory || filters.sub_category, src.cols, 'p.');
            if (subCategoryCond) {
                whereConditions.push(subCategoryCond);
            }

            const productTypeCond = buildProductTypeCondition(filters.productType || filters.product_type, src.cols, 'p.');
            if (productTypeCond) {
                whereConditions.push(productTypeCond);
            }

            const whereClauseNoGrammage = whereConditions.length > 0 ? whereConditions.join(' AND ') : '1=1';

            // ✅ Grammage filter applies across dimensions
            const grammages = parseMultiSelectFilter(filters.grammage);
            if (grammages) {
                whereConditions.push(buildInClause(src.rawGrammageSql, grammages));
            }

            const whereClause = whereConditions.length > 0 ? whereConditions.join(' AND ') : '1=1';
            const brandCondition = brands ? buildInClause(`p.${f.brand}`, brands) : `p.${f.compFlag} = '0'`;

            let imageExpr = `'' AS image_url`;
            let pageUrlExpr = `'' AS page_url`;
            let platformNameExpr = `'' AS platform_name`;
            let webPidExpr = `'' AS web_pid`;
            let joinClause = src.skuPlatformJoin;

            if (isSku) {
                if (src.hasSkuPlatform) {
                    imageExpr = `any(s.image_url) AS image_url`;
                    if (src.skuPlatformCols && columnExists(src.skuPlatformCols, 'page_url')) {
                        pageUrlExpr = `any(s.page_url) AS page_url`;
                    }
                    if (src.skuPlatformCols && columnExists(src.skuPlatformCols, 'platform_name')) {
                        platformNameExpr = `any(s.platform_name) AS platform_name`;
                    }
                    if (src.skuPlatformCols && columnExists(src.skuPlatformCols, 'web_pid')) {
                        webPidExpr = `any(s._s_web_pid) AS web_pid`;
                    }
                }
            } else if (isPlatform) {
                try {
                    const platCols = await getTableColumns('rb_platform');
                    // In watchtower it's queried as pf_name, let's also make sure pf_name exists to join safely
                    if (platCols.size > 0 && columnExists(platCols, 'platform_description') && columnExists(platCols, 'pf_name')) {
                        joinClause = `${src.skuPlatformJoin} LEFT JOIN rb_platform pl ON lower(trim(p.${f.platform})) = lower(trim(pl.pf_name))`;
                        imageExpr = `any(pl.platform_description) AS image_url`;
                    }
                } catch (e) {
                    console.log("[PricingAnalysisService] rb_platform or platform_description missing, skipping image fetch");
                }
            }

            const weightColExpr = `any(${src.rawGrammageSql}) AS weight`;

            const query = `
                SELECT
                    ${groupByExpr} AS dimension,
                    ${imageExpr},
                    ${pageUrlExpr},
                    ${platformNameExpr},
                    ${webPidExpr},
                    ${weightColExpr},
                    -- Current metrics (Subject Brands)
                    AVG(CASE WHEN p.${f.date} BETWEEN '${startDate}' AND '${endDate}' 
                             AND ${f.wMrp} > 0 
                             AND ${f.wSellingPrice} > 0
                             AND ${brandCondition}
                        THEN ${f.wMrp} 
                        ELSE NULL END) AS MRP,
                    (SUM(CASE WHEN p.${f.date} BETWEEN '${startDate}' AND '${endDate}' AND ${f.wMrp} > 0 AND ${f.wSellingPrice} > 0 AND ${brandCondition} THEN ${f.wMrp} ELSE 0 END) - SUM(CASE WHEN p.${f.date} BETWEEN '${startDate}' AND '${endDate}' AND ${f.wMrp} > 0 AND ${f.wSellingPrice} > 0 AND ${brandCondition} THEN ${f.wSellingPrice} ELSE 0 END)) / NULLIF(SUM(CASE WHEN p.${f.date} BETWEEN '${startDate}' AND '${endDate}' AND ${f.wMrp} > 0 AND ${f.wSellingPrice} > 0 AND ${brandCondition} THEN ${f.wMrp} ELSE 0 END), 0) * 100 AS Discount,
                    -- PPU (Price Per Unit) = Offtakes Sales / quantity Sold
                    SUM(CASE WHEN p.${f.date} BETWEEN '${startDate}' AND '${endDate}' AND ${brandCondition} THEN ${f.wSales} ELSE 0 END) / NULLIF(SUM(CASE WHEN p.${f.date} BETWEEN '${startDate}' AND '${endDate}' AND ${brandCondition} THEN ${f.wQtySold} ELSE 0 END), 0) AS PPU,
                    -- PPG (Price Per Gram) = Price / Weight (gram or ml)
                    AVG(CASE WHEN p.${f.date} BETWEEN '${startDate}' AND '${endDate}' AND ${brandCondition} AND ${f.wSellingPrice} > 0 AND ${f.weightGramExpr} > 0
                        THEN ${f.wSellingPrice} / ${f.weightGramExpr}
                        ELSE NULL END) AS PPG,
                    AVG(CASE WHEN p.${f.date} BETWEEN '${startDate}' AND '${endDate}' 
                             AND ${f.wSellingPrice} > 0
                             AND ${f.wPpu} > 0 
                             AND ${brandCondition}
                        THEN ${f.wPpu} 
                        ELSE NULL END) AS price_per_100g,
                    
                    -- ✅ NEW RPI Logic: Our Brand SP / Competition Brand SP
                    (
                        AVG(CASE WHEN p.${f.date} BETWEEN '${startDate}' AND '${endDate}' AND ${f.wSellingPrice} > 0 AND ${brandCondition} THEN ${f.wSellingPrice} ELSE NULL END)
                        /
                        NULLIF(AVG(CASE WHEN p.${f.date} BETWEEN '${startDate}' AND '${endDate}' AND ${f.wSellingPrice} > 0 AND p.${f.compFlag} = '1' THEN ${f.wSellingPrice} ELSE NULL END), 0)
                    ) AS RPI,
                    
                    AVG(CASE WHEN p.${f.date} BETWEEN '${startDate}' AND '${endDate}' 
                             AND ${brandCondition}
                             AND ${f.wSellingPrice} > 0
                             AND ${f.wNenoOsa} > 0
                        THEN ${f.wSellingPrice} 
                        ELSE NULL END) AS ASP,
                    SUM(CASE WHEN p.${f.date} BETWEEN '${startDate}' AND '${endDate}' 
                             AND p.${f.compFlag} = '0'
                        THEN ifNull(toFloat64OrZero(toString(p.${f.qtySold})), 0) 
                        ELSE 0 END) AS offtake,
                    
                    -- Previous metrics for change
                    AVG(CASE WHEN p.${f.date} BETWEEN '${compareStartDate}' AND '${compareEndDate}' 
                             AND ${f.wMrp} > 0 
                             AND ${f.wSellingPrice} > 0
                             AND ${brandCondition}
                        THEN ${f.wMrp} 
                        ELSE NULL END) AS mrp_prev,
                    (SUM(CASE WHEN p.${f.date} BETWEEN '${compareStartDate}' AND '${compareEndDate}' AND ${f.wMrp} > 0 AND ${f.wSellingPrice} > 0 AND ${brandCondition} THEN ${f.wMrp} ELSE 0 END) - SUM(CASE WHEN p.${f.date} BETWEEN '${compareStartDate}' AND '${compareEndDate}' AND ${f.wMrp} > 0 AND ${f.wSellingPrice} > 0 AND ${brandCondition} THEN ${f.wSellingPrice} ELSE 0 END)) / NULLIF(SUM(CASE WHEN p.${f.date} BETWEEN '${compareStartDate}' AND '${compareEndDate}' AND ${f.wMrp} > 0 AND ${f.wSellingPrice} > 0 AND ${brandCondition} THEN ${f.wMrp} ELSE 0 END), 0) * 100 AS discount_prev,
                    SUM(CASE WHEN p.${f.date} BETWEEN '${compareStartDate}' AND '${compareEndDate}' AND ${brandCondition} THEN ${f.wSales} ELSE 0 END) / NULLIF(SUM(CASE WHEN p.${f.date} BETWEEN '${compareStartDate}' AND '${compareEndDate}' AND ${brandCondition} THEN ${f.wQtySold} ELSE 0 END), 0) AS ppu_prev,
                    AVG(CASE WHEN p.${f.date} BETWEEN '${compareStartDate}' AND '${compareEndDate}' AND ${brandCondition} AND ${f.wSellingPrice} > 0 AND ${f.weightGramExpr} > 0
                        THEN ${f.wSellingPrice} / ${f.weightGramExpr}
                        ELSE NULL END) AS ppg_prev,
                    AVG(CASE WHEN p.${f.date} BETWEEN '${compareStartDate}' AND '${compareEndDate}' 
                             AND ${f.wSellingPrice} > 0
                             AND ${f.wPpu} > 0 
                             AND ${brandCondition}
                        THEN ${f.wPpu} 
                        ELSE NULL END) AS price_per_100g_prev,
                    
                    -- ✅ NEW RPI Logic (Previous Period)
                    (
                        AVG(CASE WHEN p.${f.date} BETWEEN '${compareStartDate}' AND '${compareEndDate}' AND ${f.wSellingPrice} > 0 AND ${brandCondition} THEN ${f.wSellingPrice} ELSE NULL END)
                        /
                        NULLIF(AVG(CASE WHEN p.${f.date} BETWEEN '${compareStartDate}' AND '${compareEndDate}' AND ${f.wSellingPrice} > 0 AND p.${f.compFlag} = '1' THEN ${f.wSellingPrice} ELSE NULL END), 0)
                    ) AS rpi_prev,
                    
                    AVG(CASE WHEN p.${f.date} BETWEEN '${compareStartDate}' AND '${compareEndDate}' 
                             AND ${brandCondition}
                             AND ${f.wSellingPrice} > 0
                             AND ${f.wNenoOsa} > 0
                        THEN ${f.wSellingPrice} 
                        ELSE NULL END) AS asp_prev,
                    SUM(CASE WHEN p.${f.date} BETWEEN '${compareStartDate}' AND '${compareEndDate}' 
                             AND p.${f.compFlag} = '0'
                        THEN ifNull(toFloat64OrZero(toString(p.${f.qtySold})), 0) 
                        ELSE 0 END) AS offtake_prev
                FROM ${src.table} p
                ${joinClause}
                WHERE p.${f.date} BETWEEN '${compareStartDate}' AND '${endDate}'
                  AND ${whereClause}
                GROUP BY dimension
                HAVING countIf(p.${f.compFlag} = '0' AND (${f.wSellingPrice} > 0 OR (${f.wSales} > 0 AND ${f.wQtySold} > 0))) > 0
                ORDER BY Discount DESC
            `;

            console.log('[PricingAnalysisService] Executing Dimension Overview query...');
            const results = await queryClickHouse(query);

            const data = results.map((r, i) => {
                const getMetric = (curr, prev) => {
                    const c = parseFloat(curr) || 0;
                    const p = parseFloat(prev) || 0;
                    const change = p > 0 ? ((c - p) / p) * 100 : 0;
                    return {
                        value: c,
                        change: Math.abs(change),
                        dir: change >= 0 ? 'up' : 'down'
                    };
                };

                return {
                    id: String(i + 1),
                    key: r.dimension,
                    name: r.dimension,
                    weight: r.weight || null,
                    image_url: r.image_url || null,
                    page_url: (() => {
                        let raw = (r.page_url && String(r.page_url).trim() !== '') ? String(r.page_url).trim() : null;
                        if (!raw && r.platform_name && r.web_pid) {
                            raw = buildDynamicSkuUrl(r.platform_name, r.web_pid);
                        }
                        if (!raw) return null;
                        if (!/^https?:\/\//i.test(raw)) {
                            raw = `https://${raw}`;
                        }
                        return raw;
                    })(),
                    data: {
                        discount: getMetric(r.Discount, r.discount_prev),
                        ppu: getMetric(r.PPU, r.ppu_prev),
                        ppg: getMetric(r.PPG, r.ppg_prev),
                        pricePerUnit: getMetric(r.PPU ?? r.price_per_100g, r.ppu_prev ?? r.price_per_100g_prev),
                        asp: getMetric(r.ASP, r.asp_prev),
                        mrp: getMetric(r.MRP, r.mrp_prev),
                    }
                };
            });

            return { success: true, data, hasSubCategory };
        } catch (error) {
            console.error('[PricingAnalysisService] Error in getDimensionOverview:', error);
            return { success: false, error: error.message };
        }
    })();
};

/**
 * Get Pricing Dimension Trends (time-series)
 * @param {Object} filters - dimension, dimensionValue, timeStep, period, platform, brand, location, category
 */
const getDimensionTrends = async (filters = {}) => {
    try {
        const endDate = filters.endDate || dayjs().format('YYYY-MM-DD');
        const periodDays = filters.period === '3M' ? 90 : filters.period === '6M' ? 180 : filters.period === '1Y' ? 365 : 30;
        const startDate = filters.startDate || dayjs(endDate).subtract(periodDays - 1, 'day').format('YYYY-MM-DD');

        const src = await getPricingSource();
        const f = src.f;

        const dimensionParam = filters.dimension || 'category';
        const {
            isSubCategory,
            hasSubCategory,
            groupByExpr,
            subCategoryFilters,
        } = resolveDimensionGrouping(dimensionParam, src);

        if (isSubCategory && !hasSubCategory) {
            return { success: true, timeSeries: [], kpiAvailability: { pdp: false } };
        }
        const dimensionValue = filters.dimensionValue;

        let whereConditions = [
            `p.${f.date} BETWEEN '${startDate}' AND '${endDate}'`,
            `${f.wSellingPrice} > 0`,
            ...subCategoryFilters,
        ];

        const platform = filters.platform || null;
        const location = filters.location || null;
        const brand = filters.brand || null;
        const category = filters.category || null;

        const platforms = parseMultiSelectFilter(platform);
        if (platforms) whereConditions.push(buildInClause(`p.${f.platform}`, platforms));

        const locations = normalizeLocations(parseMultiSelectFilter(location));
        if (locations) whereConditions.push(buildInClause(`p.${f.location}`, locations));

        const brands = parseMultiSelectFilter(brand);
        // ✅ Removed Brand from WHERE clause to allow RPI comparison against all Competitors
        // if (brands) whereConditions.push(buildInClause(`p.${f.brand}`, brands));

        const categoriesArr = parseMultiSelectFilter(category);
        if (categoriesArr) whereConditions.push(`${src.p_prodCatSql} IN (${categoriesArr.map(v => `'${escapeStr(v)}'`).join(',')})`);

        const channels = normalizeChannels(parseMultiSelectFilter(filters.channel));
        if (channels) {
            whereConditions.push(buildInClause(`p.${f.channel}`, channels));
        }

        const skus = parseSkuFilter(filters.sku);
        if (skus) whereConditions.push(buildInClause(`p.${f.product}`, skus));

        const mslCond = buildMslCondition(filters.msl, `p.${f.msl || 'msl'}`);
        if (mslCond) {
            whereConditions.push(mslCond);
        }

        const subBrandCond = buildSubBrandCondition(filters.subBrand || filters.sub_brand, src.cols, 'p.');
        if (subBrandCond) {
            whereConditions.push(subBrandCond);
        }

        const subCategoryCond = buildSubCategoryCondition(filters.subCategory || filters.sub_category, src.cols, 'p.');
        if (subCategoryCond) {
            whereConditions.push(subCategoryCond);
        }

        const productTypeCond = buildProductTypeCondition(filters.productType || filters.product_type, src.cols, 'p.');
        if (productTypeCond) {
            whereConditions.push(productTypeCond);
        }

        if (dimensionValue) {
            whereConditions.push(`lower(${groupByExpr}) = lower('${escapeStr(dimensionValue)}')`);
        }

        const whereClause = whereConditions.join(' AND ');

        const brandCondition = brands ? buildInClause(`p.${f.brand}`, brands) : `p.${f.compFlag} = '0'`;

        // ===================== TIME STEP GROUPING =====================
        // Build proper date grouping expression based on timeStep parameter
        const timeStep = filters.timeStep || 'Daily';
        let groupExpression;
        let dateLabelExpression;
        let offtakeGroupExpression;

        if (timeStep === 'Monthly') {
            groupExpression = `formatDateTime(toDate(p.${f.date}), '%Y-%m-01')`;
            dateLabelExpression = `formatDateTime(toDate(p.${f.date}), '%Y-%m-01')`;
            offtakeGroupExpression = `formatDateTime(toDate(${f.date}), '%Y-%m-01')`;
        } else if (timeStep === 'Weekly') {
            groupExpression = `toYearWeek(toDate(p.${f.date}), 1)`;
            dateLabelExpression = `toString(toYearWeek(toDate(p.${f.date}), 1))`;
            offtakeGroupExpression = `toYearWeek(toDate(${f.date}), 1)`;
        } else { // Daily
            groupExpression = `toString(p.${f.date})`;
            dateLabelExpression = `toString(p.${f.date})`;
            offtakeGroupExpression = `toString(${f.date})`;
        }

        const query = `
        SELECT
            ${dateLabelExpression} AS date_group,
            MAX(toDate(p.${f.date})) AS ref_date,
            -- Current metrics (Subject Brands)
            (SUM(CASE WHEN ${f.wMrp} > 0 AND ${brandCondition} THEN ${f.wMrp} ELSE 0 END) - SUM(CASE WHEN ${f.wMrp} > 0 AND ${brandCondition} THEN ${f.wSellingPrice} ELSE 0 END)) / NULLIF(SUM(CASE WHEN ${f.wMrp} > 0 AND ${brandCondition} THEN ${f.wMrp} ELSE 0 END), 0) * 100 AS discount,
            SUM(CASE WHEN ${brandCondition} THEN ${f.wSales} ELSE 0 END) / NULLIF(SUM(CASE WHEN ${brandCondition} THEN ${f.wQtySold} ELSE 0 END), 0) AS ppu,
            AVG(CASE WHEN ${brandCondition} AND ${f.wSellingPrice} > 0 AND ${f.weightGramExpr} > 0
                THEN ${f.wSellingPrice} / ${f.weightGramExpr}
                ELSE NULL END) AS ppg,
            AVG(CASE WHEN ${f.wPpu} > 0 AND ${brandCondition}
                THEN ${f.wPpu}
                ELSE NULL END) AS price_per_unit,
            
            -- ✅ NEW RPI Logic: Our Brand SP / Competition Brand SP
            (
                AVG(CASE WHEN ${brandCondition} THEN ${f.wSellingPrice} ELSE NULL END)
                /
                NULLIF(AVG(CASE WHEN p.${f.compFlag} = '1' THEN ${f.wSellingPrice} ELSE NULL END), 0)
            ) AS rpi,
            
            AVG(CASE WHEN ${brandCondition} AND ${f.wSellingPrice} > 0 AND ${f.wNenoOsa} > 0 THEN ${f.wSellingPrice} ELSE NULL END) AS asp,
            AVG(CASE WHEN ${brandCondition} AND ${f.wMrp} > 0 THEN ${f.wMrp} ELSE NULL END) AS mrp,
            any(po.platform_offtake) AS offtake
        FROM ${src.table} p
        ${src.skuPlatformJoin}
        LEFT JOIN (
            SELECT ${offtakeGroupExpression} AS offtake_group, ${f.platform}, sum(ifNull(toFloat64OrZero(toString(${f.sales})), 0)) as platform_offtake 
            FROM ${src.table} 
            WHERE ${f.date} BETWEEN '${startDate}' AND '${endDate}'
            GROUP BY offtake_group, ${f.platform}
        ) po ON ${dateLabelExpression} = toString(po.offtake_group) AND p.${f.platform} = po.${f.platform}
        WHERE ${whereClause}
        GROUP BY date_group
        ORDER BY ref_date ASC
        SETTINGS max_execution_time = 30
        `;

        console.log(`[PricingAnalysisService] Fetching Dimension Trends (${dimensionParam}=${dimensionValue})...`);
        const results = await queryClickHouse(query);

        // ===================== KPI AVAILABILITY DETECTION =====================
        // Run a lightweight presence check to see if the selected filters actually
        // match any rows in rb_pdp_olap. Since all pricing KPIs come from the same
        // single table, the availability check is: does the filter combination exist?
        const presenceQuery = `
            SELECT
                count(*) AS total_rows,
                countIf(${f.wMrp} > 0 AND ${brandCondition}) AS has_discount_data,
                countIf(${brandCondition} AND ${f.wSales} > 0 AND ${f.wQtySold} > 0) AS has_ppu_data,
                countIf(${brandCondition} AND ${f.wSellingPrice} > 0 AND ${f.weightGramExpr} > 0) AS has_ppg_data,
                countIf(${f.wPpu} > 0 AND ${brandCondition}) AS has_price_per_unit_data,
                countIf(${brandCondition} AND ${f.wSellingPrice} > 0 AND ${f.wNenoOsa} > 0) AS has_asp_data,
                countIf(${brandCondition} AND ${f.wMrp} > 0) AS has_mrp_data,
                sum(ifNull(toFloat64OrZero(toString(p.${f.qtySold})), 0)) AS has_offtake_data
            FROM ${src.table} p
            ${src.skuPlatformJoin}
            WHERE ${whereClause}
        `;
        const presenceResult = await queryClickHouse(presenceQuery);
        const pr = presenceResult[0] || {};

        const hasDiscountData = parseInt(pr.has_discount_data || 0) > 0;
        const hasPpuData = parseInt(pr.has_ppu_data || 0) > 0 || parseInt(pr.has_price_per_unit_data || 0) > 0;
        const hasPpgData = parseInt(pr.has_ppg_data || 0) > 0;
        const hasAspData = parseInt(pr.has_asp_data || 0) > 0;
        const hasMrpData = parseInt(pr.has_mrp_data || 0) > 0;
        const hasOfftakeData = parseFloat(pr.has_offtake_data || 0) > 0;

        const kpiAvailability = {
            // All pricing KPIs come from rb_pdp_olap, but each has its own data requirement
            pdp: parseInt(pr.total_rows || 0) > 0,
            Discount: hasDiscountData,
            PPU: hasPpuData,
            PPG: hasPpgData,
            PricePerUnit: hasPpuData || hasPpgData,
            ASP: hasAspData,
            MRP: hasMrpData,
            Offtake: hasOfftakeData,
        };

        console.log('[PricingAnalysisService] KPI Availability:', kpiAvailability);

        // Helper to format date label from ref_date for the frontend chart
        const formatDateLabel = (row) => {
            const refDate = row.ref_date || row.date_group;
            if (timeStep === 'Weekly') {
                // For weekly, use ref_date (MAX date in that week) to generate readable label
                const d = new Date(refDate);
                if (!isNaN(d.getTime())) {
                    const day = String(d.getDate()).padStart(2, '0');
                    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
                    const mon = months[d.getMonth()];
                    const yr = String(d.getFullYear()).slice(-2);
                    return `${day} ${mon}'${yr}`;
                }
                return String(row.date_group);
            } else if (timeStep === 'Monthly') {
                // For monthly, format YYYY-MM-01 to "01 Mon'YY"
                const d = new Date(refDate);
                if (!isNaN(d.getTime())) {
                    const day = String(d.getDate()).padStart(2, '0');
                    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
                    const mon = months[d.getMonth()];
                    const yr = String(d.getFullYear()).slice(-2);
                    return `${day} ${mon}'${yr}`;
                }
                return String(row.date_group);
            } else {
                // Daily: format YYYY-MM-DD to "DD Mon'YY"
                const d = new Date(refDate);
                if (!isNaN(d.getTime())) {
                    const day = String(d.getDate()).padStart(2, '0');
                    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
                    const mon = months[d.getMonth()];
                    const yr = String(d.getFullYear()).slice(-2);
                    return `${day} ${mon}'${yr}`;
                }
                return String(row.date_group);
            }
        };

        const timeSeries = (results || []).map(r => ({
            date: formatDateLabel(r),
            Discount: hasDiscountData ? (parseFloat(r.discount) || 0) : null,
            PPU: hasPpuData ? (parseFloat(r.ppu ?? r.price_per_unit) || 0) : null,
            PPG: hasPpgData ? (parseFloat(r.ppg) || 0) : null,
            PricePerUnit: hasPpuData ? (parseFloat(r.ppu ?? r.price_per_unit) || 0) : null,
            ASP: hasAspData ? (parseFloat(r.asp) || 0) : null,
            MRP: hasMrpData ? (parseFloat(r.mrp) || 0) : null,
            Offtake: hasOfftakeData ? (parseFloat(r.offtake) || 0) : null,
        }));

        return { success: true, timeSeries, kpiAvailability };
    } catch (error) {
        console.error('[PricingAnalysisService] Error in getDimensionTrends:', error);
        return { success: false, error: error.message, timeSeries: [] };
    }
};

/**
 * Get Pricing Competition Trends (time-series) for specific brands or skus
 * @param {Object} filters - mode (brand vs sku), targets, period, platform, location, category, dimension, dimensionValue
 */
const getPricingCompetitionTrends = async (filters) => {
    try {
        const src = await getPricingSource();
        const f = src.f;
        const endDate = filters.endDate || dayjs().format('YYYY-MM-DD');
        const periodDays = filters.period === '3M' ? 90 : filters.period === '6M' ? 180 : filters.period === '1Y' ? 365 : 30;
        const startDate = filters.startDate || dayjs(endDate).subtract(periodDays - 1, 'day').format('YYYY-MM-DD');

        const mode = filters.mode || 'brand'; // 'brand' or 'sku'
        const targets = parseMultiSelectFilter(filters.targets) || [];

        // If no targets selected, return empty
        if (targets.length === 0) {
            return { success: true, timeSeriesByTarget: {}, dates: [] };
        }

        let whereConditions = [
            `p.${f.date} BETWEEN '${startDate}' AND '${endDate}'`,
            `${f.wSellingPrice} > 0`
        ];

        const platform = filters.platform || null;
        const location = filters.location || null;
        const category = filters.category || null;
        const dimensionParam = filters.dimension || 'category';
        const {
            isSubCategory,
            hasSubCategory,
            groupByExpr,
            subCategoryFilters,
        } = resolveDimensionGrouping(dimensionParam, src);

        if (isSubCategory && !hasSubCategory) {
            return { success: true, timeSeriesByTarget: {}, dates: [] };
        }
        const dimensionValue = filters.dimensionValue;
        if (subCategoryFilters.length > 0) {
            whereConditions.push(...subCategoryFilters);
        }

        const platforms = parseMultiSelectFilter(platform);
        if (platforms) whereConditions.push(buildInClause(`p.${f.platform}`, platforms));

        const locations = normalizeLocations(parseMultiSelectFilter(location));
        if (locations) whereConditions.push(buildInClause(`p.${f.location}`, locations));

        const categoriesArr = parseMultiSelectFilter(category);
        if (categoriesArr) {
            const escaped = categoriesArr.map(v => `'${escapeStr(v.toLowerCase())}'`).join(',');
            whereConditions.push(`lower(${src.p_prodCatSql}) IN (${escaped})`);
        }

        const channels = normalizeChannels(parseMultiSelectFilter(filters.channel));
        if (channels) {
            whereConditions.push(buildInClause(`p.${f.channel}`, channels));
        }

        if (dimensionValue) {
            whereConditions.push(`lower(${groupByExpr}) = lower('${escapeStr(dimensionValue)}')`);
        }

        // Target filtering
        const targetColumn = mode === 'sku' ? f.product : f.brand;
        whereConditions.push(buildInClause(`p.${targetColumn}`, targets));

        const mslCond = buildMslCondition(filters.msl, `p.${f.msl || 'msl'}`);
        if (mslCond) {
            whereConditions.push(mslCond);
        }

        const subBrandCond = buildSubBrandCondition(filters.subBrand || filters.sub_brand, src.cols, 'p.');
        if (subBrandCond) {
            whereConditions.push(subBrandCond);
        }

        const subCategoryCond = buildSubCategoryCondition(filters.subCategory || filters.sub_category, src.cols, 'p.');
        if (subCategoryCond) {
            whereConditions.push(subCategoryCond);
        }

        const productTypeCond = buildProductTypeCondition(filters.productType || filters.product_type, src.cols, 'p.');
        if (productTypeCond) {
            whereConditions.push(productTypeCond);
        }

        const whereClause = whereConditions.join(' AND ');

        const query = `
        SELECT
            toString(p.${f.date}) AS date,
            p.${targetColumn} AS target_name,
            (SUM(CASE WHEN ${f.wMrp} > 0 THEN ${f.wMrp} ELSE 0 END) - SUM(CASE WHEN ${f.wMrp} > 0 THEN ${f.wSellingPrice} ELSE 0 END)) / NULLIF(SUM(CASE WHEN ${f.wMrp} > 0 THEN ${f.wMrp} ELSE 0 END), 0) * 100 AS discount,
            SUM(${f.wSales}) / NULLIF(SUM(${f.wQtySold}), 0) AS ppu,
            AVG(CASE WHEN ${f.wSellingPrice} > 0 AND ${f.weightGramExpr} > 0 THEN ${f.wSellingPrice} / ${f.weightGramExpr} ELSE NULL END) AS ppg,
            AVG(CASE WHEN ${f.wPpu} > 0
                THEN ${f.wPpu}
                ELSE NULL END) AS price_per_unit,
            AVG(${f.wSellingPrice}) / NULLIF(any(c.avg_comp_val), 0) AS rpi,
            AVG(CASE WHEN ${f.wSellingPrice} > 0 AND ${f.wNenoOsa} > 0 THEN ${f.wSellingPrice} ELSE NULL END) AS asp,
            AVG(CASE WHEN ${f.wMrp} > 0 THEN ${f.wMrp} ELSE NULL END) AS mrp,
            SUM(ifNull(toFloat64OrZero(toString(p.${f.qtySold})), 0)) AS offtake
        FROM ${src.table} p
        ${src.skuPlatformJoin}
        LEFT JOIN (
            SELECT 
                p.${f.date} AS date_key, 
                AVG(${f.wSellingPrice}) as avg_comp_val
            FROM ${src.table} p
            WHERE p.${f.date} BETWEEN '${startDate}' AND '${endDate}'
              AND p.${src.f.compFlag} = '1'
              AND ${f.wSellingPrice} > 0
              ${platforms ? `AND ${buildInClause(`p.${f.platform}`, platforms)}` : ''}
            GROUP BY date_key
        ) c ON p.${f.date} = c.date_key
        WHERE ${whereClause}
        GROUP BY p.${f.date}, p.${targetColumn}
        ORDER BY p.${f.date} ASC
        SETTINGS max_execution_time = 30
        `;

        console.log(`[PricingAnalysisService] Executing Competition Trends query (mode=${mode})...`);
        const results = await queryClickHouse(query);

        // Generate uniform dates array
        const datesMap = new Set();
        const timeSeriesByTarget = {};

        targets.forEach(t => { timeSeriesByTarget[t] = {}; }); // Initialize object

        (results || []).forEach(r => {
            const rowDate = r.date;
            datesMap.add(rowDate);
            const tName = r.target_name;

            if (!timeSeriesByTarget[tName]) timeSeriesByTarget[tName] = {};

            timeSeriesByTarget[tName][rowDate] = {
                Discount: parseFloat(r.discount) || 0,
                PPU: parseFloat(r.ppu ?? r.price_per_unit) || 0,
                PPG: parseFloat(r.ppg) || 0,
                PricePerUnit: parseFloat(r.ppu ?? r.price_per_unit) || 0,
                ASP: parseFloat(r.asp) || 0,
                MRP: parseFloat(r.mrp) || 0,
                Offtake: parseFloat(r.offtake) || 0,
            };
        });

        const dates = Array.from(datesMap).sort();

        return { success: true, timeSeriesByTarget, dates };
    } catch (error) {
        console.error('[PricingAnalysisService] Error in getPricingCompetitionTrends:', error);
        return { success: false, error: error.message, timeSeriesByTarget: {}, dates: [] };
    }
};

/**
 * Get Pricing Competition Data (Brand-level and SKU-level pricing metrics)
 * Used by the Competition tab in the Category Overview drawer
 * @param {Object} filters - platform, location, brand, category, startDate, endDate, dimensionValue, dimension, period
 */
const getPricingCompetition = async (filters) => {
    try {
        const src = await getPricingSource();
        const f = src.f;

        const endDate = filters.endDate || dayjs().format('YYYY-MM-DD');
        const periodDays = filters.period === '3M' ? 90 : filters.period === '6M' ? 180 : filters.period === '1Y' ? 365 : 30;
        const startDate = filters.startDate || dayjs(endDate).subtract(periodDays - 1, 'day').format('YYYY-MM-DD');

        const dimensionParam = filters.dimension || 'category';
        const {
            isSubCategory,
            hasSubCategory,
            groupByExpr,
            subCategoryFilters,
        } = resolveDimensionGrouping(dimensionParam, src);

        if (isSubCategory && !hasSubCategory) {
            return { success: true, brands: [], skus: [] };
        }
        const dimensionValue = filters.dimensionValue;

        let whereConditions = [
            `p.${f.date} BETWEEN '${startDate}' AND '${endDate}'`,
            `${f.wSellingPrice} > 0`,
            `p.${f.brand} IS NOT NULL`,
            `p.${f.brand} != ''`,
            ...subCategoryFilters,
        ];

        const platform = filters.platform || null;
        const location = filters.location || null;
        const brand = filters.brand || null;
        const category = filters.category || null;

        const platforms = parseMultiSelectFilter(platform);
        if (platforms) whereConditions.push(buildInClause(`p.${f.platform}`, platforms));

        const locations = normalizeLocations(parseMultiSelectFilter(location));
        if (locations) whereConditions.push(buildInClause(`p.${f.location}`, locations));

        const brands = parseMultiSelectFilter(brand);
        if (brands) whereConditions.push(buildInClause(`p.${f.brand}`, brands));

        const categoriesArr = parseMultiSelectFilter(category);
        if (categoriesArr) {
            const escaped = categoriesArr.map(v => `'${escapeStr(v.toLowerCase())}'`).join(',');
            whereConditions.push(`lower(${src.p_prodCatSql}) IN (${escaped})`);
        }

        const channels = normalizeChannels(parseMultiSelectFilter(filters.channel));
        if (channels) {
            whereConditions.push(buildInClause(`p.${f.channel}`, channels));
        }

        // Filter by the specific dimension value (e.g., "Toothpaste" or "Mumbai")
        if (dimensionValue) {
            whereConditions.push(`lower(${groupByExpr}) = lower('${escapeStr(dimensionValue)}')`);
        }

        const skus = parseSkuFilter(filters.sku);
        if (skus) whereConditions.push(buildInClause(`p.${f.product}`, skus));

        const mslCond = buildMslCondition(filters.msl, `p.${f.msl || 'msl'}`);
        if (mslCond) {
            whereConditions.push(mslCond);
        }

        const subBrandCond = buildSubBrandCondition(filters.subBrand || filters.sub_brand, src.cols, 'p.');
        if (subBrandCond) {
            whereConditions.push(subBrandCond);
        }

        const subCategoryCond = buildSubCategoryCondition(filters.subCategory || filters.sub_category, src.cols, 'p.');
        if (subCategoryCond) {
            whereConditions.push(subCategoryCond);
        }

        const productTypeCond = buildProductTypeCondition(filters.productType || filters.product_type, src.cols, 'p.');
        if (productTypeCond) {
            whereConditions.push(productTypeCond);
        }

        const whereClause = whereConditions.join(' AND ');

        // Brand-level query: Discount, PricePerUnit, RPI, ASP grouped by brand
        const compAvgQuery = `
            SELECT AVG(ifNull(toFloat64OrZero(toString(${f.wSellingPrice})), 0)) as avg_comp_sp
            FROM ${src.table} p
            WHERE ${whereClause} AND p.${src.f.compFlag} = '1'
              AND ifNull(toFloat64OrZero(toString(${f.wSellingPrice})), 0) > 0
        `;

        const brandQuery = `
        WITH ( ${compAvgQuery} ) AS platform_comp_avg
        SELECT
            p.${f.brand} AS brand_name,
            (SUM(CASE WHEN ${f.wMrp} > 0 THEN ${f.wMrp} ELSE 0 END) - SUM(CASE WHEN ${f.wMrp} > 0 THEN ${f.wSellingPrice} ELSE 0 END)) / NULLIF(SUM(CASE WHEN ${f.wMrp} > 0 THEN ${f.wMrp} ELSE 0 END), 0) * 100 AS discount,
            SUM(${f.wSales}) / NULLIF(SUM(${f.wQtySold}), 0) AS ppu,
            AVG(CASE WHEN ${f.wSellingPrice} > 0 AND ${f.weightGramExpr} > 0 THEN ${f.wSellingPrice} / ${f.weightGramExpr} ELSE NULL END) AS ppg,
            AVG(CASE WHEN ${f.wPpu} > 0
                THEN ${f.wPpu}
                ELSE NULL END) AS price_per_unit,
            AVG(${f.wSellingPrice}) / NULLIF(platform_comp_avg, 0) AS rpi,
            AVG(CASE WHEN ${f.wSellingPrice} > 0 AND ${f.wNenoOsa} > 0 THEN ${f.wSellingPrice} ELSE NULL END) AS asp,
            AVG(CASE WHEN ${f.wMrp} > 0 THEN ${f.wMrp} ELSE NULL END) AS mrp,
            SUM(ifNull(toFloat64OrZero(toString(p.${f.qtySold})), 0)) AS offtake
        FROM ${src.table} p
        ${src.skuPlatformJoin}
        WHERE ${whereClause}
        GROUP BY brand_name, platform_comp_avg
        ORDER BY discount DESC
        LIMIT 20
        SETTINGS max_execution_time = 30
        `;

        // SKU-level query: Discount, PricePerUnit, RPI, ASP grouped by product + brand
        const skuQuery = `
        WITH ( ${compAvgQuery} ) AS platform_comp_avg
        SELECT
            p.${f.product} AS sku_name,
            p.${f.brand} AS brand_name,
            (SUM(CASE WHEN ${f.wMrp} > 0 THEN ${f.wMrp} ELSE 0 END) - SUM(CASE WHEN ${f.wMrp} > 0 THEN ${f.wSellingPrice} ELSE 0 END)) / NULLIF(SUM(CASE WHEN ${f.wMrp} > 0 THEN ${f.wMrp} ELSE 0 END), 0) * 100 AS discount,
            SUM(${f.wSales}) / NULLIF(SUM(${f.wQtySold}), 0) AS ppu,
            AVG(CASE WHEN ${f.wSellingPrice} > 0 AND ${f.weightGramExpr} > 0 THEN ${f.wSellingPrice} / ${f.weightGramExpr} ELSE NULL END) AS ppg,
            AVG(CASE WHEN ${f.wPpu} > 0
                THEN ${f.wPpu}
                ELSE NULL END) AS price_per_unit,
            AVG(${f.wSellingPrice}) / NULLIF(platform_comp_avg, 0) AS rpi,
            AVG(CASE WHEN ${f.wSellingPrice} > 0 AND ${f.wNenoOsa} > 0 THEN ${f.wSellingPrice} ELSE NULL END) AS asp,
            AVG(CASE WHEN ${f.wMrp} > 0 THEN ${f.wMrp} ELSE NULL END) AS mrp,
            SUM(ifNull(toFloat64OrZero(toString(p.${f.qtySold})), 0)) AS offtake
        FROM ${src.table} p
        ${src.skuPlatformJoin}
        WHERE ${whereClause}
          AND p.${f.product} IS NOT NULL
          AND p.${f.product} != ''
        GROUP BY p.${f.product}, p.${f.brand}, platform_comp_avg
        ORDER BY discount DESC
        LIMIT 40
        SETTINGS max_execution_time = 30
        `;

        console.log(`[PricingAnalysisService] Fetching competition data (${dimensionParam}=${dimensionValue})...`);
        const [brandResults, skuResults] = await Promise.all([
            queryClickHouse(brandQuery),
            queryClickHouse(skuQuery)
        ]);

        const brandRows = (brandResults || []).map(r => ({
            brand_name: r.brand_name,
            Discount: parseFloat(r.discount) || 0,
            PPU: parseFloat(r.ppu ?? r.price_per_unit) || 0,
            PPG: parseFloat(r.ppg) || 0,
            PricePerUnit: parseFloat(r.ppu ?? r.price_per_unit) || 0,
            ASP: parseFloat(r.asp) || 0,
            MRP: parseFloat(r.mrp) || 0,
        }));

        const skuRows = (skuResults || []).map(r => ({
            sku_name: r.sku_name,
            brand_name: r.brand_name,
            Discount: parseFloat(r.discount) || 0,
            PPU: parseFloat(r.ppu ?? r.price_per_unit) || 0,
            PPG: parseFloat(r.ppg) || 0,
            PricePerUnit: parseFloat(r.ppu ?? r.price_per_unit) || 0,
            ASP: parseFloat(r.asp) || 0,
            MRP: parseFloat(r.mrp) || 0,
        }));

        return { success: true, brands: brandRows, skus: skuRows };
    } catch (error) {
        console.error('[PricingAnalysisService] Error in getPricingCompetition:', error);
        return { success: false, error: error.message, brands: [], skus: [] };
    }
};

// New endpoints for filters
const getPricingPlatforms = async (channel) => {
    try {
        const src = await getPricingSource();
        const conds = [];
        if (channel && channel !== 'All') {
            const channelStr = (Array.isArray(channel) ? channel.join(',') : String(channel)).toLowerCase();
            const isEcom = channelStr.includes('ecom') || channelStr.includes('e-com');
            const searchPattern = isEcom ? '%ecom%' : (channelStr.includes('quick') ? '%quick%' : `%${channelStr.replace(/'/g, "''")}%`);
            conds.push(`lower(${src.f.channel || 'channel'}) LIKE '${searchPattern}'`);
        }
        conds.push(`${src.f.platform} IS NOT NULL AND ${src.f.platform} != ''`);

        const query = `SELECT DISTINCT ${src.f.platform} AS platform FROM ${src.table} WHERE ${conds.join(' AND ')} ORDER BY platform`;
        const results = await queryClickHouse(query);
        return results.map(p => p.platform).filter(Boolean).sort();
    } catch (error) {
        console.error("Error fetching pricing platforms:", error);
        return [];
    }
};

const getPricingChannels = async () => {
    try {
        const src = await getPricingSource();
        const channelCol = src.f.channel || 'channel';
        const query = `SELECT DISTINCT ${channelCol} AS channel FROM ${src.table} WHERE ${channelCol} IS NOT NULL AND ${channelCol} != '' ORDER BY channel`;
        const results = await queryClickHouse(query);
        return results.map(r => r.channel).filter(Boolean).sort();
    } catch (error) {
        console.error("Error fetching pricing channels:", error);
        return [];
    }
};

/**
 * Get distinct sub-category options from rb_pdp_olap for Pricing Analysis if sub_category column exists.
 * Returns [] if sub_category / subcategory column is not present in rb_pdp_olap.
 */
const getPricingSubCategories = async (filters = {}) => {
    const cacheKey = generateCacheKey('pricing_sub_categories', filters);
    return await getCachedOrCompute(cacheKey, async () => {
        try {
            const pdpCols = await getTableColumns('rb_pdp_olap');
            const subCatCol = resolveSubCategoryColumn(pdpCols);
            if (!subCatCol) {
                return [];
            }

            const valExpr = `trim(BOTH '\\t\\n\\r ' FROM toString(${subCatCol}))`;
            const baseConditions = [
                `isNotNull(${subCatCol})`,
                `${valExpr} NOT IN ('', '0', 'null', 'NULL', 'na', 'NA', 'n/a', 'N/A', '\\n', '\\\\n', '\\\\\\\\n')`
            ];

            const platforms = parseMultiSelectFilter(filters.platform);
            if (platforms && columnExists(pdpCols, 'Platform')) {
                const platformCol = resolveColumn(pdpCols, 'Platform');
                const escapedPlats = platforms.map(p => `'${escapeStr(p.toLowerCase().replace(/\s+/g, '_'))}'`).join(',');
                baseConditions.push(`lower(replace(toString(${platformCol}), ' ', '_')) IN (${escapedPlats})`);
            }

            const channels = normalizeChannels(parseMultiSelectFilter(filters.channel));
            if (channels) {
                if (columnExists(pdpCols, 'channel')) {
                    const channelCol = resolveColumn(pdpCols, 'channel');
                    const chanOrConds = channels.map(ch => {
                        const lowerCh = String(ch).toLowerCase();
                        if (lowerCh.includes('ecom') || lowerCh.includes('e-com')) {
                            return `(lower(toString(${channelCol})) LIKE '%ecom%' OR lower(toString(${channelCol})) LIKE '%ecommerce%')`;
                        }
                        if (lowerCh.includes('quick') || lowerCh.includes('qcomm')) {
                            return `(lower(toString(${channelCol})) LIKE '%quick%' OR lower(toString(${channelCol})) LIKE '%qcomm%')`;
                        }
                        if (lowerCh.includes('pharm')) {
                            return `(lower(toString(${channelCol})) LIKE '%pharm%' OR lower(toString(${channelCol})) LIKE '%epharm%')`;
                        }
                        return `lower(toString(${channelCol})) = '${escapeStr(lowerCh)}'`;
                    });
                    baseConditions.push(`(${chanOrConds.join(' OR ')})`);
                } else if (columnExists(pdpCols, 'Platform')) {
                    const skuDimCols = await getTableColumns('rca_sku_dim');
                    if (skuDimCols && skuDimCols.size > 0 && columnExists(skuDimCols, 'channel') && columnExists(skuDimCols, 'platform')) {
                        const dimChanCol = resolveColumn(skuDimCols, 'channel');
                        const dimPlatCol = resolveColumn(skuDimCols, 'platform');
                        const chanOrConds = channels.map(ch => {
                            const lowerCh = String(ch).toLowerCase();
                            if (lowerCh.includes('ecom') || lowerCh.includes('e-com')) return `lower(${dimChanCol}) LIKE '%ecom%'`;
                            if (lowerCh.includes('quick') || lowerCh.includes('qcomm')) return `lower(${dimChanCol}) LIKE '%quick%'`;
                            return `lower(${dimChanCol}) = '${escapeStr(lowerCh)}'`;
                        });
                        const platRows = await queryClickHouse(`SELECT DISTINCT ${dimPlatCol} AS platform FROM rca_sku_dim WHERE ${chanOrConds.join(' OR ')}`);
                        const chanPlats = (platRows || []).map(r => r.platform).filter(Boolean);
                        if (chanPlats.length > 0) {
                            const platformCol = resolveColumn(pdpCols, 'Platform');
                            const escapedPlats = chanPlats.map(p => `'${escapeStr(p.toLowerCase().replace(/\s+/g, '_'))}'`).join(',');
                            baseConditions.push(`lower(replace(toString(${platformCol}), ' ', '_')) IN (${escapedPlats})`);
                        }
                    }
                }
            }

            const categories = parseMultiSelectFilter(filters.category || filters.categories || filters.format || filters.formats);
            if (categories && columnExists(pdpCols, 'Category')) {
                const catCol = resolveColumn(pdpCols, 'Category');
                const escapedCats = categories.map(c => `'${escapeStr(c.toLowerCase())}'`).join(',');
                baseConditions.push(`lower(trim(BOTH '\\t\\n ' FROM toString(${catCol}))) IN (${escapedCats})`);
            }

            const brands = parseMultiSelectFilter(filters.brand);
            if (brands && columnExists(pdpCols, 'Brand')) {
                const brandCol = resolveColumn(pdpCols, 'Brand');
                const escapedBrands = brands.map(b => `'${escapeStr(b.toLowerCase().replace(/\s+/g, '_'))}'`).join(',');
                baseConditions.push(`lower(replace(toString(${brandCol}), ' ', '_')) IN (${escapedBrands})`);
            }

            const subBrandCond = buildSubBrandCondition(filters.subBrand || filters.sub_brand, pdpCols, '');
            if (subBrandCond) {
                baseConditions.push(subBrandCond);
            }

            const locations = normalizeLocations(parseMultiSelectFilter(filters.location || filters.city || filters.cities));
            if (locations && columnExists(pdpCols, 'Location')) {
                const locCol = resolveColumn(pdpCols, 'Location');
                const escapedLocs = locations.map(l => `'${escapeStr(l.toLowerCase().replace(/\s+/g, '_'))}'`).join(',');
                baseConditions.push(`lower(replace(toString(${locCol}), ' ', '_')) IN (${escapedLocs})`);
            }

            const runQuery = async (extraConditions = []) => {
                const conds = [...baseConditions, ...extraConditions];
                const query = `
                    SELECT DISTINCT ${valExpr} AS sub_category
                    FROM rb_pdp_olap
                    WHERE ${conds.join(' AND ')}
                    ORDER BY sub_category ASC
                `;
                const rows = await queryClickHouse(query);
                const seen = new Set();
                const unique = [];
                for (const r of rows || []) {
                    const val = r?.sub_category ? String(r.sub_category).trim() : '';
                    if (!val) continue;
                    const low = val.toLowerCase();
                    if (!seen.has(low)) {
                        seen.add(low);
                        unique.push(val);
                    }
                }
                return unique;
            };

            const hasCompFlag = columnExists(pdpCols, 'Comp_flag');
            if (hasCompFlag && filters.ownBrandsOnly !== false && filters.ownBrandsOnly !== 'false') {
                const compCol = resolveColumn(pdpCols, 'Comp_flag');
                const ownResults = await runQuery([`toString(${compCol}) = '0'`]);
                if (ownResults.length > 0) {
                    return ownResults;
                }
                const hasFilterParams = Boolean(platforms || channels || categories || brands || subBrandCond || locations);
                if (hasFilterParams) {
                    return ownResults;
                }
            }

            return await runQuery();
        } catch (error) {
            console.error('[PricingAnalysisService] Error in getPricingSubCategories:', error.message);
            return [];
        }
    }, CACHE_TTL.MEDIUM);
};

export {
    getEcpComparison,
    getPricingKpis,
    getPricingInsights,
    getDimensionOverview,
    getDimensionTrends,
    getPricingCompetition,
    getPricingCompetitionTrends,
    getPricingPlatforms,
    getPricingChannels,
    getPricingSubCategories,
    getPricingSource,
    resolveSubCategoryColumn,
    resolveDimensionGrouping,
    buildSubCategoryCondition,
    normalizeLocations,
    normalizeChannels,
    parseMultiSelectFilter,
    buildInClause
};
