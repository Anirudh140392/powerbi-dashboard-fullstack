/**
 * One View Price Grid Service
 * Provides date-wise product pricing data with all filterable columns
 * Joins rb_pdp_olap and rb_sku_platform tables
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
 * Get One View Price Grid data
 * @param {Object} filters - All column filters as query params
 * @returns {Object} { success, data: [...], filters: {...} }
 */
async function getOneViewPriceGrid(filters = {}) {
    try {
        console.log('[OneViewPriceGridService] getOneViewPriceGrid called with filters:', filters);

        const dbName = getCurrentDbName();
        const isMars = dbName === 'mars';
        const gramCol = isMars ? "''" : "s.gram";

        // Date range (required)
        const endDate = filters.endDate || dayjs().format('YYYY-MM-DD');
        const startDate = filters.startDate || dayjs().subtract(30, 'days').format('YYYY-MM-DD');

        // Build dynamic WHERE clauses for all optional filters
        let filterClauses = [];

        // Platform filter (supports multiselect)
        const platforms = parseMultiSelectFilter(filters.platform);
        if (platforms) {
            filterClauses.push(buildInClause('p.Platform', platforms));
        }

        // Brand filter (supports multiselect)
        const brands = parseMultiSelectFilter(filters.brand);
        if (brands) {
            filterClauses.push(buildInClause('p.Brand', brands));
        }

        // Product Type filter
        const ptArr = parseMultiSelectFilter(filters.productType || filters.product_type);
        if (ptArr) {
            const escaped = ptArr.map(v => `'${escapeStr(v.toLowerCase())}'`).join(',');
            filterClauses.push(`lower(trim(BOTH '\t\n ' FROM toString(p.Product_type))) IN (${escaped})`);
        }

        // Sub Category filter (only if sub_category column exists in rb_pdp_olap)
        const pdpCols = await getTableColumns('rb_pdp_olap');
        const subCatCond = buildSubCategoryCondition(filters.subCategory || filters.sub_category, pdpCols, 'p.');
        if (subCatCond) {
            filterClauses.push(subCatCond);
        }

        // Product filter (partial match - use like with %%)
        if (filters.product) {
            filterClauses.push(`p.Product LIKE '%${filters.product}%'`);
        }

        // SKU Type filter (Own/Competition based on Comp_flag)
        if (filters.skuType) {
            if (filters.skuType.toLowerCase() === 'own') {
                filterClauses.push('p.Comp_flag = 0');
             } //else if (filters.skuType.toLowerCase() === 'competition') {
            //     filterClauses.push('p.Comp_flag = 1');
            // }
        }

        // Format (Category) filter
        if (filters.format && filters.format !== 'All') {
            filterClauses.push(`p.Category = '${filters.format}'`);
        }

        // ML filter
        if (filters.ml) {
            filterClauses.push(`${gramCol} = '${filters.ml}'`);
        }

        // MSL filter
        let mslArr = [];
        if (filters.msl !== undefined && filters.msl !== null && filters.msl !== 'All' && filters.msl !== 'all' && filters.msl !== '') {
            if (Array.isArray(filters.msl)) {
                mslArr = filters.msl.filter(v => v !== 'All' && v !== 'all');
            } else if (typeof filters.msl === 'string') {
                mslArr = filters.msl.split(',').map(s => s.trim()).filter(s => s && s !== 'All' && s !== 'all');
            } else {
                mslArr = [String(filters.msl)];
            }
        }
        if (mslArr.includes('1') && !mslArr.includes('0')) {
            filterClauses.push(`toString(p.msl) = '1'`);
        }

        // Combine all filter clauses
        const additionalFilters = filterClauses.length > 0
            ? 'AND ' + filterClauses.join(' AND ')
            : '';

        // Main SQL query joining rb_pdp_olap and rb_sku_platform
        // Uses a CTE to get the average competition price for the same Category/Platform/Date
        const query = `
            WITH comp_avg_ref AS (
                SELECT 
                    DATE, 
                    Platform, 
                    Category, 
                    AVG(ifNull(toFloat64OrZero(toString(Selling_Price)), 0)) as avg_comp_val
                FROM rb_pdp_olap
                WHERE DATE BETWEEN '${startDate}' AND '${endDate}'
                  AND Comp_flag = '1'
                  AND ifNull(toFloat64OrZero(toString(Selling_Price)), 0) > 0
                GROUP BY DATE, Platform, Category
            )
            SELECT
                formatDateTime(p.DATE, '%d %b %Y') as date,
                p.DATE as rawDate,
                p.Platform as platform,
                p.Brand as brand,
                p.Product as product,
                CASE WHEN p.Comp_flag = 0 THEN 'Own' ELSE 'Competition' END as skuType,
                p.Category as format,
                COALESCE(${gramCol}, '') as ml,
                ROUND(AVG(toFloat64OrZero(toString(p.MRP))), 1) as mrp,
                0 as basePrice,
                ROUND(AVG(toFloat64OrZero(toString(p.Discount))), 1) as discount,
                ROUND(AVG(toFloat64OrZero(toString(p.Selling_Price))), 1) as ecp,
                ROUND(AVG(ifNull(toFloat64OrZero(toString(p.Selling_Price)), 0)) / NULLIF(any(c.avg_comp_val), 0), 2) as rpi
            FROM rb_pdp_olap p
            LEFT JOIN rb_sku_platform s ON p.Web_Pid = s.web_pid
            LEFT JOIN comp_avg_ref c ON p.DATE = c.DATE AND p.Platform = c.Platform AND p.Category = c.Category
            WHERE p.DATE BETWEEN '${startDate}' AND '${endDate}'
              AND p.Product IS NOT NULL
              AND p.Product != ''
              AND p.Platform IS NOT NULL
              AND p.Platform != ''
              ${additionalFilters}
            GROUP BY p.DATE, p.Platform, p.Brand, p.Product, p.Comp_flag, p.Category, ml
            ORDER BY p.DATE DESC, p.Platform, p.Brand
            LIMIT 2000
        `;


        console.log('[OneViewPriceGridService] Executing query...');
        const queryStart = Date.now();

        const results = await queryClickHouse(query);


        console.log(`[OneViewPriceGridService] Query completed in ${Date.now() - queryStart}ms, found ${results?.length || 0} results`);

        // Transform results with unique IDs
        const data = (results || []).map((row, index) => ({
            id: index + 1,
            date: row.date,
            rawDate: row.rawDate,
            platform: row.platform,
            brand: row.brand,
            product: row.product,
            skuType: row.skuType,
            format: row.format,
            ml: row.ml,
            mrp: row.mrp,
            basePrice: row.basePrice,
            discount: row.discount,
            ecp: row.ecp,
            rpi: row.rpi
        }));

        console.log(`[OneViewPriceGridService] Returning ${data.length} records`);

        return {
            success: true,
            data,
            filters: {
                startDate,
                endDate,
                platform: filters.platform || 'All',
                brand: filters.brand || 'All',
                skuType: filters.skuType || 'All',
                format: filters.format || 'All'
            },
            summary: {
                total: data.length
            }
        };

    } catch (error) {
        console.error('[OneViewPriceGridService] Error:', error);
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
    getOneViewPriceGrid
};
