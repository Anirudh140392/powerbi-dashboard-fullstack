import { dbStorage } from '../config/clickhouse.js';
import watchTowerService from '../services/watchTowerService.js';
import { applyQcDateFilter, getMaxAllowedDate } from '../helper/qcDateHelper.js';


export const watchTowerOverview = async (req, res) => {
    try {
        const filters = applyQcDateFilter({ ...req.query }, req);
        console.log("watch tower api call received", filters);
        const data = await watchTowerService.getSummaryMetrics(filters);
        res.json(data);
    } catch (error) {
        console.error('Error fetching summary metrics:', error.message, error.stack);
        // Return safe default data on database error to prevent frontend crash
        res.json({
            topMetrics: [
                { name: "Offtake", label: "₹0", subtitle: "No data", trend: "0%", trendType: "neutral", chart: [] },
                { name: "Availability", label: "0%", subtitle: "No data", trend: "0%", trendType: "neutral", chart: [] },
                { name: "Share of Search", label: "0%", subtitle: "No data", trend: "0%", trendType: "neutral", chart: [] },
                { name: "Market Share", label: "0%", subtitle: "No data", trend: "0%", trendType: "neutral", chart: [] },
                { name: "Discount", label: "0%", subtitle: "No data", trend: "+0.0%", trendType: "neutral", chart: [] },
            ],
            summaryMetrics: {
                offtakes: "₹0",
                offtakesTrend: "0%",
                shareOfSearch: "0%",
                shareOfSearchTrend: "0%",
                stockAvailability: "0%",
                stockAvailabilityTrend: "0%",
                marketShare: "0%",
                promo: "0%",
                promoTrend: "+0.0%",
            },
            skuTable: [],
            platformOverview: []
        });
    }
}

export const getTrendData = async (req, res) => {
    try {
        // UPDATED: Extract all 4 filter keys with default values
        const rawFilters = {
            platform: req.query.platform || "All",
            location: req.query.location && req.query.location !== 'All India' ? req.query.location : 'All',
            brand: req.query.brand || "All",
            category: req.query.category || "All",
            channel: req.query.channel,
            period: req.query.period,
            timeStep: req.query.timeStep,
            startDate: req.query.startDate,
            endDate: req.query.endDate,
            skuName: req.query.skuName,
            skuCode: req.query.skuCode,
            msl: req.query.msl
        };
        const filters = applyQcDateFilter(rawFilters, req);
        console.log("trend data api call received", filters);
        const data = await watchTowerService.getTrendData(filters);
        res.json(data);
    } catch (error) {
        console.error('Error fetching trend data:', error);
        res.status(500).json({ error: error.message, stack: error.stack });
    }
};

export const getLatestAvailableMonth = async (req, res) => {
    try {
        console.log("🔥 [DEBUG getLatestAvailableMonth Controller] Called with dbName:", req.user?.dbName, "query:", req.query);
        const filters = applyQcDateFilter({ ...req.query }, req);
        const latest = await watchTowerService.getLatestAvailableMonth(filters);
        console.log("🔥 [DEBUG getLatestAvailableMonth Controller] Result:", latest);

        if (!latest || !latest.available) {
            return res.json({
                available: false,
                message: 'No data months available for the provided filters'
            });
        }

        res.json(latest);
    } catch (error) {
        console.error('Error fetching latest available month:', error);
        res.status(500).json({ available: false, error: 'Internal Server Error' });
    }
};

const extractDateRangeParams = (req) => {
    const hasStart = Boolean(req.query.startDate);
    const hasEnd = Boolean(req.query.endDate);
    const dated = applyQcDateFilter({
        startDate: req.query.startDate || null,
        endDate: req.query.endDate || null,
    }, req);
    if (!hasStart && !hasEnd) {
        return { startDate: null, endDate: null, maxAllowedDate: dated.maxAllowedDate };
    }
    return {
        startDate: hasStart ? (dated.startDate || null) : null,
        endDate: dated.endDate || null,
        maxAllowedDate: dated.maxAllowedDate,
    };
};

