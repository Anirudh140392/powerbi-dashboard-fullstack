import React, { useMemo, useState, useContext, createContext, useEffect, useCallback, useRef } from "react";
import dayjs from "dayjs";
import axiosInstance from "../../api/axiosInstance";
import { FilterContext } from "../../utils/FilterContext";
import { useAuth } from "../../utils/AuthContext";
import {
    Filter,
    LineChart as LineChartIcon,
    BarChart3,
    SlidersHorizontal,
    Info,
    Download,
    ArrowRight,
    Layers,
    ChevronDown,
    ChevronUp,
    ArrowUpDown,
} from "lucide-react";
import CrossPlatformMatrixModal, { VISIBILITY_KPI_COLUMNS } from "../ControlTower/WatchTower/CrossPlatformMatrixModal";
import * as XLSX from "xlsx";
import {
    LineChart,
    Line,
    XAxis,
    YAxis,
    Tooltip as RechartsTooltip,
    Legend,
    ResponsiveContainer,
    CartesianGrid,
} from "recharts";
import { Box, Tooltip, Typography } from "@mui/material";
import PaginationFooter from "../CommonLayout/PaginationFooter";


/* -------------------------------------------------------------------------- */
/*                               Utility helper                               */
/* -------------------------------------------------------------------------- */

function cn(...classes) {
    return classes.filter(Boolean).join(" ");
}

const formatKpiValue = (value, unit = "%") => {
    if (value === null || value === undefined || value === "" || value === "N/A") {
        return "N/A";
    }
    const num = parseFloat(value);
    if (isNaN(num)) return "N/A";
    return `${num.toFixed(1)}${unit}`;
};

const getLocationParam = (c) => {
    if (!c) return 'All';
    if (c === 'Select All' || c === 'All' || c === 'All India' || c === 'All Cities') return 'All';
    if (Array.isArray(c)) {
        if (c.length === 0 || c.includes('Select All') || c.includes('All') || c.includes('All Cities')) return 'All';
        return c.join(',');
    }
    return String(c);
};

const BRAND_COLORS = [
    "#2563EB", // Blue
    "#DC2626", // Red
    "#16A34A", // Green
    "#F97316", // Orange
    "#8B5CF6", // Purple
    "#EC4899", // Pink
    "#0891B2", // Cyan
    "#84CC16", // Lime
    "#F59E0B", // Amber
    "#6366F1", // Indigo
];

const RANK_OPTIONS = ["Top 10", "Top 20", "Top 30", "Top 40"];

const getBrandColor = (index) => BRAND_COLORS[index % BRAND_COLORS.length];
const KPI_TOOLTIPS = {
    'Organic SOS': "The proportion of a brand’s product visibility within organic (non-paid) search results.\n\nData Refresh: Platform-scraped insights are refreshed daily by 10:00 AM.",
    'Overall SOS': "The proportion of a brand’s product visibility within the top search results, including both organic and sponsored placements.\n\nData Refresh: Platform-scraped insights are refreshed daily by 10:00 AM.",
    'Sponsored SOS': "The proportion of a brand’s product visibility within sponsored or paid placements in search results.\n\nData Refresh: Platform-scraped insights are refreshed daily by 10:00 AM.",
    'Avg. Position (Organic)': "The average search ranking position of a brand’s products across organic (non-paid) search results for relevant keywords.\n\nData Refresh: Platform-scraped insights are refreshed daily by 10:00 AM.",
    'Avg. Position (Ad)': "The average search ranking position of a brand’s products across sponsored or paid search results for relevant keywords.\n\nData Refresh: Platform-scraped insights are refreshed daily by 10:00 AM.",
};


/* -------------------------------------------------------------------------- */
/*                           Small UI components (local)                      */
/* -------------------------------------------------------------------------- */

const Card = ({ className, children }) => (
    <div
        className={cn(
            "rounded-lg border border-slate-200 bg-white shadow-sm",
            className
        )}
    >
        {children}
    </div>
);

const CardHeader = ({ className, children }) => (
    <div className={cn("px-4 py-3", className)}>{children}</div>
);

const CardTitle = ({ className, children }) => (
    <h2 className={cn("font-semibold text-slate-900", className)}>{children}</h2>
);

const CardContent = ({ className, children }) => (
    <div className={cn("px-4 py-3", className)}>{children}</div>
);

const Button = ({
    className,
    variant = "solid",
    size = "md",
    children,
    ...props
}) => {
    const base =
        "inline-flex items-center justify-center rounded-md text-sm font-medium transition focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-slate-400 disabled:opacity-50 disabled:cursor-not-allowed";

    const variants = {
        solid: "bg-blue-600 text-white hover:bg-blue-700",
        outline:
            "border border-slate-300 bg-white text-slate-800 hover:bg-slate-50",
        ghost: "text-slate-700 hover:bg-slate-100",
    };

    const sizes = {
        sm: "h-8 px-3 text-xs",
        md: "h-9 px-4",
        lg: "h-10 px-5 text-base",
    };

    return (
        <button
            className={cn(base, variants[variant], sizes[size], className)}
            {...props}
        >
            {children}
        </button>
    );
};

const Badge = ({ className, children }) => (
    <span
        className={cn(
            "inline-flex items-center rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 text-xs font-medium text-slate-700",
            className
        )}
    >
        {children}
    </span>
);

const Separator = ({ orientation = "horizontal", className }) => {
    const base = orientation === "vertical" ? "h-full w-px" : "h-px w-full";
    return <div className={cn("bg-slate-200", base, className)} />;
};

const Input = ({ className, ...props }) => (
    <input
        className={cn(
            "h-9 w-full rounded-md border border-slate-300 bg-white px-2 text-sm shadow-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500",
            className
        )}
        {...props}
    />
);

const Checkbox = ({ checked, onCheckedChange, className }) => (
    <input
        type="checkbox"
        className={cn(
            "h-4 w-4 shrink-0 rounded border border-slate-300 text-blue-600 focus:ring-blue-500",
            className
        )}
        checked={checked}
        onChange={(e) => onCheckedChange?.(e.target.checked)}
    />
);

const ScrollArea = ({ className, children }) => (
    <div className={cn("overflow-auto", className)}>{children}</div>
);

const Dialog = ({ open, onOpenChange, children }) => {
    if (!open) return null;
    return (
        <div
            className="fixed inset-0 z-40 flex items-center justify-center bg-black/40"
            onClick={() => onOpenChange?.(false)}
        >
            <div
                className="relative w-full max-w-3xl"
                onClick={(e) => e.stopPropagation()}
            >
                {children}
            </div>
        </div>
    );
};

const DialogContent = ({ className, children }) => (
    <div
        className={cn(
            "rounded-lg bg-white shadow-xl border border-slate-200 overflow-hidden",
            className
        )}
    >
        {children}
    </div>
);

const DialogHeader = ({ className, children }) => (
    <div className={cn(className)}>{children}</div>
);

const DialogFooter = ({ className, children }) => (
    <div className={cn("flex justify-end gap-2", className)}>{children}</div>
);

const DialogTitle = ({ className, children }) => (
    <h3 className={cn("text-base font-semibold text-slate-900", className)}>
        {children}
    </h3>
);

const TabsContext = createContext(null);

const Tabs = ({ value, onValueChange, className, children }) => (
    <TabsContext.Provider value={{ value, onValueChange }}>
        <div className={className}>{children}</div>
    </TabsContext.Provider>
);

const TabsList = ({ className, children }) => (
    <div className={cn("inline-flex rounded-md bg-slate-100 p-1", className)}>
        {children}
    </div>
);

const TabsTrigger = ({ value, className, children }) => {
    const ctx = useContext(TabsContext);
    const active = ctx?.value === value;

    return (
        <button
            type="button"
            onClick={() => ctx?.onValueChange?.(value)}
            className={cn(
                "px-3 py-1.5 text-sm rounded-md font-medium transition",
                active
                    ? "bg-white text-slate-900 shadow-sm"
                    : "text-slate-600 hover:bg-slate-200",
                className
            )}
        >
            {children}
        </button>
    );
};

const TabsContent = ({ value, className, children }) => {
    const ctx = useContext(TabsContext);
    if (ctx?.value !== value) return null;
    return <div className={className}>{children}</div>;
};

const SelectContext = createContext(null);

const Select = ({ value, onValueChange, children }) => {
    const [open, setOpen] = useState(false);
    return (
        <SelectContext.Provider value={{ value, onValueChange, open, setOpen }}>
            <div className="relative inline-block">{children}</div>
        </SelectContext.Provider>
    );
};

const SelectTrigger = ({ className, children }) => {
    const ctx = useContext(SelectContext);
    return (
        <button
            type="button"
            onClick={() => ctx?.setOpen(!ctx.open)}
            className={cn(
                "flex h-9 w-40 items-center justify-between rounded-md border border-slate-300 bg-white px-2 text-sm shadow-sm hover:bg-slate-50",
                className
            )}
        >
            {children}
            <span className="ml-2 text-xs text-slate-500">▾</span>
        </button>
    );
};

const SelectValue = ({ placeholder }) => {
    const ctx = useContext(SelectContext);
    const { value } = ctx || {};
    return (
        <span className={cn("truncate", !value && "text-slate-400")}>
            {value || placeholder}
        </span>
    );
};

const SelectContent = ({ className, children }) => {
    const ctx = useContext(SelectContext);
    if (!ctx?.open) return null;

    return (
        <div
            className={cn(
                "absolute z-50 mt-1 w-full rounded-md border border-slate-200 bg-white shadow-lg overflow-hidden",
                className
            )}
        >
            <div className="max-h-60 overflow-y-auto py-1">{children}</div>
        </div>
    );
};

const SelectItem = ({ value, children }) => {
    const ctx = useContext(SelectContext);
    const selected = ctx?.value === value;

    return (
        <div
            role="button"
            className={cn(
                "cursor-pointer px-3 py-1.5 text-sm hover:bg-slate-100",
                selected && "bg-slate-100 font-medium"
            )}
            onClick={() => {
                ctx?.onValueChange?.(value);
                ctx?.setOpen(false);
            }}
        >
            {children}
        </div>
    );
};

/* -------------------------------------------------------------------------- */
/*                             KPI Config                                     */
/* -------------------------------------------------------------------------- */

const KPI_KEYS = [
    {
        key: "overall_sos",
        label: "Overall SOS",
        color: "#2563EB", // blue
        unit: "%",
    },
    {
        key: "sponsored_sos",
        label: "Sponsored SOS",
        color: "#F97316", // orange
        unit: "%",
    },
    {
        key: "organic_sos",
        label: "Organic SOS",
        color: "#16A34A", // green
        unit: "%",
    },
];

/* -------------------------------------------------------------------------- */
/*                               Filter Dialog                                */
/* -------------------------------------------------------------------------- */

const ComingSoonBadge = () => (
    <span className="ml-1.5 rounded-full bg-slate-100 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider text-slate-500 border border-slate-200 shadow-sm">
        Soon
    </span>
);

