import inventoryAnalysisService from '../services/inventoryAnalysisService.js';
import { applyQcDateFilter } from '../helper/qcDateHelper.js';

/**
 * Get Inventory Overview with DOH, DRR, and Total Boxes Required
 */
export const GetInventoryOverview = async (req, res) => {
    try {
        const filters = applyQcDateFilter({ ...req.query }, req);
        const data = await inventoryAnalysisService.getInventoryOverview(filters);
        res.json(data);
    } catch (error) {
        console.error('Error fetching inventory overview:', error);
        res.status(500).json({ error: 'Internal Server Error' });
    }
};

/**
 * Get available channels for inventory analysis filters
 */
const extractInvDateFilters = (req) => {
    const hasStart = Boolean(req.query.startDate);
    const hasEnd = Boolean(req.query.endDate);
    if (!hasStart && !hasEnd) return { startDate: null, endDate: null };
    const dated = applyQcDateFilter({ startDate: req.query.startDate || null, endDate: req.query.endDate || null }, req);
    return {
        startDate: hasStart ? (dated.startDate || null) : null,
        endDate: dated.endDate || null,
    };
};

export const GetInventoryChannels = async (req, res) => {
    try {
        const dateFilters = extractInvDateFilters(req);
        const channels = await inventoryAnalysisService.getChannels(dateFilters);
        res.json(channels);
    } catch (error) {
        console.error('Error fetching inventory channels:', error);
        res.status(500).json({ error: 'Internal Server Error' });
    }
};

/**
 * Get available platforms for inventory analysis filters
 */
export const GetInventoryPlatforms = async (req, res) => {
    try {
        const { channel, productType } = req.query;
        const dateFilters = extractInvDateFilters(req);
        const platforms = await inventoryAnalysisService.getPlatforms(channel, productType, dateFilters);
        res.json(platforms);
    } catch (error) {
        console.error('Error fetching inventory platforms:', error);
        res.status(500).json({ error: 'Internal Server Error' });
    }
};

/**
 * Get available brands for inventory analysis filters
 */
export const GetInventoryBrands = async (req, res) => {
    try {
        const { channel, platform, category, productType } = req.query;
        const dateFilters = extractInvDateFilters(req);
        const brands = await inventoryAnalysisService.getBrands(channel, platform, category, productType, dateFilters);
        res.json(brands);
    } catch (error) {
        console.error('Error fetching inventory brands:', error);
        res.status(500).json({ error: 'Internal Server Error' });
    }
};

/**
 * Get available categories for inventory analysis filters
 */
export const GetInventoryCategories = async (req, res) => {
    try {
        const { channel, platform, productType } = req.query;
        const dateFilters = extractInvDateFilters(req);
        const categories = await inventoryAnalysisService.getCategories(channel, platform, productType, dateFilters);
        res.json(categories);
    } catch (error) {
        console.error('Error fetching inventory categories:', error);
        res.status(500).json({ error: 'Internal Server Error' });
    }
};

/**
 * Get available locations for inventory analysis filters
 */
export const GetInventoryLocations = async (req, res) => {
    try {
        const { channel, platform, brand, category, productType } = req.query;
        const dateFilters = extractInvDateFilters(req);
        const locations = await inventoryAnalysisService.getLocations(channel, platform, brand, category, productType, dateFilters);
        res.json(locations);
    } catch (error) {
        console.error('Error fetching inventory locations:', error);
        res.status(500).json({ error: 'Internal Server Error' });
    }
};

/**
 * Get available MSL values for inventory analysis filters
 */
export const GetInventoryMsls = async (req, res) => {
    try {
        const { channel, platform, category, brand, location, productType } = req.query;
        const dateFilters = extractInvDateFilters(req);
        const msls = await inventoryAnalysisService.getMsls(channel, platform, category, brand, location, productType, dateFilters);
        res.json(msls);
    } catch (error) {
        console.error('Error fetching inventory MSL values:', error);
        res.status(500).json({ error: 'Internal Server Error' });
    }
};

/**
 * Get Inventory Matrix data
 */
export const GetInventoryMatrix = async (req, res) => {
    try {
        const filters = applyQcDateFilter({ ...req.query }, req);
        const data = await inventoryAnalysisService.getInventoryMatrix(filters);
        res.json(data);
    } catch (error) {
        console.error('Error fetching inventory matrix:', error);
        res.status(500).json({ error: 'Internal Server Error' });
    }
};

/**
 * Get City-SKU Inventory Matrix for drilldown
 */
export const GetCitySkuMatrix = async (req, res) => {
    try {
        const filters = applyQcDateFilter({ ...req.query }, req);
        const data = await inventoryAnalysisService.getCitySkuMatrix(filters);
        res.json(data);
    } catch (error) {
        console.error('Error fetching city-sku inventory matrix:', error);
        res.status(500).json({ error: 'Internal Server Error' });
    }
};