export const getPlatforms = async (req, res) => {
    try {
        const { channel } = req.query;
        const dateFilters = extractDateRangeParams(req);
        const platforms = await watchTowerService.getPlatforms(channel, dateFilters);
        res.json(platforms);
    } catch (error) {
        console.error('Error fetching platforms:', error);
        res.json([]);
    }
};

export const getPmPlatforms = async (req, res) => {
    try {
        const platforms = await watchTowerService.getPmPlatforms();
        res.json(platforms);
    } catch (error) {
        console.error('Error fetching PM platforms:', error);
        res.json([]);
    }
};

export const getPlatformChannels = async (req, res) => {
    try {
        const platformChannels = await watchTowerService.getPlatformChannels();
        res.json(platformChannels);
    } catch (error) {
        console.error('Error fetching platform channels:', error);
        res.json([]);
    }
};

export const getPlatformMetadata = async (req, res) => {
    try {
        const metadata = await watchTowerService.getPlatformMetadata();
        res.json(metadata);
    } catch (error) {
        console.error('Error fetching platform metadata:', error);
        res.json([]);
    }
};

export const getChannels = async (req, res) => {
    try {
        const dateFilters = extractDateRangeParams(req);
        const channels = await watchTowerService.getChannels(dateFilters);
        res.json(channels);
    } catch (error) {
        console.error('Error fetching channels:', error);
        res.json([]);
    }
};

export const getPdpPlatforms = async (req, res) => {
    try {
        const { channel } = req.query;
        const dateFilters = extractDateRangeParams(req);
        const platforms = await watchTowerService.getPdpPlatforms(channel, dateFilters);
        res.json(platforms);
    } catch (error) {
        console.error('Error fetching PDP platforms:', error);
        res.json([]);
    }
};

export const getPdpChannels = async (req, res) => {
    try {
        const dateFilters = extractDateRangeParams(req);
        const channels = await watchTowerService.getChannels(dateFilters);
        res.json(channels);
    } catch (error) {
        console.error('Error fetching PDP channels:', error);
        res.json([]);
    }
};

export const getCrossPlatformPricing = async (req, res) => {
    try {
        const { startDate, endDate, location, search, breachesOnly } = req.query;
        const result = await watchTowerService.getCrossPlatformPricing({
            startDate,
            endDate,
            location,
            search,
            breachesOnly: breachesOnly === 'true'
        });
        res.json(result);
    } catch (error) {
        console.error('Error in getCrossPlatformPricing controller:', error);
        res.status(500).json({ error: 'Failed to fetch cross platform pricing data' });
    }
};

export const getBrands = async (req, res) => {
    try {
        const { platform, includeCompetitors } = req.query;
        // Convert string 'true' to boolean true
        const shouldIncludeCompetitors = includeCompetitors === 'true';
        const dateFilters = extractDateRangeParams(req);
        const brands = await watchTowerService.getBrands(platform, shouldIncludeCompetitors, dateFilters);
        res.json(brands);
    } catch (error) {
        console.error('Error fetching brands:', error);
        res.json([]);
    }
};

export const getKeywords = async (req, res) => {
    try {
        const { brand } = req.query;
        const keywords = await watchTowerService.getKeywords(brand);
        res.json(keywords);
    } catch (error) {
        console.error('Error fetching keywords:', error);
        res.json([]);
    }
};

export const getLocations = async (req, res) => {
    try {
        const { platform, brand, includeCompetitors, tier1Only } = req.query;
        // Convert string 'true' to boolean true
        const shouldIncludeCompetitors = includeCompetitors === 'true';
        const dateFilters = extractDateRangeParams(req);
        const locations = await watchTowerService.getLocations(platform, brand, shouldIncludeCompetitors, {
            ...dateFilters,
            tier1Only: tier1Only === 'true'
        });
        res.json(locations);
    } catch (error) {
        console.error('Error fetching locations:', error);
        res.json([]);
    }
};

export const getBrandCategories = async (req, res) => {
    try {
        const { platform } = req.query;
        const dateFilters = extractDateRangeParams(req);
        const categories = await watchTowerService.getBrandCategories(platform, dateFilters);
        res.json(categories);
    } catch (error) {
        console.error('Error fetching brand categories:', error);
        res.status(500).json({ error: error.message, stack: error.stack });
    }
};