const FilterDialog = ({ open, onClose, mode, value, onChange, selectedPlatform, city, period, startDate, endDate }) => {
    const { selectedChannel } = useContext(FilterContext);
    const [activeTab, setActiveTab] = useState(
        mode === "brand" ? "category" : "sku"
    );
    const [search, setSearch] = useState("");
    const [localValue, setLocalValue] = useState(value);

    // Sync local state when dialog opens
    useEffect(() => {
        if (open) setLocalValue(value);
    }, [open, value]);

    const [filterOptions, setFilterOptions] = useState({
        categories: [],
        brands: [],
        skus: [],
        keywordTypes: [],
        keywords: [],
        loading: false,
        error: null
    });

    // Dynamic rank options fetched from DB (max position)
    const [rankOptions, setRankOptions] = useState(["Top 10", "Top 20", "Top 30", "Top 40"]);

    const cityParamStr = useMemo(() => {
        const clean = getLocationParam(city);
        return clean && clean.toLowerCase() !== 'all' ? clean : undefined;
    }, [city]);

    const activePeriodParam = period && period !== 'Custom' && period !== 'All' ? period : undefined;
    const catKey = (localValue.categories || []).join(',');
    const brandKey = (localValue.brands || []).join(',');
    const skuKey = (localValue.skus || []).join(';;');
    const kwTypeKey = (localValue.keywordType || []).join(',');
    const kwKey = (localValue.keywords || []).join(',');

    useEffect(() => {
        if (!open) return;

        const fetchFilterOptions = async () => {
            setFilterOptions(prev => ({ ...prev, loading: true, error: null }));

            try {
                const buildVisParams = (excludeKey) => {
                    const p = {
                        channel: selectedChannel && selectedChannel !== 'All' ? selectedChannel : undefined,
                        platform: selectedPlatform && selectedPlatform !== 'All' ? selectedPlatform : undefined,
                        city: cityParamStr,
                        period: activePeriodParam,
                        startDate: startDate || undefined,
                        endDate: endDate || undefined,
                    };
                    if (excludeKey !== 'categories' && localValue.categories?.length) p.format = localValue.categories.join(',');
                    if (excludeKey !== 'brands' && localValue.brands?.length) p.brand = localValue.brands.join(',');
                    if (excludeKey !== 'skus' && localValue.skus?.length) p.sku = localValue.skus[0];
                    if (excludeKey !== 'keywordType' && localValue.keywordType?.length) p.keywordType = localValue.keywordType.join(',');
                    if (excludeKey !== 'keywords' && localValue.keywords?.length) p.keyword = localValue.keywords.join(',');
                    return p;
                };

                const [catRes, brandRes, skuRes, keywordTypeRes, keywordRes, maxPosRes] = await Promise.all([
                    axiosInstance.get('/visibility-analysis/filter-options', { params: { filterType: 'formats', ...buildVisParams('categories') } }),
                    axiosInstance.get('/visibility-analysis/filter-options', { params: { filterType: 'brands', ownBrandsOnly: true, ...buildVisParams('brands') } }),
                    axiosInstance.get('/visibility-analysis/filter-options', { params: { filterType: 'skus', ownBrandsOnly: true, ...buildVisParams('skus') } }),
                    axiosInstance.get('/visibility-analysis/filter-options', { params: { filterType: 'keywordTypes', ...buildVisParams('keywordType') } }),
                    axiosInstance.get('/visibility-analysis/filter-options', { params: { filterType: 'keywords', ownBrandsOnly: true, ...buildVisParams('keywords') } }),
                    axiosInstance.get('/visibility-analysis/max-position', {
                        params: {
                            channel: selectedChannel && selectedChannel !== 'All' ? selectedChannel : undefined,
                            platform: selectedPlatform && selectedPlatform !== 'All' ? selectedPlatform : undefined,
                            period: activePeriodParam,
                            startDate: startDate || undefined,
                            endDate: endDate || undefined,
                        }
                    }).catch(err => {
                        console.error('[FilterDialog Visibility] Error fetching max-position:', err);
                        return { data: { maxPos: 40 } };
                    })
                ]);

                setFilterOptions({
                    categories: (catRes.data?.options || []).filter(o => o && o !== 'All'),
                    brands: (brandRes.data?.options || []).filter(o => o && o !== 'All'),
                    skus: (skuRes.data?.options || []).filter(o => o && o !== 'All'),
                    keywordTypes: (keywordTypeRes.data?.options || []).filter(o => o && o !== 'All'),
                    keywords: (keywordRes.data?.options || []).filter(o => o && o !== 'All'),
                    loading: false,
                    error: null
                });

                // Dynamic rank options based on max position from DB
                const maxPos = maxPosRes?.data?.maxPos;
                if (typeof maxPos === 'number' && maxPos > 0) {
                    let ranks = ["Top 10"];
                    if (maxPos > 10) ranks.push("Top 20");
                    if (maxPos > 20) ranks.push("Top 30");
                    if (maxPos > 30) ranks.push("Top 40");
                    setRankOptions(ranks);

                    // Validate current rank selection against new options
                    if (localValue.rank && localValue.rank !== 'All' && !ranks.includes(localValue.rank)) {
                        setLocalValue(prev => ({ ...prev, rank: ranks[ranks.length - 1] }));
                    }
                }
            } catch (error) {
                console.error('[FilterDialog Visibility] Error fetching filter options:', error);
                setFilterOptions(prev => ({
                    ...prev,
                    loading: false,
                    error: 'Failed to load filter options'
                }));
            }
        };

        fetchFilterOptions();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open, activeTab, catKey, brandKey, skuKey, kwTypeKey, kwKey, cityParamStr, selectedPlatform, selectedChannel, activePeriodParam, startDate, endDate]);

    const getListForTab = () => {
        if (activeTab === "category") return filterOptions.categories;
        if (activeTab === "brand") return filterOptions.brands;
        if (activeTab === "sku") return filterOptions.skus;
        if (activeTab === "keywordType") return filterOptions.keywordTypes;
        if (activeTab === "keyword") return filterOptions.keywords;
        if (activeTab === "rank") return rankOptions;
        return [];
    };

    const list = useMemo(() => {
        const base = getListForTab() || [];
        return base.filter((item) =>
            item.toLowerCase().includes(search.toLowerCase())
        );
    }, [activeTab, search, filterOptions]);

    const currentKey = activeTab === "category" ? "categories" : (activeTab === "brand" ? "brands" : (activeTab === "sku" ? "skus" : (activeTab === "keywordType" ? "keywordType" : (activeTab === "rank" ? "rank" : "keywords"))));

    const handleToggle = (type, item) => {
        if (type === 'rank') {
            const next = { ...localValue, rank: localValue.rank === item ? 'All' : item };
            setLocalValue(next);
            return;
        }
        const current = new Set(localValue[type]);
        if (current.has(item)) current.delete(item);
        else current.add(item);

        const next = { ...localValue, [type]: Array.from(current) };
        if (type === 'categories') {
            next.brands = [];
            next.skus = [];
        } else if (type === 'brands') {
            next.skus = [];
        }
        setLocalValue(next);
    };

    const handleSelectAll = (type, items) => {
        const allSelected =
            items.length > 0 && items.every((i) => localValue[type].includes(i));
        const next = { ...localValue, [type]: allSelected ? [] : items.slice() };
        if (type === 'categories') {
            next.brands = [];
            next.skus = [];
        } else if (type === 'brands') {
            next.skus = [];
        }
        setLocalValue(next);
    };

    const allItemsForCurrentTab = getListForTab();
    const allSelectedForCurrentTab =
        allItemsForCurrentTab.length > 0 &&
        allItemsForCurrentTab.every((i) => localValue[currentKey].includes(i));

    return (
        <Dialog open={open} onOpenChange={(isOpen) => !isOpen && onClose()}>
            <DialogContent className="max-w-4xl gap-0 p-0">
                <DialogHeader className="border-b px-6 py-4">
                    <DialogTitle className="text-lg font-semibold">Filters</DialogTitle>
                </DialogHeader>

                <div className="flex min-h-[360px]">
                    <div className="flex w-56 flex-col border-r bg-slate-50/80 px-4 py-4">
                        <div className="mb-4 text-xs font-semibold uppercase tracking-wide text-slate-500">
                            Filters
                        </div>

                        <Tabs
                            value={activeTab}
                            onValueChange={setActiveTab}
                            className="flex-1"
                        >
                            <TabsList className="flex flex-col items-stretch gap-1 bg-transparent p-0">
                                <TabsTrigger
                                    value="category"
                                    className="justify-start rounded-lg px-3 py-2 text-sm font-medium"
                                >
                                    Category
                                </TabsTrigger>
                                <TabsTrigger
                                    value="brand"
                                    className="justify-start rounded-lg px-3 py-2 text-sm font-medium"
                                >
                                    Brand
                                </TabsTrigger>
                                <TabsTrigger
                                    value="sku"
                                    className="justify-start rounded-lg px-3 py-2 text-sm font-medium"
                                >
                                    SKU
                                </TabsTrigger>
                                <TabsTrigger
                                    value="keywordType"
                                    className="justify-start rounded-lg px-3 py-2 text-sm font-medium"
                                >
                                    Keyword Type
                                </TabsTrigger>
                                <TabsTrigger
                                    value="keyword"
                                    className="justify-start rounded-lg px-3 py-2 text-sm font-medium"
                                >
                                    Keyword
                                </TabsTrigger>
                                <TabsTrigger
                                    value="rank"
                                    className="justify-start rounded-lg px-3 py-2 text-sm font-medium"
                                >
                                    Rank
                                </TabsTrigger>
                            </TabsList>
                        </Tabs>
                    </div>

                    <div className="flex-1 px-6 py-4 min-w-0 overflow-hidden">
                        <div className="flex items-center justify-between gap-4">
                            {activeTab !== 'rank' && (
                                <Input
                                    placeholder="Search"
                                    value={search}
                                    onChange={(e) => setSearch(e.target.value)}
                                    className="max-w-sm bg-slate-50"
                                />
                            )}
                            {activeTab === 'rank' && <div className="text-sm font-semibold text-slate-700">Select Search Position</div>}
                            {activeTab !== 'rank' && (
                                <button
                                    className="text-sm font-medium text-blue-600 hover:underline"
                                    onClick={() =>
                                        handleSelectAll(currentKey, allItemsForCurrentTab)
                                    }
                                >
                                    {allSelectedForCurrentTab ? "Clear all" : "Select all"}
                                </button>
                            )}
                        </div>

                        <ScrollArea className="mt-4 h-64 rounded-md border bg-slate-50/60 overflow-x-hidden">
                            <div className="space-y-1 p-3 max-w-full">
                                {filterOptions.loading && (
                                    <div className="px-3 py-8 text-center text-xs text-slate-400">
                                        <div className="animate-pulse">Loading filter options...</div>
                                    </div>
                                )}
                                {filterOptions.error && (
                                    <div className="px-3 py-8 text-center text-xs text-red-400">
                                        {filterOptions.error}
                                    </div>
                                )}
                                {!filterOptions.loading && !filterOptions.error && list.map((item) => (
                                    <label
                                        key={item}
                                        className="flex cursor-pointer items-center gap-3 rounded-md bg-white px-3 py-2 text-sm hover:bg-slate-100 overflow-hidden min-w-0 w-full"
                                    >
                                        <Checkbox
                                            checked={activeTab === 'rank' ? localValue.rank === item : (Array.isArray(localValue[currentKey]) && localValue[currentKey].includes(item))}
                                            onCheckedChange={() => handleToggle(currentKey, item)}
                                        />
                                        <span className="truncate flex-1 min-w-0 text-slate-700" title={item}>{item}</span>
                                    </label>
                                ))}
                                {!filterOptions.loading && !filterOptions.error && list.length === 0 && (
                                    <div className="px-3 py-8 text-center text-xs text-slate-400">
                                        No options found.
                                    </div>
                                )}
                            </div>
                        </ScrollArea>
                    </div>
                </div>

                <DialogFooter className="border-t px-6 py-3">
                    <Button variant="outline" onClick={onClose}>
                        Cancel
                    </Button>
                    <Button onClick={() => {
                        onChange(localValue);
                        onClose();
                    }}>Apply</Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
};

const MetricChip = ({ label, color, active, onClick, comingSoon }) => {
    return (
        <Box
            onClick={comingSoon ? null : onClick}
            sx={{
                display: "flex",
                alignItems: "center",
                gap: 0.8,
                px: 1.5,
                py: 0.6,
                borderRadius: "999px",
                cursor: comingSoon ? "default" : "pointer",
                border: `1px solid ${active ? color : "#E5E7EB"}`,
                backgroundColor: active ? `${color}20` : "white",
                color: active ? color : (comingSoon ? "#94A3B8" : "#0f172a"),
                opacity: comingSoon && !active ? 0.7 : 1,
                fontSize: "12px",
                fontWeight: 600,
                userSelect: "none",
                transition: "all 0.15s ease",
            }}
        >
            <Box
                sx={{
                    width: 14,
                    height: 14,
                    borderRadius: 3,
                    border: `2px solid ${active ? color : (comingSoon ? "#CBD5E1" : "#CBD5E1")}`,
                    backgroundColor: active ? color : "transparent",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    color: "white",
                    fontSize: 10,
                    lineHeight: 1,
                }}
            >
                {active && "✓"}
            </Box>
            {label}
            {comingSoon && <ComingSoonBadge />}
            {KPI_TOOLTIPS[label] && (
                <Tooltip
                    title={
                        <Box sx={{ p: 0.5 }}>
                            <Typography sx={{ fontSize: '11px', lineHeight: 1.4 }}>
                                {KPI_TOOLTIPS[label]}
                            </Typography>
                        </Box>
                    }
                    arrow
                    placement="top"
                >
                    <Box sx={{ display: 'flex', ml: 0.5, color: active ? color : '#94A3B8', '&:hover': { color: active ? color : '#64748B' } }}>
                        <Info size={13} />
                    </Box>
                </Tooltip>
            )}
        </Box>
    );
};

/* -------------------------------------------------------------------------- */
/*                                Trend View                                  */
/* -------------------------------------------------------------------------- */

const truncateName = (str, n = 35) => {
    if (!str) return '';
    return str.length > n ? str.slice(0, n) + "..." : str;
};

const TrendView = ({ mode, visibleIds, setVisibleIds, allPossibleIds, city, onBackToTable, onSwitchToKpi, apiTrendData, trendLoading }) => {
    const [activeMetric, setActiveMetric] = useState("overall_sos");
    const [overflowOpen, setOverflowOpen] = useState(false);

    const metricMeta =
        KPI_KEYS.find((m) => m.key === activeMetric) || KPI_KEYS[0];

    const isBrandMode = mode === "brand";

    const chartData = useMemo(() => {
        if (apiTrendData && Object.keys(apiTrendData).length > 0 && visibleIds.length > 0) {
            const getBrandData = (bName) => {
                if (!apiTrendData) return [];
                if (apiTrendData[bName]?.timeSeries) return apiTrendData[bName].timeSeries;
                const lower = String(bName || '').toLowerCase().trim();
                const foundKey = Object.keys(apiTrendData).find(k => k.toLowerCase().trim() === lower);
                return foundKey ? (apiTrendData[foundKey]?.timeSeries || []) : [];
            };

            const allDates = new Set();
            visibleIds.forEach(brand => {
                const brandData = getBrandData(brand);
                brandData.forEach(point => allDates.add(point.date));
            });

            const parseDate = (d) => {
                if (!d) return 0;
                const parts = d.split(' ');
                if (parts.length < 2) return 0;

                try {
                    let day, month, year;
                    if (parts[0].match(/^\d+$/)) {
                        // DD MMM'YY
                        day = parts[0];
                        const my = parts[1].split("'");
                        month = my[0];
                        year = "20" + my[1];
                    } else {
                        // MMM 'YY
                        day = "01";
                        month = parts[0];
                        year = "20" + parts[1].replace("'", "");
                    }
                    const dt = new Date(`${month} ${day} ${year}`);
                    return dt.getTime() || 0;
                } catch (e) {
                    return 0;
                }
            };

            const sortedDates = Array.from(allDates).sort((a, b) => parseDate(a) - parseDate(b));

            return sortedDates.map(date => {
                const row = { date };
                visibleIds.forEach(brand => {
                    const brandData = getBrandData(brand);
                    const point = brandData.find(p => p.date === date);
                    if (point) {
                        row[brand] = point[activeMetric] ?? null;
                    }
                });
                return row;
            });
        }
        return [];
    }, [apiTrendData, visibleIds, activeMetric]);

    const formatValue = (v) => `${v}${metricMeta.unit || ""}`;

    return (
        <Card className="mt-4">
            <CardHeader className="flex flex-col gap-4 border-b pb-4">
                <div className="flex items-start justify-between">
                    <Box display="flex" gap={1} flexWrap="wrap">
                        {KPI_KEYS.map((m) => (
                            <MetricChip
                                key={m.key}
                                label={m.label}
                                color={m.color}
                                active={activeMetric === m.key}
                                onClick={() => setActiveMetric(m.key)}
                                comingSoon={m.comingSoon}
                            />
                        ))}
                    </Box>
                    <div className="flex items-center gap-2">
                        <Button variant="outline" size="sm" onClick={onSwitchToKpi}>
                            <BarChart3 className="mr-1 h-4 w-4" />
                            Compare by KPIs
                        </Button>
                        <Button variant="ghost" size="sm" onClick={onBackToTable}>
                            Back to list
                        </Button>
                    </div>
                </div>

                <div className="flex flex-col gap-2">
                    <div className="text-xs font-semibold text-slate-400 uppercase tracking-wider">
                        Select {isBrandMode ? 'Brands' : 'SKUs'} to Plot ({Array.isArray(city) ? (city.length === 0 || city.includes('All Cities') || city.includes('Select All') ? 'All Cities' : city.join(', ')) : (city || 'All Cities')})
                    </div>
                    <Box display="flex" gap={1} flexWrap="wrap">
                        {(() => {
                            const maxInline = 5;
                            const inlineIds = allPossibleIds.slice(0, maxInline);
                            const overflowIds = allPossibleIds.slice(maxInline);

                            return (
                                <>
                                    {inlineIds.map((id, idx) => {
                                        const name = truncateName(id, 35);
                                        const active = visibleIds.includes(id);
                                        const color = BRAND_COLORS[idx % BRAND_COLORS.length];
                                        return (
                                            <Box
                                                key={id}
                                                onClick={() => setVisibleIds(prev => {
                                                    if (prev.includes(id)) return prev.filter(x => x !== id);
                                                    if (prev.length >= 10) return prev; // Max 10 limit
                                                    return [...prev, id];
                                                })}
                                                sx={{
                                                    display: "flex",
                                                    alignItems: "center",
                                                    gap: 1,
                                                    px: 1.5,
                                                    py: 0.5,
                                                    borderRadius: "6px",
                                                    cursor: "pointer",
                                                    fontSize: "12px",
                                                    fontWeight: 500,
                                                    border: "1px solid",
                                                    borderColor: active ? color : "#E2E8F0",
                                                    backgroundColor: active ? `${color}10` : "transparent",
                                                    color: active ? color : "#64748B",
                                                    transition: "all 0.2s",
                                                    maxWidth: "200px"
                                                }}
                                            >
                                                <div style={{ minWidth: 8, height: 8, borderRadius: "50%", backgroundColor: color }} />
                                                <span style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }} title={id}>{name}</span>
                                                {active && <span style={{ fontSize: "10px" }}>✓</span>}
                                            </Box>
                                        )
                                    })}

                                    {overflowIds.length > 0 && (
                                        <>
                                            <Box
                                                onClick={() => setOverflowOpen(true)}
                                                sx={{
                                                    display: "flex",
                                                    alignItems: "center",
                                                    gap: 1,
                                                    px: 2,
                                                    py: 0.5,
                                                    borderRadius: "6px",
                                                    cursor: "pointer",
                                                    fontSize: "12px",
                                                    fontWeight: 600,
                                                    border: "1px dashed #E2E8F0",
                                                    backgroundColor: "#F8FAFC",
                                                    color: "#475569",
                                                }}
                                            >
                                                +{overflowIds.length} more
                                            </Box>

                                            <Dialog open={overflowOpen} onOpenChange={(v) => !v && setOverflowOpen(false)}>
                                                <DialogContent className="max-w-md p-4 bg-white z-[60]">
                                                    <DialogHeader className="mb-2">
                                                        <DialogTitle>Select more {isBrandMode ? 'Brands' : 'SKUs'}</DialogTitle>
                                                    </DialogHeader>
                                                    <div style={{ maxHeight: 320, overflow: 'auto' }}>
                                                        {overflowIds.map((id, idx) => {
                                                            const name = id;
                                                            const active = visibleIds.includes(id);
                                                            const color = BRAND_COLORS[(idx + maxInline) % BRAND_COLORS.length];
                                                            return (
                                                                <div
                                                                    key={id}
                                                                    onClick={() => {
                                                                        setVisibleIds(prev => {
                                                                            if (prev.includes(id)) return prev.filter(x => x !== id);
                                                                            if (prev.length >= 10) return prev; // Max 10 limit
                                                                            return [...prev, id];
                                                                        });
                                                                    }}
                                                                    className="p-2 rounded-md mb-2 cursor-pointer"
                                                                    style={{ display: 'flex', alignItems: 'center', gap: 8, border: '1px solid #E6EEF8', background: active ? `${color}10` : 'white' }}
                                                                >
                                                                    <div style={{ minWidth: 10, height: 10, borderRadius: '50%', backgroundColor: color }} />
                                                                    <div style={{ flex: 1, fontSize: '13px' }}>{name}</div>
                                                                    {active && <div style={{ fontSize: 12 }}>✓</div>}
                                                                </div>
                                                            )
                                                        })}
                                                    </div>

                                                    <DialogFooter className="mt-4">
                                                        <Button variant="outline" onClick={() => setOverflowOpen(false)}>Close</Button>
                                                    </DialogFooter>
                                                </DialogContent>
                                            </Dialog>
                                        </>
                                    )}
                                </>
                            )
                        })()}
                    </Box>
                </div>
            </CardHeader>
            <CardContent className="pt-4">
                {trendLoading ? (
                    <div className="h-[280px] w-full flex items-center justify-center">
                        <div className="text-slate-400 animate-pulse">Loading trend data...</div>
                    </div>
                ) : chartData.length === 0 ? (
                    <div className="h-[280px] w-full flex items-center justify-center">
                        <div className="text-slate-400">No data is available. Try adjusting your filters.</div>
                    </div>
                ) : metricMeta.comingSoon ? (
                    <div className="h-[280px] w-full flex items-center justify-center bg-slate-50/50 rounded-xl border border-dashed border-slate-200">
                        <div className="flex flex-col items-center gap-2">
                            <Box sx={{ p: 2, bgcolor: 'white', borderRadius: '50%', border: '1px solid #E2E8F0', color: '#6366F1' }}>
                                <LineChartIcon size={24} />
                            </Box>
                            <div className="text-center">
                                <p className="text-slate-900 font-semibold">{metricMeta.label} Trends</p>
                                <p className="text-slate-400 text-xs">This data is currently being synthesized. Coming soon!</p>
                            </div>
                        </div>
                    </div>
                ) : (
                    <div className="h-[280px] w-full">
                        <ResponsiveContainer width="100%" height="100%">
                            <LineChart data={chartData}>
                                <CartesianGrid strokeDasharray="3 3" vertical={false} />
                                <XAxis dataKey="date" fontSize={11} tickLine={false} dy={6} />
                                <YAxis tickLine={false} fontSize={11} tickFormatter={formatValue} />
                                <RechartsTooltip formatter={formatValue} />
                                <Legend />
                                {visibleIds.map((brand, index) => (
                                    <Line
                                        key={brand}
                                        type="monotone"
                                        dataKey={brand}
                                        name={brand}
                                        dot={false}
                                        stroke={BRAND_COLORS[index % BRAND_COLORS.length]}
                                        strokeWidth={2}
                                    />
                                ))}
                            </LineChart>
                        </ResponsiveContainer>
                    </div>
                )}
            </CardContent>
        </Card>
    );
};

