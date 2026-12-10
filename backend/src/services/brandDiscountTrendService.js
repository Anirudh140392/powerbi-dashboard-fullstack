/**
 * Brand Discount Trend Service
 * Provides brand-wise average discount data on monthly basis
 * For the "Price Intelligence — Trend & RPI" chart on Pricing Analysis page
 */

import { queryClickHouse } from '../config/clickhouse.js';
import dayjs from 'dayjs';
import { getCachedOrCompute, generateCacheKey, CACHE_TTL } from '../utils/cacheHelper.js';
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
 * Get brand-wise discount trend on monthly basis
 * @param {Object} filters - { startDate, endDate, platform }
 * @returns {Object} { success, data: { months: [...], series: [...] }, filters }
 * 
 * Response format:
 * {
 *   months: ["Nov 2025", "Oct 2025", "Sep 2025", ...],
 *   series: [
 *     { name: "Dairy Day", data: [25.3, 22.1, 28.5, ...] },
 *     { name: "Amul", data: [18.2, 19.5, 17.8, ...] },
 *     ...
 *   ]
 * }
 */
async function getBrandDiscountTrend(filters = {}) {
    console.log('[BrandDiscountTrendService] getBrandDiscountTrend called with filters:', filters);
    const cacheKey = generateCacheKey('brand_discount_trend', filters);

    return await getCachedOrCompute(cacheKey, async () => {
        try {

            // Date range - default to last 6 months
            const endDate = filters.endDate || dayjs().format('YYYY-MM-DD');
            const startDate = filters.startDate || dayjs().subtract(6, 'months').format('YYYY-MM-DD');

            // Build platform filter clause (supports multiselect)
            let platformClause = '';
            const platforms = parseMultiSelectFilter(filters.platform);
            if (platforms) {
                platformClause = `AND ${buildInClause('Platform', platforms)}`;
            }

            // Build MSL filter clause (supports multiselect)
            let mslClause = '';
            const mslArr = parseMultiSelectFilter(filters.msl);
            if (mslArr && mslArr.includes('1') && !mslArr.includes('0')) {
                mslClause = `AND toString(msl) = '1'`;
            }

            // Build Product Type filter clause
            let productTypeClause = '';
            const ptArr = parseMultiSelectFilter(filters.productType || filters.product_type);
            if (ptArr) {
                const escaped = ptArr.map(v => `'${escapeStr(v.toLowerCase())}'`).join(',');
                productTypeClause = `AND lower(trim(BOTH '\t\n ' FROM toString(Product_type))) IN (${escaped})`;
            }

            const pdpCols = await getTableColumns('rb_pdp_olap');
            const subCatCond = buildSubCategoryCondition(filters.subCategory || filters.sub_category, pdpCols, '');
            const subCatClause = subCatCond ? `AND ${subCatCond}` : '';

            // SQL query to get monthly average discount by brand
            // Groups by Year-Month and Brand, calculates average discount
            const query = `
            SELECT
                Brand,
                formatDateTime(DATE, '%b %Y') as monthLabel,
                formatDateTime(DATE, '%Y-%m') as monthSort,
                ROUND(AVG(CASE WHEN Discount IS NOT NULL AND ifNull(toFloat64OrZero(toString(Discount)), 0) >= 0 THEN ifNull(toFloat64OrZero(toString(Discount)), 0) ELSE NULL END), 1) AS avgDiscount
            FROM rb_pdp_olap
            WHERE DATE BETWEEN '${startDate}' AND '${endDate}'
              AND Brand IS NOT NULL
              AND Brand != ''
              ${platformClause}
              ${mslClause}
              ${productTypeClause}
              ${subCatClause}
            GROUP BY Brand, monthSort, monthLabel
            ORDER BY Brand, monthSort DESC
        `;

            console.log('[BrandDiscountTrendService] Executing query...');
            const queryStart = Date.now();

            const results = await queryClickHouse(query);

            console.log(`[BrandDiscountTrendService] Query completed in ${Date.now() - queryStart}ms, found ${results?.length || 0} results`);

            if (!results || results.length === 0) {
                return {
                    success: true,
                    data: {
                        months: [],
                        series: []
                    },
                    filters: {
                        startDate,
                        endDate,
                        platform: filters.platform || 'All'
                    },
                    summary: {
                        totalBrands: 0,
                        totalMonths: 0
                    }
                };
            }

            // Extract unique months in descending order (newest first)
            const monthsSet = new Map();
            results.forEach(row => {
                if (!monthsSet.has(row.monthSort)) {
                    monthsSet.set(row.monthSort, row.monthLabel);
                }
            });

            // Sort months in descending order (newest first for display like Nov 2025, Oct 2025...)
            const sortedMonthKeys = Array.from(monthsSet.keys()).sort((a, b) => b.localeCompare(a));
            const months = sortedMonthKeys.map(key => monthsSet.get(key));

            // Group results by brand
            const brandMap = {};
            results.forEach(row => {
                const brand = row.Brand;
                if (!brandMap[brand]) {
                    brandMap[brand] = {};
                }
                brandMap[brand][row.monthSort] = parseFloat(row.avgDiscount) || 0;
            });

            // Build series array with data aligned to months order
            const series = Object.keys(brandMap).sort().map(brand => {
                const data = sortedMonthKeys.map(monthKey => brandMap[brand][monthKey] || 0);
                return {
                    name: brand,
                    type: 'line',
                    smooth: true,
                    data
                };
            });

            console.log(`[BrandDiscountTrendService] Returning ${series.length} brands across ${months.length} months`);

            return {
                success: true,
                data: {
                    months,
                    series
                },
                filters: {
                    startDate,
                    endDate,
                    platform: filters.platform || 'All'
                },
                summary: {
                    totalBrands: series.length,
                    totalMonths: months.length
                }
            };

        } catch (error) {
            console.error('[BrandDiscountTrendService] Error in getBrandDiscountTrend:', error);
            return {
                success: false,
                data: {
                    months: [],
                    series: []
                },
                error: error.message,
                filters: {
                    startDate: filters.startDate,
                    endDate: filters.endDate,
                    platform: filters.platform || 'All'
                }
            };
        }
    }, CACHE_TTL.ONE_HOUR);
}