export const getMetrics = async (req, res) => {
    try {
        // Metric keys are no longer used with ClickHouse - return empty array
        // If metric keys are needed in the future, migrate keyMetricsService to ClickHouse
        res.json([]);
    } catch (error) {
        console.error('Error fetching metrics:', error);
        res.status(500).json({ error: error.message, stack: error.stack });
    }
};


export const debugAvailability = async (req, res) => {
    // Debug endpoint deprecated - system now uses ClickHouse only
    // To debug, use ClickHouse client directly or create a new ClickHouse-based debug endpoint
    res.json({
        message: 'Debug endpoint disabled - system migrated to ClickHouse',
        suggestion: 'Use ClickHouse client or create a ClickHouse-based debug query'
    });
};

// ==================== NEW: Dedicated Section Endpoints ====================

/**
 * Get Overview Data (topMetrics, summaryMetrics, performanceMetricsKpis)
 */
export const getOverview = async (req, res) => {
    try {
        const filters = applyQcDateFilter({ ...req.query }, req);
        console.log('[getOverview] API call received with filters:', filters);
        const data = await watchTowerService.getOverview(filters);
        res.json(data);
    } catch (error) {
        console.error('Error fetching overview:', error);
        res.status(500).json({ error: error.message, stack: error.stack });
    }
};

/**
 * Get Performance Metrics KPIs (Share of Search, ROAS, Conversion, etc.)
 */
export const getPerformanceMetrics = async (req, res) => {
    try {
        const filters = applyQcDateFilter({ ...req.query }, req);
        console.log('[getPerformanceMetrics] API call received with filters:', filters);
        const data = await watchTowerService.getPerformanceMetrics(filters);
        res.json(data);
    } catch (error) {
        console.error('Error fetching performance metrics:', error);
        res.status(500).json({ error: error.message, stack: error.stack });
    }
};

/**
 * Get Platform Overview Data
 */
export const getPlatformOverview = async (req, res) => {
    try {
        const filters = applyQcDateFilter({ ...req.query }, req);
        console.log('[getPlatformOverview] API call received with filters:', filters);
        const data = await watchTowerService.getPlatformOverview(filters);
        res.json(data);
    } catch (error) {
        console.error('Error fetching platform overview:', error);
        res.status(500).json({ error: error.message, stack: error.stack });
    }
};

async function loadPlatformOverview(filters, overviewPlatformKey, load) {
    if (filters.breakdown !== 'platform') return load(filters);

    const names = String(filters.platform || '').split(',').map(name => name.trim().toLowerCase());
    const rows = new Map();
    for (const platform of new Set(names)) {
        if (!platform || ['none', 'all', 'all platforms'].includes(platform)) continue;
        const entities = await dbStorage.run(
            { ...dbStorage.getStore(), querySettings: { max_threads: 2 } },
            () => load({ ...filters, platform, [overviewPlatformKey]: platform })
        );
        for (const entity of entities) {
            const id = entity.label.trim().toLowerCase();
            if (!rows.has(id)) rows.set(id, { ...entity, key: id, columns: [] });
            rows.get(id).columns.push(...entity.columns.map(column => ({ ...column, platform })));
        }
    }
    return Array.from(rows.values());
}

/**
 * Get Month Overview Data
 */
export const getMonthOverview = async (req, res) => {
    try {
        const filters = applyQcDateFilter({ ...req.query }, req);
        console.log('[getMonthOverview] API call received with filters:', filters);
        const data = await loadPlatformOverview(filters, 'monthOverviewPlatform', watchTowerService.getMonthOverview);
        res.json(data);
    } catch (error) {
        console.error('Error fetching month overview:', error);
        res.status(500).json({ error: error.message, stack: error.stack });
    }
};

/**
 * Get Category Overview Data
 */
export const getCategoryOverview = async (req, res) => {
    try {
        const filters = applyQcDateFilter({ ...req.query }, req);
        console.log('[getCategoryOverview] API call received with filters:', filters);
        const data = await loadPlatformOverview(filters, 'categoryOverviewPlatform', watchTowerService.getCategoryOverview);
        res.json(data);
    } catch (error) {
        console.error('Error fetching category overview:', error);
        res.status(500).json({ error: error.message, stack: error.stack });
    }
};

