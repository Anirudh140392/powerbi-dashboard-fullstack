/**
 * ECP by Brand Service
 * Provides ECP and MRP data grouped by Brand for the Pricing Analysis page
 * ECP Per Unit = ECP / avg gram (from rb_sku_platform.quantity)
 */

import { queryClickHouse, getCurrentDbName } from '../config/clickhouse.js';
import dayjs from 'dayjs';
import { getCachedOrCompute, generateCacheKey, CACHE_TTL } from '../utils/cacheHelper.js';
import { getTableColumns } from '../utils/schemaHelper.js';
import { buildSubCategoryCondition } from './pricingAnalysisService.js';

// Helper to escape string for SQL
const escapeStr = (str) => str ? str.replace(/'/g, "''") : '';

/**
 * Helper to parse multiselect filter values
 * @param {string|array} value - Filter value(s)
 * @returns {array|null} - Array of values or null if empty/All
 */
const parseMultiSelectFilter = (value) => {
    if (!value || value === 'All') return null;
    if (Array.isArray(value)) {
        const filtered = value.filter(v => v && v !== 'All');
        return filtered.length > 0 ? filtered : null;
    }
    if (typeof value === 'string' && value.includes(',')) {
        const filtered = value.split(',').map(v => v.trim()).filter(v => v && v !== 'All');
        return filtered.length > 0 ? filtered : null;
    }
    return [value];
};

/**
 * Helper to build SQL IN clause for multiselect
 */
const buildInClause = (column, values) => {
    if (!values || values.length === 0) return null;
    const escaped = values.map(v => `'${escapeStr(v)}'`).join(',');
    return `${column} IN (${escaped})`;
};


/**
 * Parse quantity string to extract numeric gram value
 * Examples: "100", "100g", "100 g", "100ml", etc.
 * @param {string} quantityStr - Quantity string
 * @returns {number} Parsed numeric value
 */
function parseQuantity(quantityStr) {
    if (!quantityStr || typeof quantityStr !== 'string') return 0;

    // Extract first number from string
    const match = quantityStr.match(/(\d+(?:\.\d+)?)/);
    if (match) {
        return parseFloat(match[1]) || 0;
    }
    return 0;
}

/**
 * Get ECP by Brand data with ECP Per Unit calculated from rb_sku_platform.quantity
 * @param {Object} filters - { platform, location, startDate, endDate }
 * @returns {Object} { data: [...], filters: {...} }
 */
async function getEcpByBrand(filters = {}) {
    console.log('[EcpByBrandService] getEcpByBrand called with filters:', filters);
    const cacheKey = generateCacheKey('pricing_ecp_by_brand', filters);

    return await getCachedOrCompute(cacheKey, async () => {
        try {
            const dbName = getCurrentDbName();
            const isMars = dbName === 'mars';
            const gramCol = isMars ? "''" : "s.gram";
            // ... (rest of the logic inside try block)
            // Note: I will need to provide the full content to replace correctly
            // but for brevity I will do a precise replace of the start/end

            // Date range for calculation
            const endDate = filters.endDate || dayjs().format('YYYY-MM-DD');
            const startDate = filters.startDate || dayjs().subtract(30, 'days').format('YYYY-MM-DD');

            const platform = filters.platform || null;
            const location = filters.location || null;

            // Build dynamic WHERE conditions
            let whereConditions = [
                `p.DATE BETWEEN '${startDate}' AND '${endDate}'`,
                "p.Brand IS NOT NULL"
            ];

            // Platform filter (supports multiselect)
            const platforms = parseMultiSelectFilter(platform);
            if (platforms) {
                whereConditions.push(buildInClause('p.Platform', platforms));
            }

            // Location filter (supports multiselect)
            const locations = parseMultiSelectFilter(location);
            if (locations) {
                whereConditions.push(buildInClause('p.Location', locations));
            }

            // MSL filter (supports multiselect)
            const mslArr = parseMultiSelectFilter(filters.msl);
            if (mslArr && mslArr.includes('1') && !mslArr.includes('0')) {
                whereConditions.push(`toString(p.msl) = '1'`);
            }

            // Product Type filter (supports multiselect)
            const ptArr = parseMultiSelectFilter(filters.productType || filters.product_type);
            if (ptArr) {
                const escaped = ptArr.map(v => `'${escapeStr(v.toLowerCase())}'`).join(',');
                whereConditions.push(`lower(trim(BOTH '\t\n ' FROM toString(p.Product_type))) IN (${escaped})`);
            }

            // Sub Category filter (only applied if sub_category column exists in rb_pdp_olap)
            const pdpCols = await getTableColumns('rb_pdp_olap');
            const subCatCondP = buildSubCategoryCondition(filters.subCategory || filters.sub_category, pdpCols, 'p.');
            const subCatCondNoAlias = buildSubCategoryCondition(filters.subCategory || filters.sub_category, pdpCols, '');
            const baseWhereClauseNoAlias = whereConditions.join(' AND ').replace(/p\./g, '');
            if (subCatCondP) {
                whereConditions.push(subCatCondP);
            }

            const whereClause = whereConditions.join(' AND ');
            const compWhereClause = subCatCondNoAlias ? `${baseWhereClauseNoAlias} AND ${subCatCondNoAlias}` : baseWhereClauseNoAlias;

            // SQL query to calculate MRP, ECP, and avg gram by Brand
            // Join rb_pdp_olap (p) with rb_sku_platform (s) on Web_Pid = web_pid
            // Only include quantity values that are valid (not null/empty and > 0)
            const query = `
            WITH comp_agg AS (
                SELECT AVG(ifNull(toFloat64OrZero(toString(Selling_Price)), 0)) as avg_val
                FROM rb_pdp_olap
                WHERE ${compWhereClause}
                  AND Comp_flag = '1'
                  AND ifNull(toFloat64OrZero(toString(Selling_Price)), 0) > 0
            )
            SELECT
                p.Brand,
                ROUND(
                    SUM(CASE WHEN p.MRP IS NOT NULL AND ifNull(toFloat64OrZero(toString(p.MRP)), 0) > 0 THEN ifNull(toFloat64OrZero(toString(p.MRP)), 0) ELSE 0 END)
                    / NULLIF(COUNT(CASE WHEN p.MRP IS NOT NULL AND ifNull(toFloat64OrZero(toString(p.MRP)), 0) > 0 THEN 1 END), 0),
                    0
                ) AS mrp,
                ROUND(
                    SUM(CASE WHEN p.Selling_Price IS NOT NULL AND ifNull(toFloat64OrZero(toString(p.Selling_Price)), 0) > 0 THEN ifNull(toFloat64OrZero(toString(p.Selling_Price)), 0) ELSE 0 END)
                    / NULLIF(COUNT(CASE WHEN p.Selling_Price IS NOT NULL AND ifNull(toFloat64OrZero(toString(p.Selling_Price)), 0) > 0 THEN 1 END), 0),
                    0
                ) AS ecp,
                AVG(ifNull(toFloat64OrZero(toString(p.PPU)), 0)) * 100 AS ecp_per_unit,
                AVG(
                    CASE 
                        WHEN ${isMars ? '1=0' : "s.gram IS NOT NULL AND s.gram != '' AND s.gram != '0' AND isFinite(ifNull(toFloat64OrZero(toString(s.gram)), 0)) AND ifNull(toFloat64OrZero(toString(s.gram)), 0) > 0"}
                        THEN ifNull(toFloat64OrZero(toString(${gramCol})), 0)
                        ELSE NULL 
                    END
                ) AS avg_gram,
                (SELECT avg_val FROM comp_agg) as comp_avg_ecp
            FROM rb_pdp_olap p
            LEFT JOIN rb_sku_platform s ON p.Web_Pid = s.web_pid
            WHERE ${whereClause}
            GROUP BY p.Brand
            HAVING mrp IS NOT NULL OR ecp IS NOT NULL
            ORDER BY p.Brand
        `;

            console.log('[EcpByBrandService] Executing ECP by Brand query with gram join...');
            const queryStart = Date.now();

            const results = await queryClickHouse(query);

            console.log(`[EcpByBrandService] Query completed in ${Date.now() - queryStart}ms, found ${results?.length || 0} results`);

            // Transform results and calculate ECP Per Unit
            const data = (results || []).map((row, index) => {
                const mrp = parseFloat(row.mrp) || 0;
                const ecp = parseFloat(row.ecp) || 0;
                const avgGram = parseFloat(row.avg_gram) || 0;
                const compAvgEcp = parseFloat(row.comp_avg_ecp) || 0;

                // ECP Per Unit = ECP / avg gram (price per gram)
                // Only calculate if avgGram is valid (> 0)
                const ecpPerUnit = avgGram > 0 ? ecp / avgGram : 0;
                const rpi = compAvgEcp > 0 ? (ecp / compAvgEcp) : 1.0;

                return {
                    id: index + 1,
                    brand: row.Brand,
                    mrp: Math.round(mrp),
                    ecp: Math.round(ecp),
                    ecpPerUnit: parseFloat(ecpPerUnit.toFixed(2)),
                    rpi: parseFloat(rpi.toFixed(2))
                };
            });

            // Sort by brand name
            data.sort((a, b) => a.brand.localeCompare(b.brand));

            // Log some samples for debugging
            const samples = data.slice(0, 5).map(d => ({
                brand: d.brand,
                ecp: d.ecp,
                ecpPerUnit: d.ecpPerUnit
            }));
            console.log('[EcpByBrandService] Sample ECP Per Unit values:', samples);

            console.log(`[EcpByBrandService] Returning ${data.length} ECP by Brand records`);

            return {
                success: true,
                data,
                filters: {
                    startDate,
                    endDate,
                    platform: platform || 'All',
                    location: location || 'All'
                },
                summary: {
                    total: data.length
                }
            };
        } catch (error) {
            console.error('[EcpByBrandService] Error in getEcpByBrand:', error);
            return {
                success: false,
                data: [],
                error: error.message,
                filters: {
                    startDate: filters.startDate,
                    endDate: filters.endDate
                }
            };
        }
    }, CACHE_TTL.ONE_HOUR);
}

export default {
    getEcpByBrand
};