/* -------------------------------------------------------------------------- */
/*                             KPI Compare View                               */
/* -------------------------------------------------------------------------- */

const KpiCompareView = ({ mode, visibleIds, setVisibleIds, allPossibleIds, city, onBackToTrend, apiTrendData, trendLoading }) => {
    const [overflowOpen, setOverflowOpen] = useState(false);
    const isBrandMode = mode === "brand";

    const chartDataFor = (metricKey) => {
        if (apiTrendData && Object.keys(apiTrendData).length > 0 && visibleIds.length > 0) {
            const getBrandData = (bName) => {
                if (!apiTrendData) return [];
                if (apiTrendData[bName]?.timeSeries) return apiTrendData[bName].timeSeries;
                const lower = String(bName || '').toLowerCase().trim();
                const foundKey = Object.keys(apiTrendData).find(k => k.toLowerCase().trim() === lower);
                return foundKey ? (apiTrendData[foundKey]?.timeSeries || []) : [];
            };

            const allDates = new Set();
            visibleIds.forEach(brand => {
                const brandData = getBrandData(brand);
                brandData.forEach(point => {
                    if (point.date) allDates.add(point.date)
                });
            });

            const parseDate = (d) => {
                if (!d) return 0;
                const parts = d.split(' ');
                if (parts.length < 2) return 0;

                try {
                    let day, month, year;
                    if (parts[0].match(/^\d+$/)) {
                        // DD MMM'YY
                        day = parts[0];
                        const my = parts[1].split("'");
                        month = my[0];
                        year = "20" + my[1];
                    } else {
                        // MMM 'YY
                        day = "01";
                        month = parts[0];
                        year = "20" + parts[1].replace("'", "");
                    }
                    const dt = new Date(`${month} ${day} ${year}`);
                    return dt.getTime() || 0;
                } catch (e) {
                    return 0;
                }
            };

            const sortedDates = Array.from(allDates).sort((a, b) => parseDate(a) - parseDate(b));

            return sortedDates.map(date => {
                const row = { date };
                visibleIds.forEach(brand => {
                    const brandData = getBrandData(brand);
                    const point = brandData.find(p => p.date === date);
                    if (point) row[brand] = point[metricKey] ?? null;
                });
                return row;
            });
        }
        return [];
    };

    return (
        <Card className="mt-4">
            <CardHeader className="flex flex-col gap-4 border-b pb-4">
                <div className="flex items-start justify-between">
                    <CardTitle className="text-base font-semibold">Compare by KPIs</CardTitle>
                    <Button variant="ghost" size="sm" onClick={onBackToTrend}>Back to trend</Button>
                </div>

                <div className="flex flex-col gap-2">
                    <div className="text-xs font-semibold text-slate-400 uppercase tracking-wider">
                        Select {isBrandMode ? 'Brands' : 'SKUs'} to Plot ({Array.isArray(city) ? (city.length === 0 || city.includes('All Cities') || city.includes('Select All') ? 'All Cities' : city.join(', ')) : (city || 'All Cities')})
                    </div>
                    <Box display="flex" gap={1} flexWrap="wrap">
                        {(() => {
                            const maxInline = 5;
                            const inlineIds = allPossibleIds.slice(0, maxInline);
                            const overflowIds = allPossibleIds.slice(maxInline);

                            return (
                                <>
                                    {inlineIds.map((id, idx) => {
                                        const name = truncateName(id, 35);
                                        const active = visibleIds.includes(id);
                                        const color = BRAND_COLORS[idx % BRAND_COLORS.length];
                                        return (
                                            <Box
                                                key={id}
                                                onClick={() => setVisibleIds(prev => {
                                                    if (prev.includes(id)) return prev.filter(x => x !== id);
                                                    if (prev.length >= 10) return prev; // Max 10 limit
                                                    return [...prev, id];
                                                })}
                                                sx={{
                                                    display: "flex",
                                                    alignItems: "center",
                                                    gap: 1,
                                                    px: 1.5,
                                                    py: 0.5,
                                                    borderRadius: "6px",
                                                    cursor: "pointer",
                                                    fontSize: "12px",
                                                    fontWeight: 500,
                                                    border: "1px solid",
                                                    borderColor: active ? color : "#E2E8F0",
                                                    backgroundColor: active ? `${color}10` : "transparent",
                                                    color: active ? color : "#64748B",
                                                    transition: "all 0.2s",
                                                    maxWidth: "200px"
                                                }}
                                            >
                                                <div style={{ minWidth: 8, height: 8, borderRadius: "50%", backgroundColor: color }} />
                                                <span style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }} title={id}>{name}</span>
                                                {active && <span style={{ fontSize: "10px" }}>✓</span>}
                                            </Box>
                                        )
                                    })}

                                    {overflowIds.length > 0 && (
                                        <>
                                            <Box
                                                onClick={() => setOverflowOpen(true)}
                                                sx={{
                                                    display: "flex",
                                                    alignItems: "center",
                                                    gap: 1,
                                                    px: 2,
                                                    py: 0.5,
                                                    borderRadius: "6px",
                                                    cursor: "pointer",
                                                    fontSize: "12px",
                                                    fontWeight: 600,
                                                    border: "1px dashed #E2E8F0",
                                                    backgroundColor: "#F8FAFC",
                                                    color: "#475569",
                                                }}
                                            >
                                                +{overflowIds.length} more
                                            </Box>

                                            <Dialog open={overflowOpen} onOpenChange={(v) => !v && setOverflowOpen(false)}>
                                                <DialogContent className="max-w-md p-4 bg-white z-[60]">
                                                    <DialogHeader className="mb-2">
                                                        <DialogTitle>Select more {isBrandMode ? 'Brands' : 'SKUs'}</DialogTitle>
                                                    </DialogHeader>
                                                    <div style={{ maxHeight: 320, overflow: 'auto' }}>
                                                        {overflowIds.map((id, idx) => {
                                                            const name = id;
                                                            const active = visibleIds.includes(id);
                                                            const color = BRAND_COLORS[(idx + maxInline) % BRAND_COLORS.length];
                                                            return (
                                                                <div
                                                                    key={id}
                                                                    onClick={() => {
                                                                        setVisibleIds(prev => {
                                                                            if (prev.includes(id)) return prev.filter(x => x !== id);
                                                                            if (prev.length >= 10) return prev; // Max 10 limit
                                                                            return [...prev, id];
                                                                        });
                                                                    }}
                                                                    className="p-2 rounded-md mb-2 cursor-pointer"
                                                                    style={{ display: 'flex', alignItems: 'center', gap: 8, border: '1px solid #E6EEF8', background: active ? `${color}10` : 'white' }}
                                                                >
                                                                    <div style={{ minWidth: 10, height: 10, borderRadius: '50%', backgroundColor: color }} />
                                                                    <div style={{ flex: 1, fontSize: '13px' }}>{name}</div>
                                                                    {active && <div style={{ fontSize: 12 }}>✓</div>}
                                                                </div>
                                                            )
                                                        })}
                                                    </div>

                                                    <DialogFooter className="mt-4">
                                                        <Button variant="outline" onClick={() => setOverflowOpen(false)}>Close</Button>
                                                    </DialogFooter>
                                                </DialogContent>
                                            </Dialog>
                                        </>
                                    )}
                                </>
                            )
                        })()}
                    </Box>
                </div>
            </CardHeader>

            <CardContent className="grid max-h-[420px] gap-4 overflow-y-auto pt-4 md:grid-cols-2">
                {trendLoading ? (
                    <div className="col-span-2 flex h-48 items-center justify-center">
                        <div className="text-slate-400 animate-pulse">Loading KPI data...</div>
                    </div>
                ) : visibleIds.length === 0 ? (
                    <div className="col-span-2 flex h-48 items-center justify-center">
                        <div className="text-slate-400">No data is available. Try adjusting your filters.</div>
                    </div>
                ) : (
                    KPI_KEYS.map((kpi) => (
                        <Card key={kpi.key} className="border-slate-200 bg-slate-50/80 shadow-none hover:bg-slate-50">
                            <CardHeader className="pb-2">
                                <CardTitle className="text-sm font-medium flex items-center gap-1.5">
                                    {kpi.label}
                                    {kpi.comingSoon && <ComingSoonBadge />}
                                    {KPI_TOOLTIPS[kpi.label] && (
                                        <Tooltip
                                            title={
                                                <Box sx={{ p: 0.5 }}>
                                                    <Typography sx={{ fontSize: '11px', lineHeight: 1.4 }}>
                                                        {KPI_TOOLTIPS[kpi.label]}
                                                    </Typography>
                                                </Box>
                                            }
                                            arrow
                                            placement="top"
                                        >
                                            <Box sx={{ display: 'flex', color: '#94A3B8', cursor: 'help', '&:hover': { color: '#64748B' } }}>
                                                <Info size={14} />
                                            </Box>
                                        </Tooltip>
                                    )}
                                </CardTitle>
                            </CardHeader>
                            <CardContent className="h-48 pt-0">
                                {kpi.comingSoon ? (
                                    <div className="flex h-full flex-col items-center justify-center gap-1 opacity-50">
                                        <LineChartIcon size={20} className="text-slate-400" />
                                        <p className="text-[10px] text-slate-400 font-medium">Coming Soon</p>
                                    </div>
                                ) : (
                                    <ResponsiveContainer width="100%" height="100%">
                                        <LineChart data={chartDataFor(kpi.key)} margin={{ top: 8, left: -16, right: 8 }}>
                                            <CartesianGrid strokeDasharray="3 3" vertical={false} />
                                            <XAxis dataKey="date" hide />
                                            <YAxis tickLine={false} fontSize={10} width={32} />
                                            <RechartsTooltip />
                                            {visibleIds.map((brand, index) => (
                                                <Line
                                                    key={brand}
                                                    type="monotone"
                                                    dataKey={brand}
                                                    name={brand}
                                                    dot={false}
                                                    stroke={BRAND_COLORS[index % BRAND_COLORS.length]}
                                                    strokeWidth={2}
                                                />
                                            ))}
                                        </LineChart>
                                    </ResponsiveContainer>
                                )}
                            </CardContent>
                        </Card>
                    ))
                )}
            </CardContent>
        </Card>
    );
};