/**
 * Get Brands Overview Data
 */
export const getBrandsOverview = async (req, res) => {
    try {
        const filters = applyQcDateFilter({ ...req.query }, req);
        console.log('[getBrandsOverview] API call received with filters:', filters);
        const data = await loadPlatformOverview(filters, 'brandsOverviewPlatform', watchTowerService.getBrandsOverview);
        res.json(data);
    } catch (error) {
        console.error('Error fetching brands overview:', error);
        res.status(500).json({ error: error.message, stack: error.stack });
    }
};

/**
 * Get KPI Trends Data for Performance Metrics
 */
export const getKpiTrends = async (req, res) => {
    try {
        const src = req.method === 'POST' ? { ...req.query, ...req.body } : req.query;
        const rawFilters = {
            platform: src.platform || "All",
            location: src.location && src.location !== 'All India' ? src.location : 'All',
            brand: src.brand || "All",
            subBrand: src.subBrand || src.sub_brand || "All",
            category: src.category || "All",
            subCategory: src.subCategory || src.sub_category || src['subCategory[]'] || src['sub_category[]'],
            channel: src.channel,
            period: src.period,
            timeStep: src.timeStep,
            startDate: src.startDate,
            endDate: src.endDate,
            sku: src.sku || src.skuName || src['sku[]'] || src['skuName[]'],
            skuName: src.skuName || src.sku || src['skuName[]'] || src['sku[]'],
            skuCode: src.skuCode || src['skuCode[]'],
            sapCode: src.sapCode || src['sapCode[]'] || src.sap_code,
            msl: src.msl,
            resellerName: src.resellerName,
            dimension: src.dimension,
            dimensionValue: src.dimensionValue,
            drlSource: src.drlSource || src.drl_source || src.drlMode
        };
        const filters = applyQcDateFilter(rawFilters, req);
        console.log('[getKpiTrends] API call received with filters:', filters);
        const data = await watchTowerService.getKpiTrends(filters);
        res.json(data);
    } catch (error) {
        console.error('Error fetching KPI trends:', error);
        res.status(500).json({ error: error.message, stack: error.stack });
    }
};

/**
 * Get dynamic filter options for trends drawer
 */
export const getTrendsFilterOptions = async (req, res) => {
    try {
        const filters = applyQcDateFilter({ ...req.query }, req);
        const { filterType, platform, brand, subBrand, category, resellerName, sku, skuName, msl, period, startDate, endDate, maxAllowedDate } = filters;
        const subCategory = filters.subCategory || filters.sub_category || filters['subCategory[]'] || filters['sub_category[]'];
        const dbName = req.user?.dbName?.toLowerCase();
        console.log('[getTrendsFilterOptions] API call for:', { filterType, platform, brand, subBrand, category, subCategory, resellerName, sku, skuName, msl, period, startDate, endDate, dbName });
        const data = await watchTowerService.getTrendsFilterOptions({ filterType, platform, brand, subBrand, category, subCategory, resellerName, sku, skuName, msl, period, startDate, endDate, maxAllowedDate, dbName });
        res.json(data);
    } catch (error) {
        console.error('[getTrendsFilterOptions] Error:', error);
        res.status(500).json({ error: 'Internal Server Error', message: error.message });
    }
};

/**
 * Get competition brand data
 * GET /api/watchtower/competition
 * Query params: platform, location, category, period
 */
export const getCompetition = async (req, res) => {
    try {
        const rawFilters = {
            platform: req.query.platform || 'All',
            location: req.query.location && req.query.location !== 'All India' ? req.query.location : 'All',
            category: req.query.category || 'All',
            subCategory: req.query.subCategory || req.query.sub_category || req.query['subCategory[]'] || req.query['sub_category[]'] || 'All',
            brand: req.query.brand || 'All',
            sku: req.query.sku || 'All',
            channel: req.query.channel,
            period: req.query.period || '1M',
            resellerName: req.query.resellerName || undefined,
            msl: req.query.msl || 'All',
            startDate: req.query.startDate,
            endDate: req.query.endDate
        };
        const filters = applyQcDateFilter(rawFilters, req);

        console.log('[getCompetition] Request:', filters);
        const data = await watchTowerService.getCompetitionData(filters);
        res.json(data);
    } catch (error) {
        console.error('[getCompetition] Error:', error);
        res.status(500).json({ error: 'Internal Server Error', message: error.message });
    }
};

