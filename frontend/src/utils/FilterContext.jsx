import React, { createContext, useState, useEffect, useCallback, useRef } from "react";
import { useLocation } from "react-router-dom";
import axiosInstance from "../api/axiosInstance";
import dayjs from "dayjs";
import { useAuth } from "./AuthContext";

if (typeof window !== "undefined") {
    window.dayjs = dayjs;
}

export const FilterContext = createContext();

// Context ready states so children know when async data has loaded
export const initialContextLoaded = (ctx) => ctx.datesFetched && ctx.platformsFetched;


// Dynamic initial filter arrays (populated strictly from live API endpoints)
const FALLBACK_PLATFORMS = [];
const FALLBACK_CATEGORIES = [];
const FALLBACK_LOCATIONS = [];
const FALLBACK_BRANDS = [];
const FALLBACK_CHANNELS = [];

export const normalizePlatformMatch = (p, list) => {
    if (!p || !Array.isArray(list) || list.length === 0) return null;
    const clean = String(p).trim().toLowerCase().replace(/[^a-z0-9]/g, '');
    return list.find(item => String(item).trim().toLowerCase().replace(/[^a-z0-9]/g, '') === clean) || null;
};

export const FilterProvider = ({ children }) => {
    const { isLoggedIn } = useAuth();
    // Check if user is logged in (has a valid token) before making API calls
    const isAuthenticated = isLoggedIn || !!sessionStorage.getItem('token');

    // Channel state (fetched dynamically from rca_sku_dim)
    const [channels, setChannels] = useState(FALLBACK_CHANNELS);
    const [selectedChannel, setSelectedChannel] = useState("All");

    // Platform state
    const [platforms, setPlatforms] = useState([]);
    const [platformMetadata, setPlatformMetadata] = useState([]);
    const [platform, setPlatform] = useState("All");

    // Brand state
    const [brands, setBrands] = useState(FALLBACK_BRANDS);
    const [selectedBrand, setSelectedBrand] = useState("All");

    // Location state
    const [locations, setLocations] = useState(FALLBACK_LOCATIONS);
    const [selectedLocation, setSelectedLocation] = useState("All");

    // State (Location State) filter state
    const [states, setStates] = useState([]);
    const [selectedState, setSelectedState] = useState("All");

    // Additional Location Filters
    const [zones, setZones] = useState([]);
    const [selectedZone, setSelectedZone] = useState("All");
    const [metroFlags, setMetroFlags] = useState([]);
    const [selectedMetroFlag, setSelectedMetroFlag] = useState("All");
    const [pincodes, setPincodes] = useState([]);
    const [selectedPincode, setSelectedPincode] = useState("All");

    // Keyword state (for visibility analysis) - fetched dynamically from rb_kw_olap
    const [keywords, setKeywords] = useState([]);
    const [selectedKeyword, setSelectedKeyword] = useState(["All"]);

    // Keyword Type state (for visibility analysis) - fetched dynamically from rb_pm_olap
    const [keywordTypes, setKeywordTypes] = useState([]);
    const [selectedKeywordType, setSelectedKeywordType] = useState(["All"]);

    // Category state (from rca_sku_dim)
    const [categories, setCategories] = useState(FALLBACK_CATEGORIES);
    const [visibilityCategories, setVisibilityCategories] = useState(FALLBACK_CATEGORIES);
    const [selectedCategory, setSelectedCategory] = useState("All");

    // Sub Category state (for market share mamaearth dashboard)
    const [subCategories, setSubCategories] = useState([]);
    const [selectedSubCategory, setSelectedSubCategory] = useState("All");

    // Product Category state (from rb_pdp_olap)
    const [productCategories, setProductCategories] = useState([]);
    const [selectedProductCategory, setSelectedProductCategory] = useState("All");
    const [productCategoriesFetched, setProductCategoriesFetched] = useState(false);

    // Date Ranges
    const [timeStart, setTimeStart] = useState(dayjs().startOf('month'));
    const [timeEnd, setTimeEnd] = useState(dayjs());
    const [compareStart, setCompareStart] = useState(dayjs().startOf('month').subtract(1, 'month'));
    const [compareEnd, setCompareEnd] = useState(dayjs().subtract(1, 'month'));
    const [comparisonLabel, setComparisonLabel] = useState("VS PREV. PERIOD");
    const [maxDate, setMaxDate] = useState(dayjs());
    const [minDate, setMinDate] = useState(null);

    const [userSetDate, setUserSetDate] = useState(false);

    // Granularity toggle for charts: "daily" | "weekly" | "monthly"
    const [activeGranularity, setActiveGranularity] = useState("monthly");

    // Tracks if async data is loaded
    const [datesFetched, setDatesFetched] = useState(false);
    const [platformsFetched, setPlatformsFetched] = useState(false);

    // Content-specific filter mode (hides category filter on Content Analysis page)
    const [contentFilterMode, setContentFilterMode] = useState(false);

    // Visibility-specific segment toggle (My SKUs vs All SKUs)
    const [visibilityOwnBrandsOnly, setVisibilityOwnBrandsOnly] = useState(true);

    // SOS / BSR toggle mode
    const [visibilityMode, setVisibilityMode] = useState('sos');

    // Visibility rank filter (POSITION <= rank).
    const [selectedRank, setSelectedRank] = useState('Top 10');

    // MSL (Must Stock List) filter state
    const [msls, setMsls] = useState([]);
    const [selectedMsl, setSelectedMsl] = useState("All");

    // SAP Code filter state
    const [sapCodes, setSapCodes] = useState([]);
    const [selectedSapCode, setSelectedSapCode] = useState("All");

    // Sub Brand filter state
    const [subBrands, setSubBrands] = useState([]);
    const [selectedSubBrand, setSelectedSubBrand] = useState("All");

    // Availability Analysis Sub-category filter state (from rb_pdp_olap)
    const [availSubCategories, setAvailSubCategories] = useState([]);
    const [selectedAvailSubCategory, setSelectedAvailSubCategory] = useState("All");

    // Pricing Analysis Sub-category options state (from rb_pdp_olap if sub_category column exists)
    const [pricingSubCategories, setPricingSubCategories] = useState([]);

    // Product Type filter state (for Mars DB Pricing Analysis)
    const [productTypes, setProductTypes] = useState(["Silver", "Bronze", "Gold"]);
    const [selectedProductType, setSelectedProductType] = useState("All");

    // Priority Action specific filters
    const [paPriority, setPaPriority] = useState("All");
    const [paStatus, setPaStatus] = useState("All");
    const [paPlatform, setPaPlatform] = useState("All");
    const [paBrand, setPaBrand] = useState("All");
    const [paCity, setPaCity] = useState("All");
    const [paFilters, setPaFilters] = useState({
        statuses: [],
        platforms: [],
        brands: [],
        categories: [],
        cities: []
    });

    // Use react-router's useLocation instead of native hashchange for reliable route tracking
    const location = useLocation();
    
    // Track current path to detect page changes
    const [currentPath, setCurrentPath] = useState(location.pathname);

    useEffect(() => {
        console.log("[FilterContext] Path changed to:", location.pathname);
        setCurrentPath(location.pathname);
    }, [location.pathname]);

    // Race condition guard: prevents stale responses from overwriting fresh date state
    const dateRequestCounter = useRef(0);

    const datesInitialized = Boolean(timeStart && timeEnd);

    // ====== RESET STATE ON LOGOUT ======
    useEffect(() => {
        if (!isAuthenticated) {
            console.log("[FilterContext] Resetting state due to logout");
            setChannels(FALLBACK_CHANNELS);
            setSelectedChannel(FALLBACK_CHANNELS[0] || "All");
            setPlatforms([]);
            setPlatform("");
            setBrands(FALLBACK_BRANDS);
            setSelectedBrand("All");
            setLocations(FALLBACK_LOCATIONS);
            setSelectedLocation("All");
            setZones([]);
            setSelectedZone("All");
            setMetroFlags([]);
            setSelectedMetroFlag("All");
            setPincodes([]);
            setSelectedPincode("All");
            setKeywords([]);
            setSelectedKeyword(["All"]);
            setKeywordTypes([]);
            setSelectedKeywordType(["All"]);
            setCategories(FALLBACK_CATEGORIES);
            setVisibilityCategories(FALLBACK_CATEGORIES);
            setSelectedCategory("All");
            setSubCategories([]);
            setSelectedSubCategory("All");
            setAvailSubCategories([]);
            setPricingSubCategories([]);
            setSelectedAvailSubCategory("All");
            setProductCategories([]);
            setSelectedProductCategory("All");
            setProductTypes(["Silver", "Bronze", "Gold"]);
            setSelectedProductType("All");
            setPlatformsFetched(false);
            setVisibilityOwnBrandsOnly(true);
            setVisibilityMode('sos');
            setSelectedRank('Top 10');
            setUserSetDate(false);
            setMinDate(null);
        }
    }, [isAuthenticated]);

    // ====== FETCH LATEST DATES FROM DB (on mount and hash change) ======
    // Each page gets its max date from a specific table:
    //   Market Share      → rb_ms_olap  via /market-share/latest-date
    //   Visibility Analysis → rb_kw_olap via /visibility-analysis/latest-available-dates
    //   All other pages   → rb_pdp_olap via /watchtower/latest-available-month
    const refreshDates = useCallback(async () => {
        if (!isAuthenticated) return;

        const requestId = ++dateRequestCounter.current;
        setDatesFetched(false);
        try {
            const path = currentPath;
            const isMarketShare = path.includes('/market-share');
            const isVisibility = path.includes('/visibility-anlysis') || path.includes('/visibility-analysis');
            const isSecondary = path.includes('/secondary');
            const isPrimary = path.includes('/primary') && !path.includes('/watch-tower') && !path.includes('/watchtower');
            const isMop = path.includes('/mop-analysis');
            const isReviewRating = path.includes('/review-rating');

            let endpoint;
            let pageLabel;
            if (isReviewRating) {
                endpoint = '/review-rating/latest-date';
                pageLabel = 'Review Rating (rb_review_olap)';
            } else if (isMop) {
                endpoint = '/mop-analysis/latest-date';
                pageLabel = 'MOP Analysis (mop_master)';
            } else if (isMarketShare) {
                endpoint = '/market-share/latest-date';
                pageLabel = 'Market Share (rb_ms_olap)';
            } else if (isVisibility) {
                endpoint = '/visibility-analysis/latest-available-dates';
                pageLabel = 'Visibility Analysis (rb_kw_olap)';
            } else if (isSecondary) {
                endpoint = '/secondary-sales/latest-date';
                pageLabel = 'Secondary Sales (rb_secondary_olap)';
            } else if (isPrimary) {
                endpoint = '/primary-sales/latest-date';
                pageLabel = 'Primary Sales (rb_primary_olap)';
            } else {
                endpoint = '/watchtower/latest-available-month';
                pageLabel = 'Default (rb_pdp_olap)';
            }

            console.log(`[FilterContext] Fetching dates from ${endpoint} for ${pageLabel}...`);
            const res = await axiosInstance.get(endpoint);

            // Stale response guard: discard if a newer request was fired
            if (requestId !== dateRequestCounter.current) {
                console.log(`[FilterContext] Discarding stale date response (request ${requestId}, current ${dateRequestCounter.current})`);
                return;
            }

            if (res.data && res.data.available !== false) {
                // Normalize response: endpoints return slightly different field names
                const endDateStr = res.data.defaultEndDate || res.data.endDate;
                const startDateStr = res.data.defaultStartDate || res.data.startDate;
                const minDateStr = res.data.minDate;

                if (endDateStr && startDateStr) {
                    const lEnd = dayjs(endDateStr);
                    const lStart = dayjs(startDateStr);

                    // Always update maxDate so the date picker boundary is correct for the page
                    setMaxDate(lEnd);

                    if (minDateStr) {
                        setMinDate(dayjs(minDateStr));
                    } else {
                        setMinDate(null);
                    }

                    // For MOP analysis or if dates are out of bounds or if user hasn't explicitly set dates, reset timeStart and timeEnd
                    const isOutRange = (timeEnd && timeEnd.isAfter(lEnd)) || (timeStart && minDateStr && timeStart.isBefore(dayjs(minDateStr)));
                    if (!userSetDate || isMop || isOutRange) {
                        setTimeEnd(lEnd);
                        setTimeStart(lStart);
                        if (isMop) {
                            setUserSetDate(false);
                        }

                        // Exact same period back of last month (e.g., 1-10 Dec -> 1-10 Nov)
                        const prevStart = lStart.subtract(1, 'month');
                        const prevEnd = lEnd.subtract(1, 'month');
                        setCompareEnd(prevEnd);
                        setCompareStart(prevStart);

                        console.log(`[FilterContext] Dates set for ${pageLabel}:`, startDateStr, "to", endDateStr);
                    } else {
                        console.log(`[FilterContext] Max date updated for ${pageLabel}. Preserving user's custom date selection.`);
                    }
                }
            }
        } catch (err) {
            // Only apply error state if this is still the latest request
            if (requestId !== dateRequestCounter.current) return;
            console.warn("[FilterContext] Failed to fetch latest dates:", err.message);
        } finally {
            // Only mark fetched if this is still the latest request
            if (requestId === dateRequestCounter.current) {
                setDatesFetched(true);
            }
        }
    }, [isAuthenticated, currentPath]);

    useEffect(() => {
        refreshDates();
    }, [refreshDates, currentPath]);

    // ====== FETCH CHANNELS FROM DB (on mount / date change) ======
    const fullRoutePath = currentPath + (typeof window !== 'undefined' ? window.location.hash : '');
    const isVisibilityPath = fullRoutePath.includes('/visibility-analysis') || fullRoutePath.includes('/visibility-anlysis');
    const isMarketSharePath = fullRoutePath.includes('/market-share');
    const activeStartDate = datesFetched && timeStart ? dayjs(timeStart).format('YYYY-MM-DD') : null;
    const activeEndDate = datesFetched && timeEnd ? dayjs(timeEnd).format('YYYY-MM-DD') : null;

    const fetchChannels = useCallback(async () => {
        if (!isAuthenticated || !datesFetched) return;
        try {
            const res = await axiosInstance.get("/watchtower/channels", {
                params: {
                    startDate: activeStartDate || undefined,
                    endDate: activeEndDate || undefined
                }
            });
            if (res.data && Array.isArray(res.data) && res.data.length > 0) {
                console.log("[FilterContext] Fetched channels from DB:", res.data);
                setChannels(res.data);
                // Keep current selection if still valid, or match by channel family, otherwise select first non-All
                setSelectedChannel(prev => {
                    const validChannels = res.data.filter(c => c !== 'All');
                    if (validChannels.length === 0) return 'All';

                    const isWatchTower = (currentPath + (typeof window !== 'undefined' ? window.location.hash : '')).includes('/watch-tower');
                    if (prev === "All" && isWatchTower) return "All";

                    const lowerPrev = (prev || '').toLowerCase();
                    const isQcommFamily = (ch) => ['quickcomm', 'quick commerce', 'quick_commerce', 'qcomm'].includes(ch?.toLowerCase()) || ch?.toLowerCase().includes('quick');
                    const isEcommFamily = (ch) => ['ecommerce', 'ecom', 'e-commerce'].includes(ch?.toLowerCase());
                    const isModernTradeFamily = (ch) => ['modern trades', 'moderntrade', 'modern_trade'].includes(ch?.toLowerCase());

                    if (prev && prev !== "All") {
                        // 1. Exact match
                        const exact = validChannels.find(c => c.toLowerCase() === lowerPrev);
                        if (exact) return exact;

                        // 2. Family match
                        if (isQcommFamily(lowerPrev)) {
                            const qm = validChannels.find(c => isQcommFamily(c));
                            if (qm) return qm;
                        }
                        if (isEcommFamily(lowerPrev)) {
                            const em = validChannels.find(c => isEcommFamily(c));
                            if (em) return em;
                        }
                        if (isModernTradeFamily(lowerPrev)) {
                            const mm = validChannels.find(c => isModernTradeFamily(c));
                            if (mm) return mm;
                        }
                    }

                    // Default to Ecommerce if available, otherwise first valid channel
                    const defaultEcom = validChannels.find(c => isEcommFamily(c));
                    return defaultEcom || validChannels[0];
                });
            } else {
                setChannels(FALLBACK_CHANNELS);
            }
        } catch (err) {
            console.warn("[FilterContext] Failed to fetch channels, using fallback:", err.message);
            setChannels(FALLBACK_CHANNELS);
        }
    }, [isAuthenticated, currentPath, datesFetched, activeStartDate, activeEndDate]);

    const prevChannelRef = useRef(selectedChannel);
    const activePlatformReq = useRef(0);

    // ====== FETCH PLATFORMS FROM DB (based on channel and time period) ======
    const fetchPlatformsFromDb = useCallback(async () => {
        if (!isAuthenticated || !datesFetched) return;

        const channelChanged = prevChannelRef.current !== selectedChannel;
        prevChannelRef.current = selectedChannel;

        setPlatformsFetched(false);
        try {
            // If we are on the Market Share page, fetch all top filters from rb_ms_olap
            const isMarketShare = isMarketSharePath;

            if (isMarketShare) {
                console.log("[FilterContext] Fetching Market Share top filters from rb_ms_olap for channel:", selectedChannel, "dates:", activeStartDate, "to", activeEndDate);
                const res = await axiosInstance.get("/market-share/top-filter-options", {
                    params: {
                        channel: selectedChannel === "All" ? undefined : selectedChannel,
                        startDate: activeStartDate || undefined,
                        endDate: activeEndDate || undefined
                    }
                });
                if (res.data) {
                    const newPlatforms = res.data.platforms || [];
                    const newCategories = res.data.categories || [];
                    const newChannels = res.data.channels || [];
                    const newLocations = res.data.locations || [];
                    const newBrands = res.data.brands || [];
                    const newSubCategories = res.data.subCategories || [];
                    const newSubBrands = res.data.subBrands || [];
                    const newPlatformMetadata = res.data.platformMetadata || [];

                    if (newPlatforms.length > 0) setPlatforms(newPlatforms);
                    if (newCategories.length > 0) setCategories(newCategories);
                    if (newChannels.length > 0) setChannels(newChannels);
                    if (newLocations.length > 0) setLocations(newLocations);
                    if (newBrands.length > 0) setBrands(newBrands);
                    if (newSubCategories.length > 0) {
                        setSubCategories(newSubCategories);
                    } else {
                        setSubCategories([]);
                    }
                    if (newSubBrands.length > 0) {
                        setSubBrands(newSubBrands);
                    } else {
                        setSubBrands([]);
                    }
                    // Update platform metadata with icons sourced from rb_ms_olap platforms
                    if (newPlatformMetadata.length > 0) setPlatformMetadata(newPlatformMetadata);

                    // Validate current platform selection
                    setPlatform(prev => {
                        if (channelChanged && newPlatforms.length > 0) return newPlatforms[0];
                        const currentList = Array.isArray(prev) ? prev : [prev];
                        const valid = currentList.map(p => normalizePlatformMatch(p, newPlatforms)).filter(Boolean);
                        if (valid.length === 0) return newPlatforms[0];
                        return valid.length === 1 ? valid[0] : valid;
                    });

                    // Validate current category selection
                    setSelectedCategory(prev => {
                        if (prev === "All") return "All";
                        const currentList = Array.isArray(prev) ? prev : [prev];
                        const valid = currentList.filter(c => newCategories.includes(c));
                        if (valid.length === 0) return "All";
                        return valid.length === 1 ? valid[0] : valid;
                    });

                    // Validate current subcategory selection
                    setSelectedSubCategory(prev => {
                        if (prev === "All") return "All";
                        const currentList = Array.isArray(prev) ? prev : [prev];
                        const valid = currentList.filter(s => newSubCategories.includes(s));
                        if (valid.length === 0) return "All";
                        return valid.length === 1 ? valid[0] : valid;
                    });

                    // Validate current subbrand selection
                    setSelectedSubBrand(prev => {
                        if (prev === "All") return "All";
                        const currentList = Array.isArray(prev) ? prev : [prev];
                        const valid = currentList.filter(s => newSubBrands.includes(s));
                        if (valid.length === 0) return "All";
                        return valid.length === 1 ? valid[0] : valid;
                    });

                    // Validate current location selection
                    setSelectedLocation(prev => {
                        if (prev === "All") return "All";
                        const currentList = Array.isArray(prev) ? prev : [prev];
                        const valid = currentList.filter(l => newLocations.includes(l));
                        if (valid.length === 0) return "All";
                        return valid.length === 1 ? valid[0] : valid;
                    });

                    // Validate current brand selection
                    setSelectedBrand(prev => {
                        if (prev === "All") return "All";
                        const currentList = Array.isArray(prev) ? prev : [prev];
                        const valid = currentList.filter(b => newBrands.includes(b));
                        if (valid.length === 0) return "All";
                        return valid.length === 1 ? valid[0] : valid;
                    });
                }
            } else if (isVisibilityPath) {
                console.log("[FilterContext] Fetching Visibility Analysis dynamic filters for channel:", selectedChannel, "dates:", activeStartDate, "to", activeEndDate);
                
                // Fetch platforms specifically for Visibility Analysis scoped to selected time period
                const platRes = await axiosInstance.get("/visibility-analysis/filter-options", {
                    params: { 
                        filterType: 'platforms', 
                        channel: selectedChannel === "All" ? undefined : selectedChannel,
                        startDate: activeStartDate || undefined,
                        endDate: activeEndDate || undefined
                    }
                });

                if (platRes.data && platRes.data.options) {
                    const newPlatforms = platRes.data.options;
                    if (newPlatforms.length > 0) {
                        setPlatforms(newPlatforms);
                        // Validate current platform selection
                        setPlatform(prev => {
                            if (channelChanged) return newPlatforms[0];
                            const currentList = Array.isArray(prev) ? prev : [prev];
                            const valid = currentList.map(p => normalizePlatformMatch(p, newPlatforms)).filter(Boolean);
                            if (valid.length === 0) return newPlatforms[0];
                            return valid.length === 1 ? valid[0] : valid;
                        });
                    } else {
                        setPlatforms([]);
                        setPlatform("");
                    }
                } else {
                    setPlatforms([]);
                    setPlatform("");
                }

                // IMPORTANT: Fetch channels specifically for Visibility Analysis scoped to selected time period
                const chanRes = await axiosInstance.get("/visibility-analysis/filter-options", {
                    params: {
                        filterType: 'channels',
                        startDate: activeStartDate || undefined,
                        endDate: activeEndDate || undefined
                    }
                });
                if (chanRes.data && chanRes.data.options) {
                    const newChannels = chanRes.data.options;
                    if (newChannels.length > 0) {
                        console.log("[FilterContext] Refreshed channels for Visibility Analysis:", newChannels);
                        setChannels(newChannels);
                        // Only update selectedChannel if it's genuinely invalid in the new list.
                        // Use channel-family equivalence to avoid re-fetch loops
                        // (e.g. quickcomm vs Quick Commerce are the same family — no need to change).
                        setSelectedChannel(prev => {
                            const isWatchTower = (currentPath + (typeof window !== 'undefined' ? window.location.hash : '')).includes('/watch-tower');
                            if (prev === "All" && isWatchTower) return "All";
                            const lowerPrev = (prev || '').toLowerCase();

                            // Helper: check if a channel belongs to a known family
                            const isQcommFamily = (ch) => ['quickcomm', 'quick commerce', 'quick_commerce', 'qcomm'].includes(ch) || ch.includes('quick');
                            const isEcommFamily = (ch) => ['ecommerce', 'ecom', 'e-commerce'].includes(ch);
                            const isModernTradeFamily = (ch) => ['modern trades', 'moderntrade', 'modern_trade'].includes(ch);

                            if (prev && prev !== "All") {
                                // 1. Exact match — no change needed
                                if (newChannels.some(c => c.toLowerCase() === lowerPrev)) return prev;

                                // 2. Same channel family — keep prev to avoid triggering a re-fetch
                                if (isEcommFamily(lowerPrev) && newChannels.some(c => isEcommFamily(c.toLowerCase()))) return prev;
                                if (isQcommFamily(lowerPrev) && newChannels.some(c => isQcommFamily(c.toLowerCase()))) return prev;
                                if (isModernTradeFamily(lowerPrev) && newChannels.some(c => isModernTradeFamily(c.toLowerCase()))) return prev;
                            }

                            // 3. No match or unselected — pick first valid channel (preferring ecommerce)
                            const validChannels = newChannels.filter(c => c !== 'All');
                            const defaultEcom = validChannels.find(c => isEcommFamily(c.toLowerCase()));
                            return defaultEcom || (validChannels.length > 0 ? validChannels[0] : 'All');
                        });
                    }
                }
            } else if ((currentPath + window.location.hash).includes('/content-analysis') || (currentPath + window.location.hash).includes('/content-score')) {
                const reqId = ++activePlatformReq.current;
                const isEcommFamily = (ch) => ['ecommerce', 'ecom', 'e-commerce'].includes(ch?.toLowerCase());
                const effectiveChannel = (selectedChannel && selectedChannel !== "All")
                    ? selectedChannel
                    : (channels.find(c => isEcommFamily(c)) || channels.find(c => c !== "All") || "ecommerce");

                if (selectedChannel === "All" && effectiveChannel !== "All") {
                    setSelectedChannel(effectiveChannel);
                }

                const res = await axiosInstance.get("/content-analysis/platforms", {
                    params: {
                        channel: effectiveChannel,
                        startDate: activeStartDate || undefined,
                        endDate: activeEndDate || undefined
                    }
                });
                if (reqId !== activePlatformReq.current) {
                    console.log("[FilterContext] Ignoring stale platforms response for", effectiveChannel);
                    return;
                }
                if (res.data && Array.isArray(res.data) && res.data.length > 0) {
                    console.log("[FilterContext] Fetched dynamic platforms from Content Analysis:", res.data);
                    setPlatforms(res.data);
                    // Keep "All" or current selection if it's still valid
                    setPlatform(prevPlatform => {
                        if (channelChanged || !prevPlatform || prevPlatform === "All") return res.data[0];
                        const currentList = Array.isArray(prevPlatform) ? prevPlatform : [prevPlatform];
                        const validPlatforms = currentList.map(p => normalizePlatformMatch(p, res.data)).filter(Boolean);
                        if (validPlatforms.length === 0) return res.data[0];
                        return validPlatforms.length === 1 ? validPlatforms[0] : validPlatforms;
                    });
                } else {
                    setPlatforms([]);
                    setPlatform("");
                }
            } else if ((currentPath + window.location.hash).includes('/cross-platform-pricing') || (currentPath + window.location.hash).includes('/pricing-analysis')) {
                // Refresh channels from rb_pdp_olap to ensure sidebar channels match rb_pdp_olap
                fetchChannels();

                const reqId = ++activePlatformReq.current;
                const isEcommFamily = (ch) => ['ecommerce', 'ecom', 'e-commerce'].includes(ch?.toLowerCase());
                const effectiveChannel = (selectedChannel && selectedChannel !== "All")
                    ? selectedChannel
                    : (channels.find(c => isEcommFamily(c)) || channels.find(c => c !== "All") || "ecommerce");

                if (selectedChannel === "All" && effectiveChannel !== "All") {
                    setSelectedChannel(effectiveChannel);
                }

                let res = await axiosInstance.get("/watchtower/pdp-platforms", {
                    params: {
                        channel: effectiveChannel,
                        startDate: activeStartDate || undefined,
                        endDate: activeEndDate || undefined
                    }
                });
                if (reqId !== activePlatformReq.current) return;
                // If pdp-platforms returned empty, fall back to /watchtower/platforms
                if (!res.data || !Array.isArray(res.data) || res.data.length === 0) {
                    res = await axiosInstance.get("/watchtower/platforms", {
                        params: {
                            channel: effectiveChannel,
                            startDate: activeStartDate || undefined,
                            endDate: activeEndDate || undefined
                        }
                    });
                    if (reqId !== activePlatformReq.current) return;
                }
                if (res.data && Array.isArray(res.data) && res.data.length > 0) {
                    console.log("[FilterContext] Fetched dynamic PDP platforms from rb_pdp_olap for channel:", effectiveChannel, res.data);
                    setPlatforms(res.data);
                    setPlatform(prevPlatform => {
                        if (channelChanged || !prevPlatform || prevPlatform === "All") return res.data[0];
                        const currentList = Array.isArray(prevPlatform) ? prevPlatform : [prevPlatform];
                        const valid = currentList.map(p => normalizePlatformMatch(p, res.data)).filter(Boolean);
                        if (valid.length === 0) return res.data[0];
                        return valid.length === 1 ? valid[0] : valid;
                    });
                } else {
                    setPlatforms([]);
                    setPlatform("");
                }
            } else {
                // Refresh channels for other pages to clear any restricted lists (like from Market Share)
                fetchChannels();
                
                const reqId = ++activePlatformReq.current;
                const isWatchTower = (currentPath + window.location.hash).includes('/watch-tower');
                const isEcommFamily = (ch) => ['ecommerce', 'ecom', 'e-commerce'].includes(ch?.toLowerCase());
                const effectiveChannel = (selectedChannel && selectedChannel !== "All")
                    ? selectedChannel
                    : (!isWatchTower ? (channels.find(c => isEcommFamily(c)) || channels.find(c => c !== "All") || "ecommerce") : undefined);

                if (selectedChannel === "All" && effectiveChannel && !isWatchTower) {
                    setSelectedChannel(effectiveChannel);
                }

                const res = await axiosInstance.get("/watchtower/platforms", {
                    params: {
                        channel: effectiveChannel,
                        startDate: activeStartDate || undefined,
                        endDate: activeEndDate || undefined
                    }
                });
                if (reqId !== activePlatformReq.current) {
                    console.log("[FilterContext] Ignoring stale platforms response for", effectiveChannel || selectedChannel);
                    return;
                }
                if (res.data && Array.isArray(res.data) && res.data.length > 0) {
                    console.log("[FilterContext] Fetched dynamic platforms from Watchtower:", res.data);
                    setPlatforms(res.data);
                    // Keep "All" or current selection if it's still valid
                    setPlatform(prevPlatform => {
                        if (prevPlatform === "All" && isWatchTower) return "All"; // Preserve "All" on reset for WatchTower
                        if (channelChanged || !prevPlatform || prevPlatform === "All") return res.data[0];
                        const currentList = Array.isArray(prevPlatform) ? prevPlatform : [prevPlatform];
                        const validPlatforms = currentList.map(p => normalizePlatformMatch(p, res.data)).filter(Boolean);
                        if (validPlatforms.length === 0) return res.data[0];
                        return validPlatforms.length === 1 ? validPlatforms[0] : validPlatforms;
                    });
                } else {
                    setPlatforms([]);
                    setPlatform("");
                }
            }
        } catch (err) {
            console.warn("[FilterContext] Failed to fetch dynamic platforms:", err.message);
            setPlatforms([]);
            setPlatform("");
        } finally {
            setPlatformsFetched(true);
        }
    }, [isAuthenticated, selectedChannel, fetchChannels, currentPath, isVisibilityPath, isMarketSharePath, datesFetched, activeStartDate, activeEndDate]);

    useEffect(() => {
        if (!isVisibilityPath) {
            fetchChannels();
        }
    }, [fetchChannels, isVisibilityPath]);

    useEffect(() => {
        fetchPlatformsFromDb();
    }, [fetchPlatformsFromDb, currentPath]);

    // ====== FETCH PLATFORM METADATA (IMAGES) FROM DB ======
    useEffect(() => {
        const fetchPlatformMetadata = async () => {
            if (!isAuthenticated) return;
            // Skip watchtower metadata fetch on Market Share page — it provides its own metadata
            const isMarketShare = (currentPath + window.location.hash).includes('/market-share');
            if (isMarketShare) return;
            try {
                const res = await axiosInstance.get("/watchtower/platform-metadata");
                if (res.data && Array.isArray(res.data)) {
                    console.log("[FilterContext] Fetched platform metadata:", res.data);
                    setPlatformMetadata(res.data);
                }
            } catch (err) {
                console.warn("[FilterContext] Failed to fetch platform metadata:", err.message);
            }
        };
        fetchPlatformMetadata();
    }, [isAuthenticated, currentPath]);
    // ====== FETCH MARKET SHARE CASCADED FILTERS (when platform or time period changes) ======
    useEffect(() => {
        const fetchMsCascaded = async () => {
            if (!isAuthenticated || !datesFetched) return;
            if (!isMarketSharePath) return;
            
            try {
                const res = await axiosInstance.get("/market-share/cascaded-filters", {
                    params: {
                        platform: platform === "All" ? undefined : (Array.isArray(platform) ? platform.join(",") : platform),
                        channel: selectedChannel === "All" ? undefined : selectedChannel,
                        startDate: activeStartDate || undefined,
                        endDate: activeEndDate || undefined
                    }
                });
                if (res.data) {
                    if (res.data.categories) {
                        setCategories(res.data.categories);
                        setSelectedCategory(prev => {
                            if (prev === "All") return "All";
                            const currentList = Array.isArray(prev) ? prev : [prev];
                            const valid = currentList.filter(c => res.data.categories.includes(c));
                            if (valid.length === 0) return "All";
                            return valid.length === 1 ? valid[0] : valid;
                        });
                    }
                    if (res.data.brands) {
                        setBrands(res.data.brands);
                        setSelectedBrand(prev => {
                            if (prev === "All") return "All";
                            const currentList = Array.isArray(prev) ? prev : [prev];
                            const valid = currentList.filter(b => res.data.brands.includes(b));
                            if (valid.length === 0) return "All";
                            return valid.length === 1 ? valid[0] : valid;
                        });
                    }
                    if (res.data.subCategories) {
                        setSubCategories(res.data.subCategories);
                        setSelectedSubCategory(prev => {
                            if (prev === "All") return "All";
                            const currentList = Array.isArray(prev) ? prev : [prev];
                            const valid = currentList.filter(s => res.data.subCategories.includes(s));
                            if (valid.length === 0) return "All";
                            return valid.length === 1 ? valid[0] : valid;
                        });
                    }
                    if (res.data.subBrands) {
                        setSubBrands(res.data.subBrands);
                        setSelectedSubBrand(prev => {
                            if (prev === "All") return "All";
                            const currentList = Array.isArray(prev) ? prev : [prev];
                            const valid = currentList.filter(s => res.data.subBrands.includes(s));
                            if (valid.length === 0) return "All";
                            return valid.length === 1 ? valid[0] : valid;
                        });
                    }
                }
            } catch (error) {
                console.error("[FilterContext] Failed to fetch Market Share cascaded filters:", error);
            }
        };
        // Ensure this only runs if platforms are already fetched to prevent resetting the state prematurely
        if (platformsFetched && datesFetched) {
            fetchMsCascaded();
        }
    }, [platform, selectedChannel, isAuthenticated, currentPath, isMarketSharePath, platformsFetched, datesFetched, activeStartDate, activeEndDate]);
    // refreshFilters — can be called by child components to re-fetch filter options
    const refreshFilters = useCallback(() => {
        fetchPlatformsFromDb();
    }, [fetchPlatformsFromDb]);

    // ====== FETCH CATEGORIES & BRANDS FROM DB (when platform or time period changes) ======
    useEffect(() => {
        const fetchCategories = async () => {
            if (!isAuthenticated || !datesFetched) return;
            // Skip generic WatchTower category fetch on Market Share or Visibility Analysis
            if (isMarketSharePath || isVisibilityPath) return;
            try {
                const res = await axiosInstance.get("/watchtower/categories", {
                    params: {
                        platform: platform === "All" ? undefined : (Array.isArray(platform) ? platform.join(",") : platform),
                        startDate: activeStartDate || undefined,
                        endDate: activeEndDate || undefined
                    }
                });
                if (res.data && Array.isArray(res.data)) {
                    console.log("[FilterContext] Fetched categories from DB:", res.data);
                    const cats = [...res.data.filter(c => c !== "All")];
                    setCategories(cats);
                    // Keep current selection if still valid, otherwise reset to "All"
                    setSelectedCategory(prevCat => {
                        if (prevCat === "All") return "All";
                        const currentList = Array.isArray(prevCat) ? prevCat : [prevCat];
                        const validList = currentList.filter(c => cats.includes(c));
                        if (validList.length === 0) return (Array.isArray(prevCat) && prevCat.length === 0) ? [] : "All";
                        if (validList.length === cats.length && cats.length > 0) return "All";
                        return validList.length === 1 ? validList[0] : validList;
                    });
                } else {
                    setCategories(FALLBACK_CATEGORIES);
                }
            } catch (err) {
                console.warn("[FilterContext] Failed to fetch categories, using fallback:", err.message);
                setCategories(FALLBACK_CATEGORIES);
            }
        };

        const fetchVisibilityCategories = async () => {
            if (!isAuthenticated || !datesFetched) return;
            // Skip generic category fetch if on Market Share page
            if (isMarketSharePath) return;
            try {
                const res = await axiosInstance.get("/visibility-analysis/categories", {
                    params: {
                        platform: platform === "All" ? undefined : (Array.isArray(platform) ? platform.join(",") : platform),
                        startDate: activeStartDate || undefined,
                        endDate: activeEndDate || undefined
                    }
                });
                if (res.data && Array.isArray(res.data) && res.data.length > 0) {
                    const cats = [...res.data.filter(c => c !== "All")];
                    setVisibilityCategories(cats);
                    if (isVisibilityPath) {
                        setSelectedCategory(prevCat => {
                            if (prevCat === "All") return "All";
                            const currentList = Array.isArray(prevCat) ? prevCat : [prevCat];
                            const validList = currentList.filter(c => cats.includes(c));
                            if (validList.length === 0) return (Array.isArray(prevCat) && prevCat.length === 0) ? [] : "All";
                            if (validList.length === cats.length && cats.length > 0) return "All";
                            return validList.length === 1 ? validList[0] : validList;
                        });
                    }
                } else {
                    setVisibilityCategories(isVisibilityPath ? [] : FALLBACK_CATEGORIES);
                    if (isVisibilityPath) setSelectedCategory("All");
                }
            } catch (err) {
                console.warn("[FilterContext] Failed to fetch visibility categories:", err.message);
                setVisibilityCategories(FALLBACK_CATEGORIES);
            }
        };

        fetchCategories();
        fetchVisibilityCategories();
    }, [platform, isAuthenticated, currentPath, isVisibilityPath, isMarketSharePath, datesFetched, activeStartDate, activeEndDate]);

    // ====== FETCH PRODUCT CATEGORIES FROM DB (when platform, brand, or time period changes) ======
    useEffect(() => {
        const fetchProductCategories = async () => {
            if (!isAuthenticated || !datesFetched) return;
            if (isMarketSharePath) return;
            setProductCategoriesFetched(false);
            try {
                const res = await axiosInstance.get("/watchtower/product-categories", {
                    params: {
                        platform: platform === "All" ? undefined : (Array.isArray(platform) ? platform.join(",") : platform),
                        brand: selectedBrand === "All" ? undefined : (Array.isArray(selectedBrand) ? selectedBrand.join(",") : selectedBrand),
                        startDate: activeStartDate || undefined,
                        endDate: activeEndDate || undefined
                    }
                });
                if (res.data && Array.isArray(res.data) && res.data.length > 0) {
                    console.log("[FilterContext] Fetched product categories from DB:", res.data);
                    const cats = [...res.data.filter(c => c !== "All")];
                    setProductCategories(cats);
                    // Keep current selection if valid, otherwise reset
                    setSelectedProductCategory(prevCat => {
                        if (prevCat !== "All") {
                            const currentList = Array.isArray(prevCat) ? prevCat : [prevCat];
                            const validList = currentList.filter(c => cats.includes(c));
                            if (validList.length === 0) return (Array.isArray(prevCat) && prevCat.length === 0) ? [] : "All";
                            if (validList.length === cats.length && cats.length > 0) return "All";
                            return validList.length === 1 ? validList[0] : validList;
                        }
                        return prevCat;
                    });
                } else {
                    setProductCategories([]);
                }
            } catch (err) {
                console.warn("[FilterContext] Failed to fetch product categories:", err.message);
                setProductCategories([]);
            } finally {
                setProductCategoriesFetched(true);
            }
        };
        fetchProductCategories();
    }, [platform, selectedBrand, isAuthenticated, isMarketSharePath, datesFetched, activeStartDate, activeEndDate]);

    // ====== FETCH LOCATIONS FROM DB (when platform or time period changes) ======
    useEffect(() => {
        const fetchLocations = async () => {
            if (!isAuthenticated || !datesFetched) return;
            // Skip generic location fetch if on Market Share page
            if (isMarketSharePath) return;
            try {
                const platformParam = platform === "All" ? undefined : (Array.isArray(platform) ? platform.join(",") : platform);
                let rawLocs = null;
                if (isVisibilityPath) {
                    const res = await axiosInstance.get("/visibility-analysis/filter-options", {
                        params: {
                            filterType: 'cities',
                            channel: selectedChannel === "All" ? undefined : selectedChannel,
                            platform: platformParam,
                            startDate: activeStartDate || undefined,
                            endDate: activeEndDate || undefined
                        }
                    });
                    rawLocs = Array.isArray(res.data?.options) ? res.data.options : [];
                } else {
                    const res = await axiosInstance.get("/watchtower/locations", {
                        params: {
                            platform: platformParam,
                            startDate: activeStartDate || undefined,
                            endDate: activeEndDate || undefined
                        }
                    });
                    rawLocs = Array.isArray(res.data) ? res.data : [];
                }

                if (Array.isArray(rawLocs)) {
                    console.log("[FilterContext] Fetched locations from DB:", rawLocs);
                    const locs = [...rawLocs.filter(l => l !== "All")];
                    setLocations(locs);
                    // Keep current selection if still valid, otherwise reset to "All"
                    setSelectedLocation(prevLoc => {
                        if (prevLoc !== "All") {
                            const currentList = Array.isArray(prevLoc) ? prevLoc : [prevLoc];
                            const validList = currentList.filter(l => locs.includes(l));
                            if (validList.length === 0) return (Array.isArray(prevLoc) && prevLoc.length === 0) ? [] : "All";
                            if (validList.length === locs.length && locs.length > 0) return "All";
                            return validList.length === 1 ? validList[0] : validList;
                        }
                        return prevLoc;
                    });
                } else {
                    setLocations(FALLBACK_LOCATIONS);
                    setSelectedLocation("All");
                }
            } catch (err) {
                console.warn("[FilterContext] Failed to fetch locations, using fallback:", err.message);
                setLocations(FALLBACK_LOCATIONS);
                setSelectedLocation("All");
            }
        };
        fetchLocations();
    }, [platform, selectedChannel, isAuthenticated, currentPath, isVisibilityPath, isMarketSharePath, datesFetched, activeStartDate, activeEndDate]);

    // ====== FETCH BRANDS FROM DB (when platform or time period changes) ======
    useEffect(() => {
        const fetchBrands = async () => {
            if (!isAuthenticated || !datesFetched) return;
            // Skip generic brand fetch if on Market Share page
            if (isMarketSharePath) return;
            try {
                const platformParam = platform === "All" ? undefined : (Array.isArray(platform) ? platform.join(",") : platform);
                let rawBrands = null;
                if (isVisibilityPath) {
                    const res = await axiosInstance.get("/visibility-analysis/filter-options", {
                        params: {
                            filterType: 'brands',
                            channel: selectedChannel === "All" ? undefined : selectedChannel,
                            platform: platformParam,
                            startDate: activeStartDate || undefined,
                            endDate: activeEndDate || undefined
                        }
                    });
                    rawBrands = Array.isArray(res.data?.options) ? res.data.options : [];
                } else {
                    const res = await axiosInstance.get("/watchtower/brands", {
                        params: {
                            platform: platformParam,
                            startDate: activeStartDate || undefined,
                            endDate: activeEndDate || undefined
                        }
                    });
                    rawBrands = Array.isArray(res.data) ? res.data : [];
                }

                if (Array.isArray(rawBrands)) {
                    console.log("[FilterContext] Fetched brands from DB:", rawBrands);
                    setBrands(rawBrands);
                    // Auto-select first brand if current not in list
                    setSelectedBrand(prevBrand => {
                        if (prevBrand !== "All") {
                            const currentList = Array.isArray(prevBrand) ? prevBrand : [prevBrand];
                            const validList = currentList.filter(b => rawBrands.includes(b));
                            if (validList.length === 0) {
                                return (Array.isArray(prevBrand) && prevBrand.length === 0) ? [] : "All"; 
                            } else {
                                return (validList.length === rawBrands.length && rawBrands.length > 0) ? "All" : (validList.length === 1 ? validList[0] : validList);
                            }
                        }
                        return prevBrand;
                    });
                } else {
                    setBrands(FALLBACK_BRANDS);
                    setSelectedBrand("All");
                }
            } catch (err) {
                console.warn("[FilterContext] Failed to fetch brands, using fallback:", err.message);
                setBrands(FALLBACK_BRANDS);
                setSelectedBrand("All");
            }
        };
        fetchBrands();
    }, [platform, selectedChannel, isAuthenticated, currentPath, isVisibilityPath, isMarketSharePath, datesFetched, activeStartDate, activeEndDate]);

    // ====== FETCH KEYWORDS FROM DB (when platform, category, or visibility time period changes) ======
    useEffect(() => {
        const fetchKeywords = async () => {
            if (!isAuthenticated || !datesFetched) return;

            try {
                const params = {
                    platform: platform === "All" ? undefined : (Array.isArray(platform) ? platform.join(",") : platform),
                    category: selectedCategory === "All" ? undefined : (Array.isArray(selectedCategory) ? selectedCategory.join(",") : selectedCategory),
                    ownBrandsOnly: visibilityOwnBrandsOnly,
                    startDate: activeStartDate || undefined,
                    endDate: activeEndDate || undefined
                };

                console.log("[FilterContext] Fetching keywords with params:", params);
                const res = await axiosInstance.get("/visibility-analysis/keywords", { params });

                if (res.data && Array.isArray(res.data)) {
                    const fetchedKeywords = res.data.filter(k => k !== "All");
                    setKeywords(fetchedKeywords);

                    // Validate current selections against new list
                    setSelectedKeyword(prev => {
                        if (prev.includes("All")) return ["All"];
                        const valid = prev.filter(k => fetchedKeywords.includes(k));
                        if (valid.length === 0) return (Array.isArray(prev) && prev.length === 0) ? [] : ["All"];
                        return valid;
                    });
                } else {
                    setKeywords([]);
                }
            } catch (err) {
                console.error("[FilterContext] Failed to fetch keywords:", err);
                setKeywords([]);
            }
        };

        fetchKeywords();
    }, [isAuthenticated, platform, selectedCategory, visibilityOwnBrandsOnly, isVisibilityPath, datesFetched, activeStartDate, activeEndDate]);

    // ====== FETCH KEYWORD TYPES FROM DB (when platform or visibility time period changes) ======
    useEffect(() => {
        const fetchKeywordTypes = async () => {
            if (!isAuthenticated || !datesFetched) return;

            try {
                const params = {
                    platform: platform === "All" ? undefined : (Array.isArray(platform) ? platform.join(",") : platform),
                    startDate: activeStartDate || undefined,
                    endDate: activeEndDate || undefined
                };

                console.log("[FilterContext] Fetching keyword types with params:", params);
                const res = await axiosInstance.get("/visibility-analysis/keyword-types", { params });

                if (res.data && Array.isArray(res.data)) {
                    const fetchedKeywordTypes = res.data.filter(k => k !== "All");
                    setKeywordTypes(fetchedKeywordTypes);

                    // Validate current selections against new list
                    setSelectedKeywordType(prev => {
                        if (prev.includes("All")) return ["All"];
                        const valid = prev.filter(k => fetchedKeywordTypes.includes(k));
                        if (valid.length === 0) return (Array.isArray(prev) && prev.length === 0) ? [] : ["All"];
                        return valid;
                    });
                } else {
                    setKeywordTypes([]);
                }
            } catch (err) {
                console.error("[FilterContext] Failed to fetch keyword types:", err);
                setKeywordTypes([]);
            }
        };

        fetchKeywordTypes();
    }, [isAuthenticated, platform, isVisibilityPath, datesFetched, activeStartDate, activeEndDate]);

    // ====== FETCH MSL VALUES FROM DB ======
    useEffect(() => {
        const fetchMsls = async () => {
            if (!isAuthenticated || !datesFetched) return;
            try {
                const res = await axiosInstance.get("/watchtower/msls", {
                    params: {
                        startDate: activeStartDate || undefined,
                        endDate: activeEndDate || undefined
                    }
                });
                if (res.data && Array.isArray(res.data)) {
                    const fetchedMsls = res.data.map(m => m !== null && m !== undefined ? m.toString() : "").filter(Boolean);
                    console.log("[FilterContext] Fetched MSL values:", fetchedMsls);
                    setMsls(fetchedMsls);
                } else {
                    setMsls([]);
                }
            } catch (err) {
                console.error("[FilterContext] Failed to fetch MSL values:", err);
                setMsls([]);
            }
        };
        fetchMsls();
    }, [isAuthenticated, datesFetched, activeStartDate, activeEndDate]);

    // ====== FETCH SAP CODES FROM DB (scoped by time period) ======
    useEffect(() => {
        if (!isAuthenticated || !datesFetched) return;
        const fetchSapCodes = async () => {
            try {
                const res = await axiosInstance.get("/watchtower/products-with-sap", {
                    params: {
                        startDate: activeStartDate || undefined,
                        endDate: activeEndDate || undefined
                    }
                });
                if (res.data && Array.isArray(res.data)) {
                    const codes = [...new Set(res.data.map(p => p.sapCode).filter(Boolean))];
                    console.log("[FilterContext] Fetched SAP codes:", codes.length);
                    setSapCodes(codes);
                } else {
                    setSapCodes([]);
                }
            } catch (err) {
                console.warn("[FilterContext] Failed to fetch SAP codes:", err.message);
                setSapCodes([]);
            }
        };
        fetchSapCodes();
    }, [isAuthenticated, datesFetched, activeStartDate, activeEndDate]);

    useEffect(() => {
        const handlePlat = (e) => {
            if (e && e.detail !== undefined) {
                setPlatform(e.detail);
            }
        };
        window.addEventListener('trailytics:setPlatform', handlePlat);
        return () => window.removeEventListener('trailytics:setPlatform', handlePlat);
    }, []);

    useEffect(() => {
        try {
            window.__filterContext = {
                platform,
                setPlatform,
                selectedChannel,
                setSelectedChannel,
                selectedBrand,
                setSelectedBrand,
                selectedCategory,
                setSelectedCategory,
                timeStart,
                setTimeStart,
                timeEnd,
                setTimeEnd,
                setCompareStart,
                setCompareEnd,
                setUserSetDate,
                platforms,
            };
        } catch (_) {}
    }, [platform, selectedChannel, selectedBrand, selectedCategory, timeStart, timeEnd, platforms]);

    useEffect(() => {
        if (!isAuthenticated || !datesFetched || isMarketSharePath) return;
        const fetchSubBrands = async () => {
            try {
                const res = await axiosInstance.get("/watchtower/sub-brands", {
                    params: {
                        startDate: activeStartDate || undefined,
                        endDate: activeEndDate || undefined
                    }
                });
                if (res.data && Array.isArray(res.data)) {
                    console.log("[FilterContext] Fetched Sub Brands:", res.data.length);
                    setSubBrands(res.data);
                } else {
                    setSubBrands([]);
                }
            } catch (err) {
                console.warn("[FilterContext] Failed to fetch Sub Brands:", err.message);
                setSubBrands([]);
            }
        };
        fetchSubBrands();
    }, [isAuthenticated, isMarketSharePath, datesFetched, activeStartDate, activeEndDate]);

    // ====== FETCH AVAILABILITY SUB-CATEGORIES FROM rb_pdp_olap (only if column exists) ======
    useEffect(() => {
        if (!isAuthenticated || !datesFetched) return;
        const fetchAvailSubCategories = async () => {
            try {
                const res = await axiosInstance.get("/availability-analysis/sub-categories", {
                    params: {
                        startDate: activeStartDate || undefined,
                        endDate: activeEndDate || undefined
                    }
                });
                if (res.data && Array.isArray(res.data)) {
                    console.log("[FilterContext] Fetched Availability Sub Categories:", res.data.length);
                    setAvailSubCategories(res.data);
                } else {
                    setAvailSubCategories([]);
                }
            } catch (err) {
                console.warn("[FilterContext] Failed to fetch Availability Sub Categories:", err.message);
                setAvailSubCategories([]);
            }
        };
        const fetchPricingSubCategories = async () => {
            try {
                const res = await axiosInstance.get("/pricing-analysis/sub-categories");
                if (res.data && Array.isArray(res.data)) {
                    console.log("[FilterContext] Fetched Pricing Sub Categories:", res.data.length);
                    setPricingSubCategories(res.data);
                } else {
                    setPricingSubCategories([]);
                }
            } catch (err) {
                console.warn("[FilterContext] Failed to fetch Pricing Sub Categories:", err.message);
                setPricingSubCategories([]);
            }
        };
        fetchAvailSubCategories();
        fetchPricingSubCategories();
    }, [isAuthenticated, datesFetched, activeStartDate, activeEndDate]);

    return (
        <FilterContext.Provider value={{
            subBrands,
            setSubBrands,
            selectedSubBrand,
            setSelectedSubBrand,
            availSubCategories,
            setAvailSubCategories,
            pricingSubCategories,
            setPricingSubCategories,
            selectedAvailSubCategory,
            setSelectedAvailSubCategory,
            channels,
            setChannels,
            selectedChannel,
            setSelectedChannel,
            channel: selectedChannel,
            brands,
            setBrands,
            selectedBrand,
            setSelectedBrand,
            keywords,
            setKeywords,
            selectedKeyword,
            setSelectedKeyword,
            keywordTypes,
            setKeywordTypes,
            selectedKeywordType,
            setSelectedKeywordType,
            locations,
            setLocations,
            selectedLocation,
            setSelectedLocation,
            states,
            setStates,
            selectedState,
            setSelectedState,
            platforms,
            setPlatforms,
            platformMetadata,
            platform,
            setPlatform,
            timeStart,
            setTimeStart,
            timeEnd,
            setTimeEnd,
            userSetDate,
            setUserSetDate,
            compareStart,
            setCompareStart,
            compareEnd,
            setCompareEnd,
            comparisonLabel,
            setComparisonLabel,
            categories,
            visibilityCategories,
            setCategories,
            selectedCategory,
            setSelectedCategory,
            subCategories,
            setSubCategories,
            selectedSubCategory,
            setSelectedSubCategory,
            productCategories,
            setProductCategories,
            selectedProductCategory,
            setSelectedProductCategory,
            maxDate,
            minDate,
            activeGranularity,
            setActiveGranularity,
            datesInitialized,
            datesFetched,
            platformsFetched,
            refreshFilters,
            refreshDates,
            contentFilterMode,
            setContentFilterMode,
            visibilityOwnBrandsOnly,
            setVisibilityOwnBrandsOnly,
            zones,
            setZones,
            selectedZone,
            setSelectedZone,
            metroFlags,
            setMetroFlags,
            selectedMetroFlag,
            setSelectedMetroFlag,
            pincodes,
            setPincodes,
            selectedPincode,
            setSelectedPincode,
            visibilityMode,
            setVisibilityMode,
            selectedRank,
            setSelectedRank,
            msls,
            setMsls,
            selectedMsl,
            setSelectedMsl,
            sapCodes,
            setSapCodes,
            selectedSapCode,
            setSelectedSapCode,
            productTypes,
            setProductTypes,
            selectedProductType,
            setSelectedProductType,
            paPriority,
            setPaPriority,
            paStatus,
            setPaStatus,
            paPlatform,
            setPaPlatform,
            paBrand,
            setPaBrand,
            paCity,
            setPaCity,
            paFilters,
            setPaFilters
        }}>
            {children}
        </FilterContext.Provider>
    );
};
