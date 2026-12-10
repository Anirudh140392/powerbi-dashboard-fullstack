import { getPricingKpis, getPricingInsights, getEcpComparison, getEcpByBrand, getDiscountByCategory, getDiscountByBrand, getEcpWeekdayWeekend, getBrandPriceOverview, getBrandDiscountTrend, getEcpByCity, getDimensionOverview, getDimensionTrends, getPricingCompetition, getPricingCompetitionTrends, getPricingPlatforms, getPricingChannels, getPricingSubCategories } from '../controllers/pricingAnalysisController.js';
import { getOneViewPriceGrid } from '../controllers/oneViewPriceGridController.js';

export default (app) => {
    /**
     * @swagger
     * /api/pricing-analysis/kpis:
     *   get:
     *     summary: Get Pricing KPIs
     *     description: Retrieve metrics for Pricing Analysis (Discount, Weighted Discount, Price Per Unit, RPI, ASP, MRP)
     *     responses:
     *       200:
     *         description: Successful response
     */
    app.get('/api/pricing-analysis/kpis', getPricingKpis);

    /**
     * @swagger
     * /api/pricing-analysis/insights:
     *   get:
     *     summary: Get Pricing Insights
     *     description: Retrieve Price Drop and Price Hike signals
     *     responses:
     *       200:
     *         description: Successful response
     */
    app.get('/api/pricing-analysis/insights', getPricingInsights);

    /**
     * @swagger
     * /api/pricing-analysis/dimension-overview:
     *   get:
     *     summary: Get Pricing Dimension Overview
     *     description: Retrieve metrics grouped by Category or Location
     *     responses:
     *       200:
     *         description: Successful response
     */
    app.get('/api/pricing-analysis/dimension-overview', getDimensionOverview);

    /**
     * @swagger
     * /api/pricing-analysis/ecp-comparison:
     *   get:
     *     summary: Get ECP Comparison between two time periods
     *     description: Compares ECP (Effective Consumer Price) between selected and comparison date ranges, grouped by Platform and Brand.
     *     parameters:
     *       - in: query
     *         name: platform
     *         schema:
     *           type: string
     *         description: Filter by platform (e.g., Blinkit, Instamart, Zepto)
     *       - in: query
     *         name: location
     *         schema:
     *           type: string
     *         description: Filter by location/city
     *       - in: query
     *         name: startDate
     *         schema:
     *           type: string
     *           format: date
     *         description: Start date of current period (YYYY-MM-DD)
     *       - in: query
     *         name: endDate
     *         schema:
     *           type: string
     *           format: date
     *         description: End date of current period (YYYY-MM-DD)
     *       - in: query
     *         name: compareStartDate
     *         schema:
     *           type: string
     *           format: date
     *         description: Start date of comparison period (YYYY-MM-DD)
     *       - in: query
     *         name: compareEndDate
     *         schema:
     *           type: string
     *           format: date
     *         description: End date of comparison period (YYYY-MM-DD)
     *     responses:
     *       200:
     *         description: Successful response with ECP comparison data
     */
    app.get('/api/pricing-analysis/ecp-comparison', getEcpComparison);

    /**
     * @swagger
     * /api/pricing-analysis/ecp-by-brand:
     *   get:
     *     summary: Get ECP by Brand data
     *     description: Returns average MRP and ECP (Selling Price) grouped by Brand for a platform.
     *     parameters:
     *       - in: query
     *         name: platform
     *         schema:
     *           type: string
     *         description: Filter by platform (required)
     *       - in: query
     *         name: location
     *         schema:
     *           type: string
     *         description: Filter by location/city
     *       - in: query
     *         name: startDate
     *         schema:
     *           type: string
     *           format: date
     *         description: Start date (YYYY-MM-DD)
     *       - in: query
     *         name: endDate
     *         schema:
     *           type: string
     *           format: date
     *         description: End date (YYYY-MM-DD)
     *     responses:
     *       200:
     *         description: Successful response with ECP by Brand data
     */
    app.get('/api/pricing-analysis/ecp-by-brand', getEcpByBrand);

    /**
     * @swagger
     * /api/pricing-analysis/discount-by-category:
     *   get:
     *     summary: Get average discount by Category per Platform
     *     description: Returns average discount % for each category across all platforms (Blinkit, Instamart, Zepto).
     *     parameters:
     *       - in: query
     *         name: startDate
     *         schema:
     *           type: string
     *           format: date
     *         description: Start date (YYYY-MM-DD)
     *       - in: query
     *         name: endDate
     *         schema:
     *           type: string
     *           format: date
     *         description: End date (YYYY-MM-DD)
     *     responses:
     *       200:
     *         description: Successful response with discount by category data
     */
    app.get('/api/pricing-analysis/discount-by-category', getDiscountByCategory);

    /**
     * @swagger
     * /api/pricing-analysis/discount-by-brand:
     *   get:
     *     summary: Get average discount by Brand within a Category per Platform
     *     description: Returns average discount % for each brand in a specific category across all platforms.
     *     parameters:
     *       - in: query
     *         name: category
     *         required: true
     *         schema:
     *           type: string
     *         description: Category to drill down into
     *       - in: query
     *         name: startDate
     *         schema:
     *           type: string
     *           format: date
     *         description: Start date (YYYY-MM-DD)
     *       - in: query
     *         name: endDate
     *         schema:
     *           type: string
     *           format: date
     *         description: End date (YYYY-MM-DD)
     *     responses:
     *       200:
     *         description: Successful response with discount by brand data
     */
    app.get('/api/pricing-analysis/discount-by-brand', getDiscountByBrand);

    /**
     * @swagger
     * /api/pricing-analysis/ecp-weekday-weekend:
     *   get:
     *     summary: Get ECP by Brand split by Weekday vs Weekend
     *     description: Returns average ECP (Selling Price) for each brand, split by weekday (Mon-Fri) and weekend (Sat-Sun).
     *     parameters:
     *       - in: query
     *         name: platform
     *         schema:
     *           type: string
     *         description: Filter by platform
     *       - in: query
     *         name: location
     *         schema:
     *           type: string
     *         description: Filter by location/city
     *       - in: query
     *         name: startDate
     *         schema:
     *           type: string
     *           format: date
     *         description: Start date (YYYY-MM-DD)
     *       - in: query
     *         name: endDate
     *         schema:
     *           type: string
     *           format: date
     *         description: End date (YYYY-MM-DD)
     *       - in: query
     *         name: brand
     *         schema:
     *           type: string
     *         description: Filter by specific brand
     *     responses:
     *       200:
     *         description: Successful response with ECP weekday/weekend data
     */
    app.get('/api/pricing-analysis/ecp-weekday-weekend', getEcpWeekdayWeekend);

    /**
     * @swagger
     * /api/pricing-analysis/brand-price-overview:
     *   get:
     *     summary: Get Brand Price Overview data
     *     description: Returns ECP data grouped by Brand, Platform, and Gram Size
     *     parameters:
     *       - in: query
     *         name: startDate
     *         schema:
     *           type: string
     *           format: date
     *         description: Start date (YYYY-MM-DD)
     *       - in: query
     *         name: endDate
     *         schema:
     *           type: string
     *           format: date
     *         description: End date (YYYY-MM-DD)
     *     responses:
     *       200:
     *         description: Successful response with brand price overview data
     */
    app.get('/api/pricing-analysis/brand-price-overview', getBrandPriceOverview);

    /**
     * @swagger
     * /api/pricing-analysis/one-view-price-grid:
     *   get:
     *     summary: Get One View Price Grid data
     *     description: Returns date-wise product pricing data with all columns filterable
     *     parameters:
     *       - in: query
     *         name: startDate
     *         required: true
     *         schema:
     *           type: string
     *           format: date
     *         description: Start date (YYYY-MM-DD)
     *       - in: query
     *         name: endDate
     *         required: true
     *         schema:
     *           type: string
     *           format: date
     *         description: End date (YYYY-MM-DD)
     *       - in: query
     *         name: platform
     *         schema:
     *           type: string
     *         description: Filter by platform
     *       - in: query
     *         name: brand
     *         schema:
     *           type: string
     *         description: Filter by brand
     *       - in: query
     *         name: product
     *         schema:
     *           type: string
     *         description: Filter by product name (partial match)
     *       - in: query
     *         name: skuType
     *         schema:
     *           type: string
     *           enum: [Own, Competition]
     *         description: Filter by SKU type (Own/Competition)
     *       - in: query
     *         name: format
     *         schema:
     *           type: string
     *         description: Filter by format (Category)
     *       - in: query
     *         name: ml
     *         schema:
     *           type: string
     *         description: Filter by ML/quantity
     *     responses:
     *       200:
     *         description: Successful response with one view price grid data
     */
    app.get('/api/pricing-analysis/one-view-price-grid', getOneViewPriceGrid);

    /**
     * @swagger
     * /api/pricing-analysis/brand-discount-trend:
     *   get:
     *     summary: Get Brand Discount Trend on monthly basis
     *     description: Returns brand-wise average discount data grouped by month for chart visualization
     *     parameters:
     *       - in: query
     *         name: startDate
     *         required: true
     *         schema:
     *           type: string
     *           format: date
     *         description: Start date (YYYY-MM-DD)
     *       - in: query
     *         name: endDate
     *         required: true
     *         schema:
     *           type: string
     *           format: date
     *         description: End date (YYYY-MM-DD)
     *       - in: query
     *         name: platform
     *         schema:
     *           type: string
     *         description: Filter by platform (e.g., Blinkit, Zepto, Instamart)
     *     responses:
     *       200:
     *         description: Successful response with brand discount trend data
     *         content:
     *           application/json:
     *             schema:
     *               type: object
     *               properties:
     *                 success:
     *                   type: boolean
     *                 data:
     *                   type: object
     *                   properties:
     *                     months:
     *                       type: array
     *                       items:
     *                         type: string
     *                     series:
     *                       type: array
     *                       items:
     *                         type: object
     *                         properties:
     *                           name:
     *                             type: string
     *                           data:
     *                             type: array
     *                             items:
     *                               type: number
     */
    app.get('/api/pricing-analysis/brand-discount-trend', getBrandDiscountTrend);

    /**
     * @swagger
     * /api/pricing-analysis/ecp-by-city:
     *   get:
     *     summary: Get ECP and Discount by City and Brand
     *     description: Returns average ECP and Discount grouped by City, Brand, and Platform.
     *     parameters:
     *       - in: query
     *         name: platform
     *         schema:
     *           type: string
     *       - in: query
     *         name: startDate
     *         schema:
     *           type: string
     *           format: date
     *       - in: query
     *         name: endDate
     *         schema:
     *           type: string
     *           format: date
     *       - in: query
     *         name: city
     *         schema:
     *           type: string
     *       - in: query
     *         name: brand
     *         schema:
     *           type: string
     *     responses:
     *       200:
     *         description: Successful response with ECP by city data
     */
    app.get('/api/pricing-analysis/ecp-by-city', getEcpByCity);

    /**
     * @swagger
     * /api/pricing-analysis/dimension-trends:
     *   get:
     *     summary: Get Pricing KPI time-series for a category or city
     *     description: Returns daily/weekly/monthly trend of Discount, PricePerUnit, RPI, ASP for a given dimension value (category or city).
     */
    app.get('/api/pricing-analysis/dimension-trends', getDimensionTrends);
    app.post('/api/pricing-analysis/dimension-trends', getDimensionTrends);

    /**
     * @swagger
     * /api/pricing-analysis/competition:
     *   get:
     *     summary: Get brand-level and SKU-level pricing competition data
     *     description: Returns Discount, PricePerUnit, RPI, ASP grouped by Brand and SKU for the Competition tab in the Category Overview drawer.
     */
    app.get('/api/pricing-analysis/competition', getPricingCompetition);

    /**
     * @swagger
     * /api/pricing-analysis/competition-trends:
     *   get:
     *     summary: Get trend metrics for selected brands or SKUs
     *     description: Returns Discount, PricePerUnit, RPI, ASP over time for given targets
     */
    app.get('/api/pricing-analysis/competition-trends', getPricingCompetitionTrends);

    app.get('/api/pricing-analysis/platforms', getPricingPlatforms);
    app.get('/api/pricing-analysis/channels', getPricingChannels);
    app.get('/api/pricing-analysis/sub-categories', getPricingSubCategories);
};