/**
 * Get competition filter options (locations and categories)
 * GET /api/watchtower/competition-filter-options
 */
export const getCompetitionFilterOptions = async (req, res) => {
    try {
        const filters = { ...req.query, ...req.body };
        const { platform, location, category, brand, context, resellerName, includeSubCategories } = filters;
        const subCategory = filters['subCategory[]'] || filters.subCategory || filters['sub_category[]'] || filters.sub_category;
        const resolvedLocation = location && location !== 'All India' ? location : 'All';
        console.log('[getCompetitionFilterOptions] API call with:', { platform, location: resolvedLocation, category, subCategory, brand, context, resellerName, includeSubCategories });
        const data = await watchTowerService.getCompetitionFilterOptions({
            platform: platform || 'All',
            location: resolvedLocation,
            category: category || 'All',
            subCategory: subCategory || 'All',
            brand: brand || 'All',
            context: context || undefined,
            resellerName: resellerName || undefined,
            includeSubCategories
        });

        res.json(data);
    } catch (error) {
        console.error('[getCompetitionFilterOptions] Error:', error);
        res.status(500).json({ error: 'Internal Server Error', message: error.message });
    }
};

/**
 * Get multi-brand KPI trends for Competition page
 * GET/POST /api/watchtower/competition-brand-trends
 * POST body supports `skus` as an array (for SKU names containing commas)
 */
export const getCompetitionBrandTrends = async (req, res) => {
    try {
        // Merge query params and body to support both GET and POST
        const params = applyQcDateFilter({ ...req.query, ...req.body }, req);
        const { brands, skus, category, period, location, platform, timeStep, startDate, endDate, maxAllowedDate, isQcUser } = params;
        const resolvedLocation = location && location !== 'All India' ? location : 'All';
        console.log('[getCompetitionBrandTrends] Request:', { brands, skus: Array.isArray(skus) ? `[array:${skus.length}]` : skus, location: resolvedLocation, platform, category, period, timeStep, msl: params.msl });
        const data = await watchTowerService.getCompetitionBrandTrends({
            brands,
            skus,
            location: resolvedLocation,
            platform: platform || 'All',
            category,
            subCategory: params.subCategory || params.sub_category || params['subCategory[]'] || params['sub_category[]'] || 'All',
            period,
            timeStep,
            startDate,
            endDate,
            maxAllowedDate,
            isQcUser,
            resellerName: params.resellerName || undefined,
            msl: params.msl || 'All'
        });

        res.json(data);
    } catch (error) {
        console.error('[getCompetitionBrandTrends] Error:', error);
        res.status(500).json({ error: 'Internal Server Error', message: error.message });
    }
};

/**
 * Get Dark Store Count from rb_location_darkstore table
 * GET /api/watchtower/dark-store-count
 */
export const getDarkStoreCount = async (req, res) => {
    try {
        const rawFilters = {
            platform: req.query.platform || 'All',
            location: req.query.location && req.query.location !== 'All India' ? req.query.location : 'All',
            channel: req.query.channel,
            startDate: req.query.startDate,
            endDate: req.query.endDate
        };
        const filters = applyQcDateFilter(rawFilters, req);

        console.log('[getDarkStoreCount] Request:', filters);
        const data = await watchTowerService.getDarkStoreCount(filters);
        res.json(data);
    } catch (error) {
        console.error('[getDarkStoreCount] Error:', error);
        res.status(500).json({ error: 'Internal Server Error', message: error.message });
    }
};
/**
 * Get Top Actions counts (Store count and SKU count)
 * GET /api/watchtower/top-actions
 */