/* -------------------------------------------------------------------------- */
/*                                 Tables                                     */
/* -------------------------------------------------------------------------- */

const BrandTable = ({
    rows = [],
    allRows = [],
    ourBrands = [],
    filters,
    loading,
    onDownload,
    onBrandSelect
}) => {
    const { user } = useAuth();
    const { brands: contextOwnBrands, selectedBrand } = useContext(FilterContext);

    const [sortConfig, setSortConfig] = useState({ key: 'overall_sos', direction: 'desc' });
    const [page, setPage] = useState(1);
    const [pageSize, setPageSize] = useState(5);

    const isOurBrand = useCallback((row, brandName) => {
        if (!row && !brandName) return false;
        if (row?.isOwnBrand === true || row?.is_my_brand === true) return true;

        const targetName = (brandName || row?.name || row?.brand_name || row?.brand || '').toLowerCase().trim();
        if (!targetName) return false;

        // 1. From API ourBrands list
        if (ourBrands && ourBrands.length > 0) {
            if (ourBrands.some(b => String(b).toLowerCase().trim() === targetName)) return true;
        }

        // 2. From FilterContext contextOwnBrands
        if (contextOwnBrands && contextOwnBrands.length > 0) {
            if (contextOwnBrands.some(b => {
                const cb = String(b).toLowerCase().trim();
                return cb === targetName || cb.includes(targetName) || targetName.includes(cb);
            })) return true;
        }

        // 3. From user context / dbName
        const dbName = (user?.dbName || '').toLowerCase().trim();
        if (dbName && dbName !== 'admin' && dbName !== 'default') {
            if (targetName === dbName || targetName.includes(dbName) || dbName.includes(targetName)) return true;
        }
        const userBrand = (user?.brand || '').toLowerCase().trim();
        if (userBrand && (targetName === userBrand || targetName.includes(userBrand) || userBrand.includes(targetName))) return true;

        // 4. From selectedBrand or filters.brands (if single brand selected and not 'All')
        if (filters?.brands?.length === 1) {
            const fb = String(filters.brands[0]).toLowerCase().trim();
            if (targetName === fb || targetName.includes(fb) || fb.includes(targetName)) return true;
        }
        if (selectedBrand && selectedBrand !== 'All') {
            const sb = String(selectedBrand).toLowerCase().trim();
            if (targetName === sb || targetName.includes(sb) || sb.includes(targetName)) return true;
        }

        return false;
    }, [ourBrands, contextOwnBrands, user, filters?.brands, selectedBrand]);

    const handleSort = (key) => {
        setSortConfig((prev) => {
            if (prev.key === key) {
                return { key, direction: prev.direction === 'desc' ? 'asc' : 'desc' };
            }
            return { key, direction: key === 'name' ? 'asc' : 'desc' };
        });
    };

    const fullRows = (allRows && allRows.length > 0) ? allRows : (rows || []);

    const sortedRows = useMemo(() => {
        if (!fullRows || fullRows.length === 0) return [];
        return [...fullRows].sort((a, b) => {
            const { key, direction } = sortConfig;
            const mult = direction === 'desc' ? -1 : 1;

            if (key === 'name') {
                const valA = String(a.name || a.brand || a.brand_name || '');
                const valB = String(b.name || b.brand || b.brand_name || '');
                return mult * valA.localeCompare(valB);
            }

            const getNumericVal = (item, k) => {
                const val = item[k];
                if (val === null || val === undefined || val === 'N/A' || val === '') return -Infinity;
                const num = typeof val === 'object' ? Number(val.value ?? val.val) : Number(val);
                return isNaN(num) ? -Infinity : num;
            };

            const numA = getNumericVal(a, key);
            const numB = getNumericVal(b, key);

            if (numA !== numB) {
                return mult * (numA > numB ? 1 : -1);
            }

            const sosA = getNumericVal(a, 'overall_sos');
            const sosB = getNumericVal(b, 'overall_sos');
            if (sosA !== sosB) return sosB > sosA ? 1 : -1;

            return (a.name || a.brand || a.brand_name || '').localeCompare(b.name || b.brand || b.brand_name || '');
        });
    }, [fullRows, sortConfig]);

    const top10Rows = useMemo(() => {
        return sortedRows.slice(0, 10);
    }, [sortedRows]);

    const isOurBrandInTop10 = useMemo(() => {
        return top10Rows.some(r => isOurBrand(r));
    }, [top10Rows, isOurBrand]);

    // If our brand is NOT in top 10, find our brand in fullRows or fallback
    const ourBrandOutsideTop10 = useMemo(() => {
        if (isOurBrandInTop10) return null;

        // First check remaining sorted rows from index 10 onwards
        const outsideMatch = sortedRows.slice(10).find(r => isOurBrand(r));
        if (outsideMatch) {
            const rank = sortedRows.findIndex(r => r === outsideMatch) + 1;
            return { ...outsideMatch, rank };
        }

        // If not found in slice(10), search entire sortedRows
        const anyMatch = sortedRows.find(r => isOurBrand(r));
        if (anyMatch) {
            const rank = sortedRows.findIndex(r => r === anyMatch) + 1;
            return { ...anyMatch, rank };
        }

        // If user specifically filtered for competitor brands (not our brand), don't show our brand fallback
        if (filters?.brands?.length > 0 && !filters.brands.some(b => isOurBrand(null, b))) {
            return null;
        }

        // Fallback: if our brand has 0 items in competition table, build placeholder
        const fallbackName = (filters?.brands?.length === 1 && isOurBrand(null, filters.brands[0]) ? filters.brands[0] : '') ||
                             (selectedBrand && selectedBrand !== 'All' ? selectedBrand : '') ||
                             (contextOwnBrands && contextOwnBrands.length > 0 ? contextOwnBrands[0] : '') ||
                             (ourBrands && ourBrands.length > 0 ? ourBrands[0] : '') ||
                             user?.dbName ||
                             user?.brand ||
                             'Our Brand';

        if (fallbackName && fallbackName !== 'All') {
            return {
                name: fallbackName,
                brand_name: fallbackName,
                brand: fallbackName,
                overall_sos: null,
                sponsored_sos: null,
                organic_sos: null,
                rank: null,
                isFallback: true
            };
        }

        return null;
    }, [isOurBrandInTop10, sortedRows, isOurBrand, filters?.brands, selectedBrand, contextOwnBrands, ourBrands, user]);

    const totalPages = Math.ceil(top10Rows.length / pageSize);
    const paginatedRows = useMemo(() => {
        return top10Rows.slice((page - 1) * pageSize, page * pageSize);
    }, [top10Rows, page, pageSize]);

    const renderSortHeader = (key, label, className = "text-right") => (
        <th
            onClick={() => handleSort(key)}
            className={cn(
                "px-3 py-2 cursor-pointer select-none hover:bg-slate-100 transition-colors",
                className
            )}
        >
            <div className={cn("inline-flex items-center gap-1", className.includes("text-left") ? "justify-start" : "justify-end")}>
                <span>{label}</span>
                {sortConfig.key === key ? (
                    sortConfig.direction === 'desc' ? (
                        <ChevronDown className="h-3.5 w-3.5 text-blue-600" />
                    ) : (
                        <ChevronUp className="h-3.5 w-3.5 text-blue-600" />
                    )
                ) : (
                    <ArrowUpDown className="h-3 w-3 text-slate-400 opacity-60 hover:opacity-100" />
                )}
            </div>
        </th>
    );

    return (
        <Card className="mt-3">
            <CardHeader className="border-b pb-2">
                <CardTitle className="text-sm font-medium text-slate-800 flex justify-between items-center">
                    <span>Brands (Top {Math.min(top10Rows.length, 10)})</span>
                    {onDownload && (
                        <button
                            type="button"
                            onClick={onDownload}
                            className="p-1.5 rounded-md hover:bg-slate-100 text-slate-600 hover:text-emerald-600 border border-slate-200 transition-colors"
                            title="Download Competition Data"
                        >
                            <Download className="h-4 w-4 text-emerald-600" />
                        </button>
                    )}
                </CardTitle>
            </CardHeader>
            <CardContent className="pt-3">
                <div className="max-h-[380px] overflow-auto rounded-md border text-slate-900">
                    <table className="min-w-full divide-y divide-slate-200 text-xs table-fixed">
                        <thead className="sticky top-0 z-10 bg-slate-50 text-[11px] font-semibold uppercase tracking-wide text-slate-500 shadow-sm">
                            <tr>
                                {renderSortHeader('name', 'Brand', 'text-left w-[28%]')}
                                {renderSortHeader('overall_sos', 'Overall SOS', 'text-right w-[24%]')}
                                {renderSortHeader('sponsored_sos', 'Sponsored SOS', 'text-right w-[24%]')}
                                {renderSortHeader('organic_sos', 'Organic SOS', 'text-right w-[24%]')}
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 bg-white">
                            {loading ? Array.from({ length: pageSize }).map((_, idx) => (
                                <tr key={`skeleton-${idx}`} className="animate-pulse">
                                    <td className="px-3 py-3 border-r border-slate-100"><div className="h-4 bg-slate-200 rounded w-2/3"></div></td>
                                    <td className="px-3 py-3"><div className="h-4 bg-slate-100 rounded w-1/2 ml-auto"></div></td>
                                    <td className="px-3 py-3"><div className="h-4 bg-slate-100 rounded w-1/2 ml-auto"></div></td>
                                    <td className="px-3 py-3"><div className="h-4 bg-slate-100 rounded w-1/2 ml-auto"></div></td>
                                </tr>
                            )) : (
                                <>
                                    {/* HIGHLIGHTED ROW ON TOP IF OUR BRAND IS NOT IN TOP 10 */}
                                    {ourBrandOutsideTop10 && (
                                        <tr className="bg-amber-50/90 hover:bg-amber-100/80 border-b-2 border-amber-300 font-semibold transition-colors shadow-2xs">
                                            <td className="whitespace-nowrap px-3 py-2.5 font-medium text-slate-900 border-r border-amber-200">
                                                <div className="flex items-center justify-between gap-1.5">
                                                    <div className="flex items-center gap-1.5 min-w-0">
                                                        <span
                                                            className="truncate font-bold text-amber-950 capitalize"
                                                            title={ourBrandOutsideTop10.name || ourBrandOutsideTop10.brand_name || ourBrandOutsideTop10.brand}
                                                        >
                                                            {ourBrandOutsideTop10.name || ourBrandOutsideTop10.brand_name || ourBrandOutsideTop10.brand}
                                                        </span>
                                                        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 text-[9px] font-bold rounded-full bg-amber-200/90 text-amber-900 border border-amber-400 shrink-0">
                                                            <span className="h-1.5 w-1.5 rounded-full bg-amber-600 animate-pulse"></span>
                                                            Our Brand {ourBrandOutsideTop10.rank ? `(#${ourBrandOutsideTop10.rank})` : ''}
                                                        </span>
                                                    </div>
                                                    {onBrandSelect && (ourBrandOutsideTop10.name || ourBrandOutsideTop10.brand) && !ourBrandOutsideTop10.isFallback && (
                                                        <button
                                                            type="button"
                                                            onClick={(e) => {
                                                                e.stopPropagation();
                                                                onBrandSelect(ourBrandOutsideTop10.name || ourBrandOutsideTop10.brand);
                                                            }}
                                                            className="px-2 py-0.5 text-[10px] font-semibold text-amber-900 bg-amber-100/90 hover:bg-amber-600 hover:text-white border border-amber-300 hover:border-amber-600 rounded transition-all duration-150 flex items-center gap-1 shrink-0 cursor-pointer shadow-2xs"
                                                            title={`View SKUs for ${ourBrandOutsideTop10.name || ourBrandOutsideTop10.brand}`}
                                                        >
                                                            <span>SKUs</span>
                                                            <ArrowRight className="h-3 w-3" />
                                                        </button>
                                                    )}
                                                </div>
                                            </td>
                                            <td className="px-3 py-2.5 text-right text-slate-900 font-semibold border-r border-amber-200">
                                                <span className="font-semibold text-slate-700">{formatKpiValue(ourBrandOutsideTop10.overall_sos)}</span>
                                            </td>
                                            <td className="px-3 py-2.5 text-right text-slate-900 font-semibold border-r border-amber-200">
                                                <span className="font-semibold text-slate-700">{formatKpiValue(ourBrandOutsideTop10.sponsored_sos)}</span>
                                            </td>
                                            <td className="px-3 py-2.5 text-right text-slate-900 font-semibold">
                                                <span className="font-semibold text-slate-700">{formatKpiValue(ourBrandOutsideTop10.organic_sos)}</span>
                                            </td>
                                        </tr>
                                    )}

                                    {/* TOP 10 PAGINATED ROWS */}
                                    {paginatedRows.map((row, idx) => {
                                        const brandName = row.name || row.brand_name || row.brand;
                                        const isOwn = isOurBrand(row);
                                        return (
                                            <tr
                                                key={row.id || `brand-${idx}`}
                                                className={cn(
                                                    "hover:bg-slate-50 transition-colors",
                                                    idx % 2 === 1 && "bg-slate-50/60",
                                                    isOwn && "bg-emerald-50/40 hover:bg-emerald-50/70"
                                                )}
                                            >
                                                <td className="whitespace-nowrap px-3 py-2 text-left text-[13px] font-medium text-slate-800 border-r border-slate-100">
                                                    <div className="flex items-center justify-between gap-1.5">
                                                        <div className="flex items-center gap-1.5 min-w-0">
                                                            <span
                                                                className={cn(
                                                                    "truncate font-medium capitalize",
                                                                    isOwn && "font-semibold text-slate-900"
                                                                )}
                                                                title={brandName}
                                                            >
                                                                {brandName}
                                                            </span>
                                                            {isOwn && (
                                                                <span className="inline-flex items-center gap-1 px-1.5 py-0.5 text-[9px] font-bold rounded-full bg-emerald-50 text-emerald-700 border border-emerald-300 shrink-0">
                                                                    <span className="h-1.5 w-1.5 rounded-full bg-emerald-500"></span>
                                                                    Our Brand
                                                                </span>
                                                            )}
                                                        </div>
                                                        {onBrandSelect && brandName && (
                                                            <button
                                                                type="button"
                                                                onClick={(e) => {
                                                                    e.stopPropagation();
                                                                    onBrandSelect(brandName);
                                                                }}
                                                                className="px-2 py-0.5 text-[10px] font-semibold text-blue-600 bg-blue-50 hover:bg-blue-600 hover:text-white border border-blue-200 hover:border-blue-600 rounded transition-all duration-150 flex items-center gap-1 shrink-0 cursor-pointer shadow-xs"
                                                                title={`View SKUs for ${brandName}`}
                                                            >
                                                                <span>SKUs</span>
                                                                <ArrowRight className="h-3 w-3" />
                                                            </button>
                                                        )}
                                                    </div>
                                                </td>
                                                <td className="px-3 py-2 text-right text-slate-900 font-medium">
                                                    {formatKpiValue(row.overall_sos)}
                                                </td>
                                                <td className="px-3 py-2 text-right text-slate-900">
                                                    {formatKpiValue(row.sponsored_sos)}
                                                </td>
                                                <td className="px-3 py-2 text-right text-slate-900">
                                                    {formatKpiValue(row.organic_sos)}
                                                </td>
                                            </tr>
                                        );
                                    })}

                                    {paginatedRows.length === 0 && !ourBrandOutsideTop10 && (
                                        <tr>
                                            <td colSpan={4} className="px-3 py-6 text-center text-slate-400">
                                                No brands matching current filters.
                                            </td>
                                        </tr>
                                    )}
                                </>
                            )}
                        </tbody>
                    </table>
                </div>
            </CardContent>
            <PaginationFooter
                isVisible={top10Rows.length > 0}
                currentPage={page}
                totalPages={totalPages}
                pageSize={pageSize}
                onPageChange={setPage}
                onPageSizeChange={(s) => {
                    setPageSize(s);
                    setPage(1);
                }}
            />
        </Card>
    );
};