/**
 * Get available brands for the selected platform and date range
 * @param {Object} filters - { startDate, endDate, platform }
 * @returns {Object} { success, data: [...brand names] }
 */
async function getAvailableBrands(filters = {}) {
    const cacheKey = generateCacheKey('brand_discount_available_brands', filters);
    return await getCachedOrCompute(cacheKey, async () => {
        try {
            const endDate = filters.endDate || dayjs().format('YYYY-MM-DD');
            const startDate = filters.startDate || dayjs().subtract(6, 'months').format('YYYY-MM-DD');

            // Build platform filter clause (supports multiselect)
            let platformClause = '';
            const platforms = parseMultiSelectFilter(filters.platform);
            if (platforms) {
                platformClause = `AND ${buildInClause('Platform', platforms)}`;
            }

            // Build MSL filter clause (supports multiselect)
            let mslClause = '';
            const mslArr = parseMultiSelectFilter(filters.msl);
            if (mslArr && mslArr.includes('1') && !mslArr.includes('0')) {
                mslClause = `AND toString(msl) = '1'`;
            }

            const query = `
            SELECT DISTINCT Brand
            FROM rb_pdp_olap
            WHERE DATE BETWEEN '${startDate}' AND '${endDate}'
              AND Brand IS NOT NULL
              AND Brand != ''
              ${platformClause}
              ${mslClause}
            ORDER BY Brand
        `;

            const results = await queryClickHouse(query);
            const brands = results.map(r => r.Brand);


            return {
                success: true,
                data: brands
            };

        } catch (error) {
            console.error('[BrandDiscountTrendService] Error in getAvailableBrands:', error);
            return {
                success: false,
                data: [],
                error: error.message
            };
        }
    }, CACHE_TTL.LONG);
}

export default {
    getBrandDiscountTrend,
    getAvailableBrands
};