export const getTopActions = async (req, res) => {
    try {
        const rawFilters = {
            platform: req.query.platform || 'All',
            location: req.query.location && req.query.location !== 'All India' ? req.query.location : 'All',
            channel: req.query.channel,
            category: req.query.category,
            endDate: req.query.endDate
        };
        const filters = applyQcDateFilter(rawFilters, req);

        console.log('[getTopActions] Request:', filters);
        const data = await watchTowerService.getTopActions(filters);
        res.json(data);
    } catch (error) {
        console.error('[getTopActions] Error:', error);
        res.status(500).json({ error: 'Internal Server Error', message: error.message });
    }
};/**
 * Get OSA Deep Dive table data
 * GET /api/watchtower/osa-deep-dive
 */
export const getOsaDeepDive = async (req, res) => {
    try {
        const rawFilters = {
            platform: req.query.platform || 'All',
            location: req.query.location && req.query.location !== 'All India' ? req.query.location : 'All',
            channel: req.query.channel,
            category: req.query.category,
            endDate: req.query.endDate
        };
        const filters = applyQcDateFilter(rawFilters, req);

        console.log('[getOsaDeepDive] Request:', filters);
        const data = await watchTowerService.getOsaDeepDive(filters);
        res.json(data);
    } catch (error) {
        console.error('[getOsaDeepDive] Error:', error);
        res.status(500).json({ error: 'Internal Server Error', message: error.message });
    }
};

/**
 * Get SKU Overview for Performance Matrix
 * GET /api/watchtower/sku-overview
 */
export const getSkuOverview = async (req, res) => {
    try {
        const filters = applyQcDateFilter({ ...req.query }, req);
        console.log('[getSkuOverview] API call received with filters:', filters);
        const data = await watchTowerService.getSkuOverview(filters);
        res.json(data);
    } catch (error) {
        console.error('[getSkuOverview] Error:', error);
        res.status(500).json({ error: 'Internal Server Error', message: error.message });
    }
};

/**
 * Get City Overview for Performance Matrix
 * GET /api/watchtower/city-overview
 */
export const getCityOverview = async (req, res) => {
    try {
        const filters = applyQcDateFilter({ ...req.query }, req);
        console.log('[getCityOverview] API call received with filters:', filters);
        const data = await loadPlatformOverview(filters, 'cityOverviewPlatform', watchTowerService.getCityOverview);
        res.json(data);
    } catch (error) {
        console.error('[getCityOverview] Error:', error);
        res.status(500).json({ error: 'Internal Server Error', message: error.message });
    }
};

/**
 * Get Performance Breakdown table data
 * GET /api/watchtower/performance-breakdown
 */
export const getPerformanceBreakdown = async (req, res) => {
    try {
        const filters = applyQcDateFilter({ ...req.query }, req);
        console.log('[getPerformanceBreakdown] API call received with filters:', filters);
        const data = await watchTowerService.getPerformanceBreakdownData(filters);
        res.json(data);
    } catch (error) {
        console.error('[getPerformanceBreakdown] Error:', error);
        res.status(500).json({ error: 'Internal Server Error', message: error.message });
    }
};

/**
 * Get distinct Product names (SKUs) from rb_pdp_olap
 * GET /api/watchtower/products
 */
export const getProducts = async (req, res) => {
    try {
        const { platform, brand, category } = req.query;
        const products = await watchTowerService.getProducts({ platform, brand, category });
        res.json(products);
    } catch (error) {
        console.error('[getProducts] Error:', error);
        res.json([]);
    }
};

/**
 * Get products with identifiers for the SKU filter dropdown
 * GET /api/watchtower/products-with-sap
 * Returns [{name, sapCode, webPid}] for all clients
 */
export const getProductsWithSap = async (req, res) => {
    try {
        const dateFilters = extractDateRangeParams(req);
        const { platform, brand, category, subBrand, sub_brand, msl, period } = req.query;
        const products = await watchTowerService.getProductsWithSap({
            platform, brand, category, subBrand: subBrand || sub_brand, msl, period, ...dateFilters
        });
        res.json(products);
    } catch (error) {
        console.error('[getProductsWithSap] Error:', error);
        res.json([]);
    }
};