const SkuTable = ({ rows, loading, onDownload }) => {
    const [page, setPage] = useState(1);
    const [pageSize, setPageSize] = useState(5);

    const totalPages = Math.ceil(rows.length / pageSize);
    const paginatedRows = useMemo(() => rows.slice((page - 1) * pageSize, page * pageSize), [rows, page, pageSize]);

    return (
        <Card className="mt-3">
            <CardHeader className="border-b pb-2">
                <CardTitle className="text-sm font-medium text-slate-800 flex justify-between items-center">
                    <span>SKUs (Top {rows.length || 0})</span>
                    {onDownload && (
                        <button
                            type="button"
                            onClick={onDownload}
                            className="p-1.5 rounded-md hover:bg-slate-100 text-slate-600 hover:text-emerald-600 border border-slate-200 transition-colors"
                            title="Download Competition Data"
                        >
                            <Download className="h-4 w-4 text-emerald-600" />
                        </button>
                    )}
                </CardTitle>
            </CardHeader>
            <CardContent className="pt-3">
                <div className="max-h-[380px] overflow-auto rounded-md border text-slate-900">
                    <table className="min-w-full divide-y divide-slate-200 text-xs table-fixed">
                        <thead className="bg-slate-50 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                            <tr>
                                <th className="px-3 py-2 text-left w-[25%]">SKU</th>
                                <th className="px-3 py-2 text-left w-[20%]">Brand</th>
                                <th className="px-3 py-2 text-right w-[18%]">Overall SOS</th>
                                <th className="px-3 py-2 text-right w-[18%]">Sponsored SOS</th>
                                <th className="px-3 py-2 text-right w-[19%]">Organic SOS</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 bg-white">
                            {loading ? Array.from({ length: pageSize }).map((_, idx) => (
                                <tr key={`skeleton-sku-${idx}`} className="animate-pulse">
                                    <td className="px-3 py-3 border-r border-slate-100"><div className="h-4 bg-slate-200 rounded w-3/4"></div></td>
                                    <td className="px-3 py-3 border-r border-slate-100"><div className="h-4 bg-slate-100 rounded w-1/2"></div></td>
                                    <td className="px-3 py-3"><div className="h-4 bg-slate-100 rounded w-1/2 ml-auto"></div></td>
                                    <td className="px-3 py-3"><div className="h-4 bg-slate-100 rounded w-1/2 ml-auto"></div></td>
                                    <td className="px-3 py-3"><div className="h-4 bg-slate-100 rounded w-1/2 ml-auto"></div></td>
                                </tr>
                            )) : paginatedRows.map((row, idx) => (
                                <tr key={row.id} className={cn("hover:bg-slate-50", idx % 2 === 1 && "bg-slate-50/60")}>
                                    <td className="px-3 py-2 font-medium text-slate-900 border-r border-slate-100">{row.name}</td>
                                    <td className="px-3 py-2 text-slate-900 border-r border-slate-100">{row.brandName}</td>
                                    <td className="px-3 py-2 text-right text-slate-900 font-medium">{formatKpiValue(row.overall_sos)}</td>
                                    <td className="px-3 py-2 text-right text-slate-900">{formatKpiValue(row.sponsored_sos)}</td>
                                    <td className="px-3 py-2 text-right text-slate-900">{formatKpiValue(row.organic_sos)}</td>
                                </tr>
                            ))}
                            {!loading && rows.length === 0 && (
                                <tr><td colSpan={5} className="px-3 py-6 text-center text-slate-400">No data is available</td></tr>
                            )}
                        </tbody>
                    </table>
                </div>
            </CardContent>
            <PaginationFooter isVisible={rows.length > 0} currentPage={page} totalPages={totalPages} pageSize={pageSize} onPageChange={setPage} onPageSizeChange={(s) => { setPageSize(s); setPage(1); }} />
        </Card>
    );
};

