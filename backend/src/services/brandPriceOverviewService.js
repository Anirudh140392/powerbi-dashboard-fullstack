/**
 * Brand Price Overview Service (OPTIMIZED)
 * Provides ECP data grouped by Brand, Platform, and Gram Size
 * Uses rb_pdp_olap for price data and rb_sku_platform for size data
 */

import { queryClickHouse, getCurrentDbName } from '../config/clickhouse.js';
import dayjs from 'dayjs';
import { getTableColumns } from '../utils/schemaHelper.js';
import { buildSubCategoryCondition } from './pricingAnalysisService.js';

// Helper to escape string for SQL
const escapeStr = (str) => str ? str.replace(/'/g, "''") : '';

/**
 * Helper to parse multiselect filter values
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
 * Get Brand Price Overview data (OPTIMIZED for speed)
 * @param {Object} filters - { startDate, endDate, platform }
 * @returns {Object} { success, data: [...], filters: {...} }
 */
async function getBrandPriceOverview(filters = {}) {
    try {
        console.log('[BrandPriceOverviewService] getBrandPriceOverview called with filters:', filters);

        const dbName = getCurrentDbName();
        const isMars = dbName === 'mars';
        const gramCol = isMars ? "''" : "s.gram";

        // Date range for calculation
        const endDate = filters.endDate || dayjs().format('YYYY-MM-DD');
        const startDate = filters.startDate || dayjs().subtract(30, 'days').format('YYYY-MM-DD');
        const platform = filters.platform || null;

        // Build platform filter clause (supports multiselect)
        let platformFilter = '';
        const platforms = parseMultiSelectFilter(platform);
        if (platforms) {
            platformFilter = `AND ${buildInClause('p.Platform', platforms)}`;
        }

        // Build MSL filter clause (supports multiselect)
        let mslFilter = '';
        const mslArr = parseMultiSelectFilter(filters.msl);
        if (mslArr && mslArr.includes('1') && !mslArr.includes('0')) {
            mslFilter = `AND toString(p.msl) = '1'`;
        }

        // Build Product Type filter clause
        let productTypeFilter = '';
        const ptArr = parseMultiSelectFilter(filters.productType || filters.product_type);
        if (ptArr) {
            const escaped = ptArr.map(v => `'${escapeStr(v.toLowerCase())}'`).join(',');
            productTypeFilter = `AND lower(trim(BOTH '\t\n ' FROM toString(p.Product_type))) IN (${escaped})`;
        }

        const pdpCols = await getTableColumns('rb_pdp_olap');
        const subCatCond = buildSubCategoryCondition(filters.subCategory || filters.sub_category, pdpCols, 'p.');
        const subCategoryFilter = subCatCond ? `AND ${subCatCond}` : '';

        // OPTIMIZED SQL query - removed trend calculation for speed
        // Uses INNER JOIN instead of LEFT JOIN for better performance
        const query = `
            SELECT
                p.Brand,
                p.Platform,
                ${gramCol} AS gram_size,
                ROUND(AVG(ifNull(toFloat64OrZero(toString(p.Selling_Price)), 0)), 1) AS ecp,
                ROUND(AVG(ifNull(toFloat64OrZero(toString(p.MRP)), 0)), 1) AS mrp,
                ROUND(AVG(ifNull(toFloat64OrZero(toString(p.Discount)), 0)), 1) AS discount,
                COUNT(*) AS record_count
            FROM rb_pdp_olap p
            INNER JOIN rb_sku_platform s ON p.Web_Pid = s.web_pid
            WHERE p.DATE BETWEEN '${startDate}' AND '${endDate}'
              AND p.Brand IS NOT NULL
              AND p.Brand != ''
              AND p.Platform IS NOT NULL
              AND p.Platform != ''
              AND ifNull(toFloat64OrZero(toString(p.Selling_Price)), 0) > 0
              ${isMars ? '' : "AND s.gram IS NOT NULL AND s.gram != '' AND s.gram != '0'"}
              ${platformFilter}
              ${mslFilter}
              ${productTypeFilter}
              ${subCategoryFilter}
            GROUP BY p.Brand, p.Platform, gram_size
            ORDER BY p.Brand, p.Platform
            LIMIT 500
        `;

        console.log('[BrandPriceOverviewService] Executing optimized query...');
        const queryStart = Date.now();

        const results = await queryClickHouse(query);


        console.log(`[BrandPriceOverviewService] Query completed in ${Date.now() - queryStart}ms, found ${results?.length || 0} results`);

        // Transform results
        const data = (results || []).map((row, index) => {
            const ecp = parseFloat(row.ecp) || 0;
            const mrp = parseFloat(row.mrp) || 0;
            const discount = parseFloat(row.discount) || 0;

            // Normalize gram size display
            const gramSize = row.gram_size
                ? (row.gram_size.toLowerCase().includes('g') || row.gram_size.toLowerCase().includes('ml')
                    ? row.gram_size
                    : `${row.gram_size}g`)
                : 'Unknown';

            return {
                id: index + 1,
                brand: row.Brand,
                platform: row.Platform,
                gramSize: gramSize,
                ecp: ecp,
                mrp: mrp, // Separate MRP field
                ecpWithoutDisc: mrp, // Keep for backward compatibility
                discount: discount,
                trend: discount > 15 ? 'down' : 'up' // Simple trend based on discount
            };
        });

        console.log(`[BrandPriceOverviewService] Returning ${data.length} records`);

        return {
            success: true,
            data,
            filters: {
                startDate,
                endDate
            },
            summary: {
                total: data.length
            }
        };

    } catch (error) {
        console.error('[BrandPriceOverviewService] Error:', error);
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
}

export default {
    getBrandPriceOverview
};