/**
 * Get distinct Sub Brands from rb_pdp_olap if column exists
 * GET /api/watchtower/sub-brands
 */
export const getSubBrands = async (req, res) => {
    try {
        const dateFilters = extractDateRangeParams(req);
        const { platform, brand, category, resellerName, period } = req.query;
        const dbName = req.user?.dbName?.toLowerCase();
        const subBrands = await watchTowerService.getSubBrands({
            platform, brand, category, resellerName, period, ...dateFilters, dbName
        });
        res.json(subBrands);
    } catch (error) {
        console.error('[getSubBrands] Error:', error);
        res.json([]);
    }
};

/**
 * Get distinct Product Categories from rb_pdp_olap
 * GET /api/watchtower/product-categories
 */
export const getProductCategories = async (req, res) => {
    try {
        const dateFilters = extractDateRangeParams(req);
        const filters = { ...req.query, ...dateFilters };
        const productCategories = await watchTowerService.getProductCategories(filters);
        res.json(productCategories);
    } catch (error) {
        console.error('[getProductCategories] Error:', error.message, error.stack);
        res.status(500).json({ error: error.message, stack: error.stack });
    }
};

/**
 * Get Max Dates for all key tables (REST fallback for WebSocket)
 * GET /api/watchtower/max-dates-all
 * Returns the same data as the WebSocket `maxDateUpdate` event.
 * Used when WebSocket is unavailable (e.g., nginx not proxying /socket.io).
 */
export const getMaxDatesAll = async (req, res) => {
    try {
        const { fetchMaxDates } = await import('../config/socket.js');
        const dbName = req.user?.dbName;
        if (!dbName) {
            return res.status(400).json({ error: 'No database context available' });
        }
        const maxAllowed = getMaxAllowedDate(req);
        console.log(`[getMaxDatesAll] Fetching max dates for db: ${dbName}, maxAllowed: ${maxAllowed}`);
        const dates = await fetchMaxDates(dbName, maxAllowed);
        res.json({
            ...dates,
            updatedAt: new Date().toISOString(),
        });
    } catch (error) {
        console.error('[getMaxDatesAll] Error:', error.message);
        res.status(500).json({ error: 'Failed to fetch max dates' });
    }
};

export const getWatchTowerCascadedFilters = async (req, res) => {
    try {
        const dateFilters = extractDateRangeParams(req);
        const { channel, platform, category, brand, state, location, sapCode, subBrand, tier1Only } = req.query;
        const data = await watchTowerService.getWatchTowerCascadedFilters({
            channel: channel || 'All',
            platform: platform || 'All',
            category: category || 'All',
            brand: brand || 'All',
            state: state || 'All',
            location: location || 'All',
            startDate: dateFilters.startDate,
            endDate: dateFilters.endDate,
            maxAllowedDate: dateFilters.maxAllowedDate,
            sapCode: sapCode || 'All',
            subBrand: subBrand || 'All',
            tier1Only: tier1Only === 'true'
        });
        res.json(data);
    } catch (error) {
        console.error('[getWatchTowerCascadedFilters] Error:', error);
        res.status(500).json({ error: 'Internal Server Error', message: error.message });
    }
};

export const getMsls = async (req, res) => {
    try {
        const dbName = req.user?.dbName?.toLowerCase();
        const dateFilters = extractDateRangeParams(req);
        const data = await watchTowerService.getMsls({ ...req.query, ...dateFilters, dbName });
        res.json(data);
    } catch (error) {
        console.error('[getMsls] Error in controller:', error);
        res.status(500).json({ error: 'Internal Server Error', message: error.message });
    }
};

export const getCrossPlatformBrandMatrix = async (req, res) => {
    try {
        const filters = applyQcDateFilter({ ...req.query, ...req.body }, req);
        console.log('[getCrossPlatformBrandMatrix] Controller hit with filters:', filters);
        const data = await watchTowerService.getCrossPlatformBrandMatrix(filters);
        res.json(data);
    } catch (error) {
        console.error('[getCrossPlatformBrandMatrix] Error in controller:', error);
        res.status(500).json({ error: 'Internal Server Error', message: error.message });
    }
};