/* -------------------------------------------------------------------------- */
/*                          Location Checkbox Select                          */
/* -------------------------------------------------------------------------- */

const LocationSelect = ({ cities, value, onChange }) => {
  const [open, setOpen] = useState(false);
  const dropdownRef = useRef(null);

  // Close dropdown when clicking outside
  useEffect(() => {
    const handleClickOutside = (event) => {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
    };
  }, []);

  const cleanCities = useMemo(() => {
    return (cities || [])
      .map((c) => (typeof c === "string" ? c : c?.name || String(c)))
      .filter((c) => c !== "Select All" && c !== "All" && c !== "All India" && c !== "All Cities");
  }, [cities]);

  // Determine if 'All Cities' / 'Select All' is checked
  const isSelectAll = useMemo(() => {
    if (value === "Select All" || value === "All" || value === "All India" || value === "All Cities") return true;
    if (Array.isArray(value)) {
      if (value.length === 0) return false;
      return (
        value.includes("Select All") ||
        value.includes("All") ||
        value.includes("All Cities") ||
        (cleanCities.length > 0 && value.length >= cleanCities.length)
      );
    }
    return false;
  }, [value, cleanCities]);

  const selectedList = useMemo(() => {
    if (isSelectAll) return cleanCities;
    if (Array.isArray(value)) return value.filter((c) => c !== "Select All" && c !== "All" && c !== "All Cities");
    if (typeof value === "string" && value)
      return value.split(",").map((s) => s.trim()).filter(Boolean);
    return [];
  }, [isSelectAll, cleanCities, value]);

  const handleToggleSelectAll = () => {
    if (isSelectAll) {
      onChange([]);
    } else {
      onChange(["All Cities"]);
    }
  };

  const handleToggleCity = (cityName) => {
    let next;
    if (selectedList.includes(cityName)) {
      next = selectedList.filter((c) => c !== cityName);
    } else {
      next = [...selectedList, cityName];
    }

    if (cleanCities.length > 0 && next.length >= cleanCities.length) {
      onChange(["All Cities"]);
    } else {
      onChange(next);
    }
  };

  const displayText = useMemo(() => {
    if (isSelectAll) return "All Cities";
    if (selectedList.length === 0) return "Select city";
    if (selectedList.length === 1) return selectedList[0];
    if (selectedList.length === 2) return selectedList.join(", ");
    return `${selectedList.length} cities selected`;
  }, [isSelectAll, selectedList]);

  return (
    <div className="relative inline-block text-left" ref={dropdownRef}>
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        className="flex h-9 w-44 items-center justify-between rounded-md border border-slate-200 bg-white px-3 py-1 text-xs text-slate-800 shadow-sm hover:bg-slate-50 focus:outline-none"
      >
        <span className="truncate">{displayText}</span>
        <ChevronDown className="h-3.5 w-3.5 text-slate-400 shrink-0" />
      </button>

      {open && (
        <div className="absolute right-0 z-50 mt-1 w-52 rounded-md border border-slate-200 bg-white py-1 shadow-lg ring-1 ring-black ring-opacity-5">
          <div className="max-h-56 overflow-y-auto">
            {/* All Cities */}
            <div
              className="flex items-center gap-2.5 px-3 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-100 cursor-pointer border-b border-slate-100"
              onClick={(e) => {
                e.stopPropagation();
                handleToggleSelectAll();
              }}
            >
              <input
                type="checkbox"
                checked={isSelectAll}
                onChange={handleToggleSelectAll}
                className="h-3.5 w-3.5 rounded border-slate-300 text-blue-600 focus:ring-blue-500 cursor-pointer"
              />
              <span>All Cities</span>
            </div>

            {/* City Options */}
            {cleanCities.map((cityName) => {
              const isChecked = selectedList.includes(cityName);
              return (
                <div
                  key={cityName}
                  className="flex items-center gap-2.5 px-3 py-1.5 text-xs text-slate-700 hover:bg-slate-50 cursor-pointer"
                  onClick={(e) => {
                    e.stopPropagation();
                    handleToggleCity(cityName);
                  }}
                >
                  <input
                    type="checkbox"
                    checked={isChecked}
                    onChange={() => handleToggleCity(cityName)}
                    className="h-3.5 w-3.5 rounded border-slate-300 text-blue-600 focus:ring-blue-500 cursor-pointer"
                  />
                  <span className="truncate">{cityName}</span>
                </div>
              );
            })}

            {cleanCities.length === 0 && (
              <div className="px-3 py-2 text-xs text-slate-400 text-center">
                No cities available
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

/* -------------------------------------------------------------------------- */
/*                             Main Component                                 */
/* -------------------------------------------------------------------------- */

const normalizeExternalFilterArray = (val, splitOnComma = true) => {
    if (!val || val === 'All') return [];
    if (Array.isArray(val)) return val.map(v => String(v).trim()).filter(v => v && v !== 'All');
    const raw = String(val);
    const parts = raw.includes(';;')
        ? raw.split(';;')
        : (splitOnComma ? raw.split(',') : [raw]);
    return parts.map(v => v.trim()).filter(v => v && v !== 'All');
};

const VisibilityPlatformOverviewKpiShowcase = ({
    selectedPlatform,
    period,
    startDate,
    endDate,
    timeStep,
    externalFilters,
    externalCity,
    onFiltersChange,
    onCityChange,
}) => {
    const { selectedChannel, compareStart, compareEnd } = useContext(FilterContext);
    const [tab, setTab] = useState("brand");
    const [city, setCity] = useState(() => {
        if (externalCity && externalCity !== "All India" && externalCity !== "All Cities" && externalCity !== "All" && externalCity !== "Select All") {
            return Array.isArray(externalCity) ? externalCity : String(externalCity).split(',').map(s => s.trim()).filter(Boolean);
        }
        return ["All Cities"];
    });
    const [filterDialogOpen, setFilterDialogOpen] = useState(false);
    const [filters, setFilters] = useState(() => {
        if (!externalFilters) {
            return { categories: [], brands: [], skus: [], keywords: [], keywordType: [], rank: 'All' };
        }
        return {
            categories: normalizeExternalFilterArray(externalFilters.categories ?? externalFilters.Format),
            brands: normalizeExternalFilterArray(externalFilters.brands ?? externalFilters.Brand),
            skus: normalizeExternalFilterArray(externalFilters.skus ?? externalFilters.SKU, false),
            keywords: normalizeExternalFilterArray(externalFilters.keywords ?? externalFilters.Keyword),
            keywordType: normalizeExternalFilterArray(externalFilters.keywordType ?? externalFilters.Keyword_Type),
            rank: externalFilters.rank || 'All',
        };
    });
    const [viewMode, setViewMode] = useState("table");
    const [isCrossPlatformOpen, setIsCrossPlatformOpen] = useState(false);

    // Sync external filters from Drawer whenever drawerFilters change
    useEffect(() => {
        if (externalFilters) {
            setFilters(prev => {
                const mapped = {
                    categories: normalizeExternalFilterArray(externalFilters.categories ?? externalFilters.Format),
                    brands: normalizeExternalFilterArray(externalFilters.brands ?? externalFilters.Brand),
                    skus: normalizeExternalFilterArray(externalFilters.skus ?? externalFilters.SKU, false),
                    keywords: normalizeExternalFilterArray(externalFilters.keywords ?? externalFilters.Keyword),
                    keywordType: normalizeExternalFilterArray(externalFilters.keywordType ?? externalFilters.Keyword_Type),
                    rank: externalFilters.rank || 'All'
                };

                if (JSON.stringify(prev) !== JSON.stringify(mapped)) {
                    return mapped;
                }
                return prev;
            });
        }
    }, [externalFilters]);

    useEffect(() => {
        if (externalCity) {
            if (externalCity === "All India" || externalCity === "All Cities" || externalCity === "All" || externalCity === "Select All") {
                setCity(prev => (Array.isArray(prev) && prev.length === 1 && prev[0] === "All Cities") ? prev : ["All Cities"]);
            } else {
                const nextCities = Array.isArray(externalCity)
                    ? externalCity
                    : String(externalCity).split(',').map(s => s.trim()).filter(Boolean);
                setCity(prev => JSON.stringify(prev) === JSON.stringify(nextCities) ? prev : nextCities);
            }
        }
    }, [externalCity]);

    const handleCityChange = useCallback((nextCity) => {
        setCity(nextCity);
        onCityChange?.(nextCity);
    }, [onCityChange]);

    const handleFiltersChange = useCallback((nextFilters) => {
        setFilters(nextFilters);
        onFiltersChange?.(nextFilters);
    }, [onFiltersChange]);

    const [filterOptions, setFilterOptions] = useState({
        locations: ['All Cities'],
        brands: ['All'],
        skus: ['All']
    });
    const [apiBrandData, setApiBrandData] = useState([]);
    const [apiSkuData, setApiSkuData] = useState([]);
    const [apiOurBrands, setApiOurBrands] = useState([]);
    const [apiLoading, setApiLoading] = useState(true);
    const [apiTrendData, setApiTrendData] = useState({});
    const [trendLoading, setTrendLoading] = useState(false);

    const activePeriodParam = period && period !== 'Custom' && period !== 'All' ? period : undefined;
    const catFilterKey = (filters.categories || []).join(',');
    const brandFilterKey = (filters.brands || []).join(',');
    const skuFilterKey = (filters.skus || []).join(';;');
    const kwFilterKey = (filters.keywords || []).join(',');
    const kwTypeFilterKey = (filters.keywordType || []).join(',');

    useEffect(() => {
        const fetchFilterOptions = async () => {
            try {
                const res = await axiosInstance.get('/visibility-analysis/filter-options', {
                    params: {
                        filterType: 'cities',
                        channel: selectedChannel || 'All',
                        platform: selectedPlatform || 'All',
                        period: activePeriodParam,
                        startDate: startDate || undefined,
                        endDate: endDate || undefined,
                        format: filters.categories?.length ? filters.categories.join(',') : undefined,
                        brand: filters.brands?.length ? filters.brands.join(',') : undefined,
                        sku: filters.skus?.length ? filters.skus[0] : undefined,
                        keyword: filters.keywords?.length ? filters.keywords.join(',') : undefined,
                        keywordType: filters.keywordType?.length ? filters.keywordType.join(',') : undefined,
                    }
                });
                if (res.data) {
                    const raw = res.data.options || [];
                    const clean = raw.filter(c => c !== 'Select All' && c !== 'All' && c !== 'All India' && c !== 'All Cities');
                    setFilterOptions(prev => ({ ...prev, locations: ['All Cities', ...clean] }));
                    setCity(prevCity => {
                        if (!Array.isArray(prevCity) || prevCity.length === 0 || prevCity.includes('All Cities') || prevCity.includes('All')) {
                            return prevCity;
                        }
                        const valid = prevCity.filter(c => clean.includes(c));
                        if (valid.length !== prevCity.length) {
                            const fallback = valid.length > 0 ? valid : ['All Cities'];
                            onCityChange?.(fallback);
                            return fallback;
                        }
                        return prevCity;
                    });
                }
            } catch (err) {
                console.error('Failed to fetch city options:', err);
            }
        };
        fetchFilterOptions();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [selectedChannel, selectedPlatform, activePeriodParam, startDate, endDate, catFilterKey, brandFilterKey, skuFilterKey, kwFilterKey, kwTypeFilterKey]);

    useEffect(() => {
        const fetchCompetitionData = async () => {
            setApiLoading(true);
            try {
                const cleanCity = getLocationParam(city);
                const params = {
                    platform: selectedPlatform || 'All',
                    location: cleanCity.toLowerCase(),
                    format: filters.categories.length > 0 ? filters.categories.join(',') : 'All',
                    brand: filters.brands.length > 0 ? filters.brands.join(',') : 'All',
                    skus: filters.skus.length > 0 ? (filters.skus.length === 1 ? filters.skus[0] : JSON.stringify(filters.skus)) : 'All',
                    period: activePeriodParam || '1M',
                    startDate: startDate || undefined,
                    endDate: endDate || undefined,
                    channel: selectedChannel || 'All',
                    keyword: filters.keywords.length > 0 ? filters.keywords.join(',') : 'All',
                    keywordType: filters.keywordType.length > 0 ? filters.keywordType.join(',') : 'All',
                    rank: filters.rank || 'All',
                    compareStartDate: compareStart ? dayjs(compareStart).format('YYYY-MM-DD') : undefined,
                    compareEndDate: compareEnd ? dayjs(compareEnd).format('YYYY-MM-DD') : undefined
                };

                const res = await axiosInstance.get('/visibility-analysis/competition', { params });
                if (res.data) {
                    console.log('[VisibilityPlatformOverviewKpiShowcase] Received competition data:', res.data.brands?.length, 'brands,', res.data.skus?.length, 'skus');

                    setApiOurBrands(res.data.ourBrands || []);

                    setApiBrandData((res.data.brands || []).map((b, idx) => ({
                        id: (b.brand || b.name || b.brand_name || '').toLowerCase().replace(/\s+/g, '-') || `brand-${idx}`,
                        name: b.brand || b.name || b.brand_name || 'Unknown',
                        brand: b.brand || b.name || b.brand_name || 'Unknown',
                        brand_name: b.brand_name || b.brand || b.name || 'Unknown',
                        isOwnBrand: b.isOwnBrand || b.is_my_brand || false,
                        is_my_brand: b.is_my_brand || b.isOwnBrand || false,
                        rank: b.rank ?? (idx + 1),
                        overall_sos: b.overall_sos?.value ?? b.overall_sos ?? 0,
                        overall_sos_delta: b.overall_sos?.delta ?? 0,
                        sponsored_sos: b.sponsored_sos?.value ?? b.sponsored_sos ?? 0,
                        sponsored_sos_delta: b.sponsored_sos?.delta ?? 0,
                        organic_sos: b.organic_sos?.value ?? b.organic_sos ?? 0,
                        organic_sos_delta: b.organic_sos?.delta ?? 0,
                        display_sos: b.display_sos?.value ?? b.display_sos ?? 0,
                        display_sos_delta: b.display_sos?.delta ?? 0,
                    })));

                    setApiSkuData((res.data.skus || []).map((s, idx) => ({
                        id: s.sku?.toLowerCase().replace(/\s+/g, '-') || `sku-${idx}`,
                        name: s.sku || 'Unknown',
                        brandName: s.brand || 'Unknown',
                        overall_sos: s.overall_sos?.value ?? s.overall_sos ?? 0,
                        overall_sos_delta: s.overall_sos?.delta ?? 0,
                        sponsored_sos: s.sponsored_sos?.value ?? s.sponsored_sos ?? 0,
                        sponsored_sos_delta: s.sponsored_sos?.delta ?? 0,
                        organic_sos: s.organic_sos?.value ?? s.organic_sos ?? 0,
                        organic_sos_delta: s.organic_sos?.delta ?? 0,
                        display_sos: s.display_sos?.value ?? s.display_sos ?? 0,
                        display_sos_delta: s.display_sos?.delta ?? 0,
                    })));
                }
            } catch (err) {
                console.error('[VisibilityPlatformOverviewKpiShowcase] Failed to fetch competition data:', err);
            } finally {
                setApiLoading(false);
            }
        };
        fetchCompetitionData();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [city, filters.brands, filters.categories, filters.skus, filters.keywords, filters.keywordType, filters.rank, selectedPlatform, activePeriodParam, startDate, endDate, selectedChannel, compareStart, compareEnd]);

    const selectionCount = filters.categories.length + filters.brands.length + filters.skus.length + filters.keywords.length + filters.keywordType.length + (filters.rank !== 'All' ? 1 : 0);

    const brandRows = useMemo(() => {
        let rows = apiBrandData;
        if (filters.brands && filters.brands.length) {
            const allowed = filters.brands.map(b => b.toLowerCase().trim());
            rows = rows.filter((r) => {
                const bName = (r.name || r.brand || r.brand_name || '').toLowerCase().trim();
                return allowed.includes(bName);
            });
        }
        return rows;
    }, [apiBrandData, filters.brands]);

    const skuRows = useMemo(() => {
        let rows = apiSkuData;
        if (filters.brands && filters.brands.length) {
            const allowed = filters.brands.map(b => b.toLowerCase().trim());
            rows = rows.filter((r) => {
                const bName = (r.brandName || r.brand_name || r.brand || '').toLowerCase().trim();
                return allowed.some(ab => bName.includes(ab) || ab.includes(bName));
            });
        }
        if (filters.skus && filters.skus.length) {
            const allowedSkus = filters.skus.map(s => s.toLowerCase().trim());
            rows = rows.filter((r) => {
                const sName = (r.name || r.sku || r.sku_name || '').toLowerCase().trim();
                return allowedSkus.some(as => sName.includes(as) || as.includes(sName));
            });
        }
        return rows;
    }, [apiSkuData, filters.brands, filters.skus]);

    const handleDownloadCompetitionExcel = () => {
        try {
            const wb = XLSX.utils.book_new();

            const safeFormatPercent = (val) => {
                if (val === null || val === undefined || val === "N/A" || val === "") return "N/A";
                const num = typeof val === "object" ? Number(val.value ?? val.val) : Number(val);
                if (isNaN(num)) return "N/A";
                return `${num.toFixed(1)}%`;
            };

            const skuData = (skuRows || []).map(s => ({
                "SKU": s.name || s.sku_name || s.Product || s.sku || "N/A",
                "BRAND": s.brandName || s.brand_name || s.brand || "N/A",
                "OVERALL SOS": safeFormatPercent(s.overall_sos),
                "SPONSORED SOS": safeFormatPercent(s.sponsored_sos),
                "ORGANIC SOS": safeFormatPercent(s.organic_sos),
            }));

            const brandData = (brandRows || []).map(b => ({
                "BRAND": b.name || b.brand_name || b.brand || "N/A",
                "OVERALL SOS": safeFormatPercent(b.overall_sos),
                "SPONSORED SOS": safeFormatPercent(b.sponsored_sos),
                "ORGANIC SOS": safeFormatPercent(b.organic_sos),
            }));

            if (tab === "sku") {
                const skuSheet = XLSX.utils.json_to_sheet(skuData.length > 0 ? skuData : [{ "SKU": "No SKU Data" }]);
                XLSX.utils.book_append_sheet(wb, skuSheet, "SKUs Competition");
                const brandSheet = XLSX.utils.json_to_sheet(brandData.length > 0 ? brandData : [{ "BRAND": "No Brand Data" }]);
                XLSX.utils.book_append_sheet(wb, brandSheet, "Brands Competition");
            } else {
                const brandSheet = XLSX.utils.json_to_sheet(brandData.length > 0 ? brandData : [{ "BRAND": "No Brand Data" }]);
                XLSX.utils.book_append_sheet(wb, brandSheet, "Brands Competition");
                const skuSheet = XLSX.utils.json_to_sheet(skuData.length > 0 ? skuData : [{ "SKU": "No SKU Data" }]);
                XLSX.utils.book_append_sheet(wb, skuSheet, "SKUs Competition");
            }

            const fileName = `${tab === "sku" ? "SKUs" : "Brands"}_Visibility_Competition_${dayjs().format('YYYYMMDD_HHmmss')}.xlsx`;
            XLSX.writeFile(wb, fileName);
        } catch (err) {
            console.error("[VisibilityPlatformOverviewKpiShowcase] Excel download error:", err);
        }
    };

    const allPossibleIds = useMemo(() => {
        if (tab === "brand") {
            const rows = brandRows || [];
            const ids = rows.map((r) => r.name);
            if (filters.brands && filters.brands.length > 0) {
                filters.brands.forEach(b => { if (!ids.includes(b)) ids.push(b); });
            }
            return ids;
        } else {
            const rows = skuRows || [];
            const ids = rows.map((r) => r.name);
            if (filters.skus && filters.skus.length > 0) {
                filters.skus.forEach(s => { if (!ids.includes(s)) ids.push(s); });
            }
            return ids;
        }
    }, [tab, brandRows, skuRows, filters.brands, filters.skus]);

    const [visibleIds, setVisibleIds] = useState([]);

    useEffect(() => {
        setVisibleIds(allPossibleIds.slice(0, 5));
    }, [tab, allPossibleIds]);

    useEffect(() => {
        if (viewMode !== 'trend' && viewMode !== 'kpi') return;

        const fetchBrandTrends = async () => {
            setTrendLoading(true);
            try {
                let idList = visibleIds;

                console.log('[VisibilityPlatformOverviewKpiShowcase] Fetching trends for ids:', idList);

                if (idList.length === 0) {
                    setTrendLoading(false);
                    return;
                }

                const params = {
                    platform: selectedPlatform || 'All',
                    brands: tab === 'brand' ? (idList.length > 0 ? JSON.stringify(idList) : 'All') : (filters.brands.length > 0 ? (filters.brands.length === 1 ? filters.brands[0] : JSON.stringify(filters.brands)) : 'All'),
                    skus: tab === 'sku' ? (idList.length > 0 ? JSON.stringify(idList) : 'All') : (filters.skus.length > 0 ? (filters.skus.length === 1 ? filters.skus[0] : JSON.stringify(filters.skus)) : 'All'),
                    location: getLocationParam(city),
                    format: filters.categories.length > 0 ? filters.categories.join(',') : 'All',
                    dimension: tab,
                    period: activePeriodParam || '1M',
                    startDate: startDate || undefined,
                    endDate: endDate || undefined,
                    timeStep: timeStep,
                    channel: selectedChannel || 'All',
                    keyword: filters.keywords.length > 0 ? filters.keywords.join(',') : 'All',
                    keywordType: filters.keywordType.length > 0 ? filters.keywordType.join(',') : 'All',
                    rank: filters.rank || 'All',
                    compareStartDate: compareStart ? dayjs(compareStart).format('YYYY-MM-DD') : undefined,
                    compareEndDate: compareEnd ? dayjs(compareEnd).format('YYYY-MM-DD') : undefined
                };

                const res = await axiosInstance.get('/visibility-analysis/brand-comparison-trends', { params });
                if (res.data && res.data.brands) {
                    console.log('[VisibilityPlatformOverviewKpiShowcase] Received trend data for', Object.keys(res.data.brands).length, 'brands');
                    setApiTrendData(res.data.brands);
                }
            } catch (err) {
                console.error('[VisibilityPlatformOverviewKpiShowcase] Failed to fetch brand trends:', err);
            } finally {
                setTrendLoading(false);
            }
        };
        fetchBrandTrends();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [viewMode, city, visibleIds, filters.categories, filters.keywords, filters.keywordType, filters.rank, activePeriodParam, startDate, endDate, timeStep, selectedChannel, tab, compareStart, compareEnd]);

    const handleBrandSelect = useCallback((brandName) => {
        if (!brandName) return;
        const nextFilters = {
            ...filters,
            brands: [brandName],
        };
        setFilters(nextFilters);
        onFiltersChange?.(nextFilters);
        setTab("sku");
    }, [filters, onFiltersChange]);

    return (
        <div className="flex-col bg-slate-50 text-slate-900">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-1">
                    <div className="flex items-center gap-3 text-sm text-slate-500">
                        <span className="rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-medium text-emerald-700">Competition</span>
                        <Badge className="border-blue-200 bg-blue-50 text-xs">{selectedPlatform || "All Platforms"}</Badge>
                    </div>
                    <h1 className="text-lg font-semibold text-slate-900">Competition List</h1>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                    <LocationSelect
                        cities={filterOptions.locations}
                        value={city}
                        onChange={handleCityChange}
                    />

                    <Button variant="outline" size="sm" className="relative bg-white" onClick={() => setFilterDialogOpen(true)}>
                        <Filter className="mr-1.5 h-4 w-4" /> Filters
                        {selectionCount > 0 && <Badge className="ml-2 h-5 min-w-[20px] justify-center rounded-full bg-blue-600 text-[11px] text-white">{selectionCount}</Badge>}
                    </Button>

                    <Button size="sm" className="bg-blue-600 text-white hover:bg-blue-700" onClick={() => setViewMode("trend")}>
                        <LineChartIcon className="mr-1.5 h-4 w-4" /> Trend
                    </Button>

                    <Button
                        variant="outline"
                        size="sm"
                        className="h-9 w-9 p-0 bg-white hover:bg-slate-100 border-slate-200 text-slate-700 flex items-center justify-center rounded-md"
                        onClick={handleDownloadCompetitionExcel}
                        title="Download Competition Data"
                    >
                        <Download className="h-4 w-4 text-emerald-600" />
                    </Button>
                </div>
            </div>

            <Tabs
                value={tab}
                onValueChange={(v) => {
                    setTab(v);
                    setViewMode("table");
                    if (v === "brand") {
                        const cleared = { ...filters, brands: [] };
                        handleFiltersChange(cleared);
                    }
                }}
                className="w-full"
            >
                <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3">
                        <TabsList className="bg-slate-100">
                            <TabsTrigger value="brand" className="px-4">Brands</TabsTrigger>
                        </TabsList>

                        <button
                            type="button"
                            className="inline-flex items-center gap-1.5 rounded-full bg-blue-600 px-3.5 py-1.5 text-xs font-semibold text-white shadow-sm hover:bg-blue-700 transition-colors"
                            onClick={() => setIsCrossPlatformOpen(true)}
                        >
                            <Layers className="h-3.5 w-3.5" />
                            Cross Platform
                        </button>
                    </div>

                    <div className="flex items-center gap-2 text-xs text-slate-500">
                        <SlidersHorizontal className="h-3.5 w-3.5" />
                        {selectionCount > 0 ? <span>{selectionCount} filter(s) applied</span> : <span>No filters applied</span>}
                    </div>
                </div>

                <TabsContent value="brand" className="mt-3">
                    {viewMode === "table" && (
                        <BrandTable
                            rows={brandRows}
                            allRows={brandRows}
                            ourBrands={apiOurBrands}
                            filters={filters}
                            loading={apiLoading}
                            onDownload={handleDownloadCompetitionExcel}
                            onBrandSelect={handleBrandSelect}
                        />
                    )}
                    {viewMode === "trend" && <TrendView mode="brand" visibleIds={visibleIds} setVisibleIds={setVisibleIds} allPossibleIds={allPossibleIds} city={city} onBackToTable={() => setViewMode("table")} onSwitchToKpi={() => setViewMode("kpi")} apiTrendData={apiTrendData} trendLoading={trendLoading} />}
                    {viewMode === "kpi" && <KpiCompareView mode="brand" visibleIds={visibleIds} setVisibleIds={setVisibleIds} allPossibleIds={allPossibleIds} city={city} onBackToTrend={() => setViewMode("trend")} apiTrendData={apiTrendData} trendLoading={trendLoading} />}
                </TabsContent>

                <TabsContent value="sku" className="mt-3">
                    {viewMode === "table" && <SkuTable rows={skuRows} loading={apiLoading} onDownload={handleDownloadCompetitionExcel} />}
                    {viewMode === "trend" && <TrendView mode="sku" visibleIds={visibleIds} setVisibleIds={setVisibleIds} allPossibleIds={allPossibleIds} city={city} onBackToTable={() => setViewMode("table")} onSwitchToKpi={() => setViewMode("kpi")} apiTrendData={apiTrendData} trendLoading={trendLoading} />}
                    {viewMode === "kpi" && <KpiCompareView mode="sku" visibleIds={visibleIds} setVisibleIds={setVisibleIds} allPossibleIds={allPossibleIds} city={city} onBackToTrend={() => setViewMode("trend")} apiTrendData={apiTrendData} trendLoading={trendLoading} />}
                </TabsContent>
            </Tabs>

            <FilterDialog
                open={filterDialogOpen}
                onClose={() => setFilterDialogOpen(false)}
                mode={tab}
                value={filters}
                onChange={handleFiltersChange}
                selectedPlatform={selectedPlatform}
                city={city}
                period={period}
                startDate={startDate}
                endDate={endDate}
            />

            <CrossPlatformMatrixModal
                open={isCrossPlatformOpen}
                onClose={() => setIsCrossPlatformOpen(false)}
                initialLevel="brand"
                hideSkuTab={true}
                enableSubCategoryFilter={true}
                initialFilters={{ categories: filters?.categories || [] }}
                kpiColumns={VISIBILITY_KPI_COLUMNS}
            />
        </div>
    );
};

export default VisibilityPlatformOverviewKpiShowcase;
