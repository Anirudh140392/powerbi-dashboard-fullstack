import React, { useState, useEffect, useRef, useCallback, useContext, createContext, useMemo } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { Layers, ChevronDown, ChevronRight, Download, LayoutGrid, Sparkles, Calendar, Info, Filter, X, Check, Target, FolderTree, Plus, ArrowUp, ArrowDown } from "lucide-react";
import ErrorRetryOverlay from "../../CommonLayout/ErrorRetryOverlay";
import { FilterContext } from "../../../utils/FilterContext";
import { isPidiliteAccount, formatCurrencyInLacs } from "../../../utils/tenantConfig";

const API_BASE_URL = import.meta.env.VITE_API_URL || "";
const AUTH_TOKEN_KEY = "token";

const ThemeContext = createContext({ darkMode: false });
const FiltersContext = createContext({ filters: { platform: [] } });
const useTheme = () => useContext(ThemeContext);
const useFilters = () => useContext(FiltersContext);

export function PerformanceBreakdownProvider({ darkMode = false, filters = { platform: [] }, children }) {
    return (
        <ThemeContext.Provider value={{ darkMode }}>
            <FiltersContext.Provider value={{ filters }}>{children}</FiltersContext.Provider>
        </ThemeContext.Provider>
    );
}

function getAuthToken() { return typeof window === "undefined" ? null : sessionStorage.getItem(AUTH_TOKEN_KEY); }
function buildUrl(endpoint) {
    if (endpoint.startsWith("http://") || endpoint.startsWith("https://")) return endpoint;
    const base = API_BASE_URL ? API_BASE_URL : "";
    let path = endpoint.startsWith("/api") ? endpoint : `/api${endpoint.startsWith("/") ? endpoint : "/" + endpoint}`;
    return `${base}${path}`;
}
function handleUnauthorized() {
    localStorage.removeItem("isLoggedIn");
    localStorage.removeItem(AUTH_TOKEN_KEY);
    localStorage.removeItem("user");
    if (window.location.hash) {
        window.location.hash = "#/login";
    } else {
        window.location.href = "/login";
    }
}
async function authFetch(endpoint, options = {}) {
    const { skipContentType, skipAuth, ...fetchOptions } = options;
    const url = buildUrl(endpoint);
    const token = getAuthToken();
    const headers = { ...(!skipContentType && { "Content-Type": "application/json" }), ...(!skipAuth && token && { Authorization: `Bearer ${token}` }), ...(fetchOptions.headers || {}) };
    try {
        const response = await fetch(url, { ...fetchOptions, headers });
        if (response.status === 401 && !skipAuth) { handleUnauthorized(); return { success: false, error: "Session expired.", status: 401 }; }
        let data;
        if (response.headers.get("content-type")?.includes("application/json")) data = await response.json();
        return { success: response.ok, data, status: response.status, error: !response.ok ? `HTTP ${response.status}` : undefined };
    } catch (error) {
        if (error instanceof Error && error.name === "AbortError") return { success: false, error: "Request aborted", status: 0 };
        return { success: false, error: error instanceof Error ? error.message : "Network error", status: 0 };
    }
}
async function authGet(endpoint, options) { return authFetch(endpoint, { ...options, method: "GET" }); }

function getPresetDateRange(key, contextFilters = {}) {
    if (key === "previous_period" || key === "prev_period") {
        if (contextFilters.compareStartDate && contextFilters.compareEndDate) {
            return {
                start: new Date(contextFilters.compareStartDate),
                end: new Date(contextFilters.compareEndDate)
            };
        }
    }
    const baseEnd = contextFilters.dateEnd ? new Date(contextFilters.dateEnd) : new Date();
    const baseStart = contextFilters.dateStart ? new Date(contextFilters.dateStart) : new Date(baseEnd.getFullYear(), baseEnd.getMonth(), 1);

    switch (key) {
        case "previous_period":
        case "prev_period": {
            const duration = baseEnd.getTime() - baseStart.getTime();
            const e = new Date(baseStart.getTime() - 86400000);
            const s = new Date(e.getTime() - duration);
            return { start: s, end: e };
        }
        case "last_week": {
            const e = new Date(baseStart.getTime() - 86400000);
            const s = new Date(e.getTime() - 6 * 86400000);
            return { start: s, end: e };
        }
        case "last_month": {
            const e = new Date(baseEnd.getFullYear(), baseEnd.getMonth(), 0);
            return { start: new Date(e.getFullYear(), e.getMonth(), 1), end: e };
        }
        case "mtd": {
            const s = new Date(baseEnd.getFullYear(), baseEnd.getMonth(), 1);
            return { start: s, end: baseEnd };
        }
        case "last_3_months": {
            const e = new Date(baseEnd.getFullYear(), baseEnd.getMonth(), 0);
            return { start: new Date(e.getFullYear(), e.getMonth() - 2, 1), end: e };
        }
        case "ytd": {
            const s = new Date(baseEnd.getFullYear(), 0, 1);
            return { start: s, end: baseEnd };
        }
        default: return null;
    }
}
function formatDateRangeShort(range) {
    if (!range || !range.start || !range.end || isNaN(range.start) || isNaN(range.end)) return "";
    const m = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    const sm = m[range.start.getMonth()], em = m[range.end.getMonth()];
    return range.start.getMonth() === range.end.getMonth() ? `${sm} ${range.start.getDate()}-${range.end.getDate()}` : `${sm} ${range.start.getDate()} - ${em} ${range.end.getDate()}`;
}

const GROUP_DIMENSIONS = [
    { value: "category", label: "Category", icon: "📂" },
    { value: "brand", label: "Brand", icon: "🏷️" },
];
const PRESET_PERIODS = [
    { key: "previous_period", label: "Prev Period", type: "preset" },
    { key: "last_week", label: "Last Week", type: "preset" },
    { key: "last_month", label: "Last Month", type: "preset" },
    { key: "mtd", label: "MTD", type: "preset" },
    { key: "last_3_months", label: "Last 3M", type: "preset" },
    { key: "ytd", label: "YTD", type: "preset" },
];
// For now only show Campaign Type slicer — hide Category, Subcategory and Intent Type
const SLICERS = [
    { key: "campaignTypes", label: "Campaign Type", icon: Target, dimension: "campaign_type" },
];
const PAGE_SIZES = [5, 10, 20, 50];

// MultiSlicerBar
function MultiSlicerBar({ onFiltersChange, className = "" }) {
    const { darkMode } = useTheme();
    const { filters: globalFilters } = useFilters();
    // Only campaignTypes is active for now
    const [filters, setFilters] = useState({ campaignTypes: [] });
    const [activeDropdown, setActiveDropdown] = useState(null);
    const [filterOptions, setFilterOptions] = useState({ campaignTypes: [] });
    const [loadingOptions, setLoadingOptions] = useState(null);

    const fetchOptions = useCallback(async (dimension) => {
        setLoadingOptions(dimension);
        try {
            const accountId = sessionStorage.getItem("selectedAccountId") || "";
            const companyId = globalFilters.companyId || sessionStorage.getItem("selectedCompanyId") || sessionStorage.getItem("company_id") || "";
            const params = new URLSearchParams();
            if (accountId) params.set("platform_account_id", accountId);
            if (companyId) params.set("company_id", companyId);
            if (globalFilters.platform.length > 0 && !globalFilters.platform.includes("all")) params.set("platform_uuid", globalFilters.platform[0]);
            params.set("dimension", dimension);
            const res = await authGet(`/api/aggregated-view/filter-options?${params.toString()}`);
            if (res.success && res.data?.success) {
                const keyMap = { category: "categories", subcategory: "subcategories", campaign_type: "campaignTypes", intent_type: "intentTypes" };
                const fk = keyMap[dimension];
                if (fk) setFilterOptions((prev) => ({ ...prev, [fk]: res.data.options || [] }));
            }
        } catch (e) { console.error(`Failed to fetch ${dimension} options:`, e); }
        setLoadingOptions(null);
    }, [globalFilters.companyId, globalFilters.platform]);

    useEffect(() => { SLICERS.forEach((s) => fetchOptions(s.dimension)); }, [fetchOptions]);
    useEffect(() => { onFiltersChange(filters); }, [filters, onFiltersChange]);

    const toggleSelection = (filterKey, value) => {
        setFilters((prev) => {
            const current = prev[filterKey];
            return { ...prev, [filterKey]: current.includes(value) ? current.filter((v) => v !== value) : [...current, value] };
        });
    };
    const clearAllFilters = () => setFilters({ campaignTypes: [] });
    const activeFilterCount = (filters.campaignTypes || []).length;

    const btnBase = `flex items-center gap-2 px-3 py-2 rounded-lg border text-sm font-medium transition-all ${darkMode ? "bg-slate-800 border-slate-700 text-slate-300 hover:bg-slate-700" : "bg-white border-slate-200 text-slate-700 hover:bg-slate-50 shadow-sm"}`;
    const btnActive = darkMode ? "bg-violet-500/20 border-violet-500/50 text-violet-400" : "bg-violet-50 border-violet-300 text-violet-700";

    return (
        <div className={className}>
            <div className={`p-3 rounded-xl border ${darkMode ? "bg-slate-800/50 border-slate-700" : "bg-slate-50/50 border-slate-200"}`}>
                <div className="flex items-center gap-3 flex-wrap">
                    <div className={`p-2 rounded-lg ${darkMode ? "bg-slate-700/50" : "bg-white shadow-sm"}`}>
                        <Filter className={`w-4 h-4 ${darkMode ? "text-slate-400" : "text-slate-500"}`} />
                    </div>
                    {SLICERS.map((slicer) => {
                        const Icon = slicer.icon;
                        const selected = filters[slicer.key] || [];
                        const options = filterOptions[slicer.key] || [];
                        return (
                            <div key={slicer.key} className="relative">
                                <button onClick={() => setActiveDropdown(activeDropdown === slicer.key ? null : slicer.key)} className={`${btnBase} ${selected.length > 0 ? btnActive : ""}`}>
                                    <Icon className="w-4 h-4" />
                                    <span>{selected.length > 0 ? `${slicer.label} (${selected.length})` : slicer.label}</span>
                                    <ChevronDown className={`w-3.5 h-3.5 transition-transform ${activeDropdown === slicer.key ? "rotate-180" : ""}`} />
                                </button>
                                <AnimatePresence>
                                    {activeDropdown === slicer.key && (
                                        <motion.div initial={{ opacity: 0, y: -10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -10 }} className={`absolute top-full left-0 mt-2 min-w-[180px] max-w-[280px] max-h-[300px] overflow-y-auto rounded-xl border shadow-xl z-50 ${darkMode ? "bg-slate-800 border-slate-700" : "bg-white border-slate-200"}`}>
                                            <div className="p-2">
                                                {loadingOptions === slicer.dimension ? (<div className={`p-4 text-center animate-pulse ${darkMode ? "text-slate-400" : "text-slate-500"}`}>Loading...</div>
                                                ) : options.length === 0 ? (<div className={`p-4 text-center text-sm ${darkMode ? "text-slate-400" : "text-slate-500"}`}>No options available</div>
                                                ) : (options.map((opt) => (
                                                    <button key={opt.value} onClick={() => toggleSelection(slicer.key, opt.value)} className={`w-full flex items-center gap-2 px-3 py-2 rounded-lg text-left text-sm transition-colors ${selected.includes(opt.value) ? (darkMode ? "bg-violet-500/20 text-violet-400" : "bg-violet-50 text-violet-700") : (darkMode ? "hover:bg-slate-700 text-slate-300" : "hover:bg-slate-50 text-slate-700")}`}>
                                                        <div className={`w-4 h-4 rounded border flex items-center justify-center ${selected.includes(opt.value) ? "bg-violet-500 border-violet-500" : darkMode ? "border-slate-600" : "border-slate-300"}`}>
                                                            {selected.includes(opt.value) && <Check className="w-3 h-3 text-white" />}
                                                        </div>
                                                        <span className="flex-1 truncate">{opt.label}</span>
                                                        {opt.count !== undefined && opt.count > 0 && (<span className={`text-xs ${darkMode ? "text-slate-500" : "text-slate-400"}`}>{opt.count.toLocaleString()}</span>)}
                                                    </button>
                                                )))}
                                            </div>
                                        </motion.div>
                                    )}
                                </AnimatePresence>
                            </div>
                        );
                    })}
                    {activeFilterCount > 0 && (
                        <>
                            <div className={`w-px h-6 ${darkMode ? "bg-slate-700" : "bg-slate-200"}`} />
                            <button onClick={clearAllFilters} className={`flex items-center gap-1.5 px-3 py-2 rounded-lg text-sm font-medium transition-colors ${darkMode ? "text-red-400 hover:bg-red-500/10" : "text-red-600 hover:bg-red-50"}`}>
                                <X className="w-4 h-4" /> Clear ({activeFilterCount})
                            </button>
                        </>
                    )}
                </div>
                {activeFilterCount > 0 && (
                    <motion.div initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} className={`flex flex-wrap gap-2 mt-3 pt-3 border-t ${darkMode ? "border-slate-700" : "border-slate-200"}`}>
                        {(filters.campaignTypes || []).map((value) => (
                            <span key={`campaignTypes-${value}`} className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium ${darkMode ? "bg-slate-700 text-slate-300" : "bg-slate-100 text-slate-700"}`}>
                                {value}
                                <X className="w-3 h-3 cursor-pointer hover:text-red-500" onClick={() => toggleSelection('campaignTypes', value)} />
                            </span>
                        ))}
                    </motion.div>
                )}
            </div>
        </div>
    );
}

// PeriodComparisonPanel
function PeriodComparisonPanel({ selectedPeriods, onPeriodsChange, isOpen, onToggle }) {
    const { darkMode } = useTheme();
    const { filters } = useFilters();
    const panelRef = useRef(null);
    const [showCustomForm, setShowCustomForm] = useState(false);
    const [customLabel, setCustomLabel] = useState("");
    const [customStartDate, setCustomStartDate] = useState("");
    const [customEndDate, setCustomEndDate] = useState("");

    const { maxDate } = useContext(FilterContext);
    const maxDateStr = useMemo(() => maxDate?.format('YYYY-MM-DD'), [maxDate]);

    useEffect(() => {
        const handleClickOutside = (e) => { if (panelRef.current && !panelRef.current.contains(e.target) && isOpen) onToggle(); };
        if (isOpen) { const t = setTimeout(() => document.addEventListener("mousedown", handleClickOutside), 100); return () => { clearTimeout(t); document.removeEventListener("mousedown", handleClickOutside); }; }
    }, [isOpen, onToggle]);

    const togglePreset = (preset) => {
        const exists = selectedPeriods.find((p) => p.key === preset.key);
        onPeriodsChange(exists ? selectedPeriods.filter((p) => p.key !== preset.key) : [...selectedPeriods, preset]);
    };
    const addCustomPeriod = () => {
        if (!customLabel || !customStartDate || !customEndDate) return;
        onPeriodsChange([...selectedPeriods, { key: `custom_${Date.now()}`, label: customLabel, type: "custom", startDate: customStartDate, endDate: customEndDate }]);
        setCustomLabel(""); setCustomStartDate(""); setCustomEndDate(""); setShowCustomForm(false);
    };
    const removePeriod = (key) => onPeriodsChange(selectedPeriods.filter((p) => p.key !== key));
    const isPresetSelected = (key) => selectedPeriods.some((p) => p.key === key);

    const chipBase = "px-2 py-1 sm:px-3 sm:py-1.5 rounded-full text-xs sm:text-sm font-medium transition-all cursor-pointer border";
    const chipSel = darkMode ? "bg-violet-500/30 border-violet-500/50 text-violet-300" : "bg-violet-100 border-violet-300 text-violet-700";
    const chipUn = darkMode ? "bg-slate-700/50 border-slate-600 text-slate-400 hover:bg-slate-700" : "bg-slate-100 border-slate-200 text-slate-600 hover:bg-slate-200";

    return (
        <div className="relative" ref={panelRef}>
            <button onClick={onToggle} className={`flex items-center gap-1.5 sm:gap-2 px-2.5 sm:px-3 py-1.5 sm:py-2 rounded-lg border transition-all ${isOpen ? (darkMode ? "bg-violet-500/20 border-violet-500/50 text-violet-400" : "bg-violet-50 border-violet-200 text-violet-700") : (darkMode ? "bg-slate-700/50 border-slate-600 text-slate-400 hover:bg-slate-700" : "bg-slate-50 border-slate-200 text-slate-500 hover:bg-slate-100")}`}>
                <Calendar className="w-4 h-4" />
                <span className="text-xs sm:text-sm font-medium">Compare Periods{selectedPeriods.length > 0 && ` (${selectedPeriods.length})`}</span>
                <ChevronDown className={`w-3.5 sm:w-4 h-3.5 sm:h-4 transition-transform ${isOpen ? "rotate-180" : ""}`} />
            </button>
            <AnimatePresence>
                {isOpen && (
                    <motion.div initial={{ opacity: 0, y: -10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -10 }} className={`fixed inset-x-3 bottom-3 sm:absolute sm:inset-auto sm:right-0 sm:bottom-auto sm:mt-2 w-auto sm:w-[90vw] sm:max-w-[400px] rounded-xl border shadow-2xl z-50 max-h-[80vh] overflow-y-auto ${darkMode ? "bg-slate-800 border-slate-700" : "bg-white border-slate-200"}`}>
                        <div className="p-3 sm:p-4">
                            <div className="flex items-center justify-between mb-4">
                                <h4 className={`text-sm font-semibold ${darkMode ? "text-white" : "text-slate-900"}`}>Select Comparison Periods</h4>
                                <div className="flex items-center gap-2">
                                    <span className={`text-xs ${darkMode ? "text-slate-400" : "text-slate-500"}`}>{selectedPeriods.length} selected</span>
                                    <button onClick={onToggle} className={`p-1 rounded-md transition-colors ${darkMode ? "hover:bg-slate-700 text-slate-400" : "hover:bg-slate-100 text-slate-500"}`}><X className="w-4 h-4" /></button>
                                </div>
                            </div>
                            <div className="flex flex-wrap gap-2 mb-4">
                                {PRESET_PERIODS.map((preset) => {
                                    const dr = getPresetDateRange(preset.key, filters);
                                    const dl = dr ? formatDateRangeShort(dr) : "";
                                    return (<button key={preset.key} onClick={() => togglePreset(preset)} className={`${chipBase} ${isPresetSelected(preset.key) ? chipSel : chipUn}`}>
                                        {isPresetSelected(preset.key) && <Check className="w-3 h-3 inline mr-1" />}
                                        <span>{preset.label}</span>
                                        {dl && <span className={`ml-1 text-xs ${darkMode ? "text-slate-400" : "text-slate-500"}`}>({dl})</span>}
                                    </button>);
                                })}
                            </div>
                            <div className={`border-t my-4 ${darkMode ? "border-slate-700" : "border-slate-200"}`} />
                            <div>
                                <div className="flex items-center justify-between mb-3">
                                    <span className={`text-xs font-medium uppercase tracking-wider ${darkMode ? "text-slate-400" : "text-slate-500"}`}>Custom Periods</span>
                                    <button onClick={() => setShowCustomForm(!showCustomForm)} className={`flex items-center gap-1 text-xs font-medium ${darkMode ? "text-violet-400 hover:text-violet-300" : "text-violet-600 hover:text-violet-700"}`}><Plus className="w-3 h-3" /> Add Custom</button>
                                </div>
                                <div className="space-y-2 mb-3">
                                    {selectedPeriods.filter((p) => p.type === "custom").map((period) => (
                                        <div key={period.key} className={`flex items-center justify-between px-2 sm:px-3 py-2 rounded-lg ${darkMode ? "bg-slate-700/50" : "bg-slate-50"}`}>
                                            <div className="min-w-0 flex-1">
                                                <span className={`text-xs sm:text-sm font-medium ${darkMode ? "text-white" : "text-slate-900"}`}>{period.label}</span>
                                                <span className={`text-[10px] sm:text-xs ml-1 sm:ml-2 ${darkMode ? "text-slate-400" : "text-slate-500"}`}>{period.startDate} → {period.endDate}</span>
                                            </div>
                                            <button onClick={() => removePeriod(period.key)} className="text-red-500 hover:text-red-600 p-1"><X className="w-4 h-4" /></button>
                                        </div>
                                    ))}
                                    {selectedPeriods.filter((p) => p.type === "custom").length === 0 && !showCustomForm && (<p className={`text-xs italic ${darkMode ? "text-slate-500" : "text-slate-400"}`}>No custom periods added</p>)}
                                </div>
                                <AnimatePresence>
                                    {showCustomForm && (
                                        <motion.div initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} exit={{ opacity: 0, height: 0 }} className={`p-3 rounded-lg border ${darkMode ? "bg-slate-700/30 border-slate-600" : "bg-slate-50 border-slate-200"}`}>
                                            <div className="space-y-3">
                                                <div>
                                                    <label className={`text-xs font-medium ${darkMode ? "text-slate-400" : "text-slate-600"}`}>Period Name</label>
                                                    <input type="text" value={customLabel} onChange={(e) => setCustomLabel(e.target.value)} placeholder="e.g., Diwali Sale" className={`w-full mt-1 px-3 py-2 rounded-lg border text-sm ${darkMode ? "bg-slate-800 border-slate-600 text-white placeholder-slate-500" : "bg-white border-slate-200 text-slate-900 placeholder-slate-400"}`} />
                                                </div>
                                                <div className="flex flex-col sm:flex-row gap-2 sm:gap-3">
                                                    <div className="flex-1">
                                                        <label className={`text-[10px] sm:text-xs font-medium ${darkMode ? "text-slate-400" : "text-slate-600"}`}>Start Date</label>
                                                        <input type="date" value={customStartDate} onChange={(e) => setCustomStartDate(e.target.value)} max={maxDateStr} className={`w-full mt-1 px-2 sm:px-3 py-1.5 sm:py-2 rounded-lg border text-xs sm:text-sm ${darkMode ? "bg-slate-800 border-slate-600 text-white" : "bg-white border-slate-200 text-slate-900"}`} />
                                                    </div>
                                                    <div className="flex-1">
                                                        <label className={`text-[10px] sm:text-xs font-medium ${darkMode ? "text-slate-400" : "text-slate-600"}`}>End Date</label>
                                                        <input type="date" value={customEndDate} onChange={(e) => setCustomEndDate(e.target.value)} max={maxDateStr} className={`w-full mt-1 px-2 sm:px-3 py-1.5 sm:py-2 rounded-lg border text-xs sm:text-sm ${darkMode ? "bg-slate-800 border-slate-600 text-white" : "bg-white border-slate-200 text-slate-900"}`} />
                                                    </div>
                                                </div>
                                                <div className="flex justify-end gap-2">
                                                    <button onClick={() => setShowCustomForm(false)} className={`px-3 py-1.5 rounded-lg text-sm ${darkMode ? "text-slate-400 hover:bg-slate-700" : "text-slate-500 hover:bg-slate-100"}`}>Cancel</button>
                                                    <button onClick={addCustomPeriod} disabled={!customLabel || !customStartDate || !customEndDate} className="px-3 py-1.5 rounded-lg text-sm font-medium bg-violet-500 text-white hover:bg-violet-600 disabled:opacity-50 disabled:cursor-not-allowed">Add Period</button>
                                                </div>
                                            </div>
                                        </motion.div>
                                    )}
                                </AnimatePresence>
                            </div>
                            <div className={`border-t mt-4 pt-4 flex justify-end ${darkMode ? "border-slate-700" : "border-slate-200"}`}>
                                <button onClick={onToggle} className="px-4 py-2 rounded-lg text-sm font-medium bg-violet-500 text-white hover:bg-violet-600 transition-colors">Apply</button>
                            </div>
                        </div>
                    </motion.div>
                )}
            </AnimatePresence>
        </div>
    );
}

// Demo data
function isDemoMode() { return typeof window !== "undefined" && new URLSearchParams(window.location.search).get("demo") === "1"; }
function getKwalityWallsSample(groupBy) {
    const mkRow = (tag, imp, clk, spends, orders, sales, spendShare) => {
        const atc = Math.round(clk * 0.12);
        return {
            tag, impressions: imp, clicks: clk, atc,
            ctr: clk > 0 && imp > 0 ? (clk / imp) * 100 : 0,
            spend_percent_share: spendShare, spends,
            cpc: clk > 0 ? spends / clk : 0,
            orders, cvr: clk > 0 ? (orders / clk) * 100 : 0,
            sales,
            aov: orders > 0 ? sales / orders : 0
        };
    };
    let data = [];
    if (groupBy === "category") { data = [mkRow("Ice Creams", 8923000, 108120, 3112000, 24110, 13645000, 50.8), mkRow("Frozen Desserts", 5214000, 61340, 1675000, 13280, 7423000, 27.4), mkRow("Kulfi", 4319000, 44860, 1335450, 10820, 5731000, 21.8)]; }
    else if (groupBy === "brand") { data = [mkRow("Kwality Wall's", 10432000, 132800, 3724000, 29240, 16456000, 60.8), mkRow("Cornetto", 4121000, 50320, 1319000, 10450, 6084000, 21.5), mkRow("Magnum", 2734000, 31200, 1070450, 8520, 4159000, 17.7)]; }
    else if (groupBy === "sku") { data = [mkRow("Cornetto Chocolate Cone 120 ml", 3821000, 46820, 1218000, 9640, 5542000, 19.9), mkRow("Magnum Classic 80 ml", 2434000, 27800, 972000, 7610, 3745000, 15.9), mkRow("Kwality Wall's Feast Chocolate Bar 65 ml", 2215000, 25140, 861000, 6840, 3129000, 14.1), mkRow("Kwality Wall's Paddle Pop 70 ml", 1762000, 19400, 612450, 5340, 2484000, 10.0), mkRow("Kwality Wall's Cassatta Slice 100 ml", 1629000, 17160, 545000, 4860, 2158000, 8.9)]; }
    else { data = [mkRow("Ice Creams", 8923000, 108120, 3112000, 24110, 13645000, 50.8), mkRow("Frozen Desserts", 5214000, 61340, 1675000, 13280, 7423000, 27.4), mkRow("Kulfi", 4319000, 44860, 1335450, 10820, 5731000, 21.8)]; }
    const totals = data.reduce((acc, r) => { acc.impressions += r.impressions; acc.clicks += r.clicks; acc.atc += (r.atc || 0); acc.spends += r.spends; acc.orders += r.orders; acc.sales += r.sales; return acc; }, { impressions: 0, clicks: 0, atc: 0, ctr: 0, spend_percent_share: 100, spends: 0, cpc: 0, orders: 0, cvr: 0, sales: 0, aov: 0 });
    totals.ctr = totals.impressions > 0 ? (totals.clicks / totals.impressions) * 100 : 0;
    totals.cpc = totals.clicks > 0 ? totals.spends / totals.clicks : 0;
    totals.cvr = totals.clicks > 0 ? (totals.orders / totals.clicks) * 100 : 0;
    totals.aov = totals.orders > 0 ? (totals.sales / totals.orders) : 0;
    const scale = (rows, factor) => rows.map((r) => ({ 
        ...r, 
        impressions: Math.max(0, Math.round(r.impressions * factor)), 
        clicks: Math.max(0, Math.round(r.clicks * factor)), 
        atc: Math.max(0, Math.round((r.atc || 0) * factor)),
        spends: Math.max(0, Math.round(r.spends * factor)), 
        sales: Math.max(0, Math.round(r.sales * factor)), 
        orders: Math.max(0, Math.round(r.orders * factor))
    }));
    return { data, totals, untagged: { count: 0, percent: 0 }, period_comparison: { last_week: scale(data, 0.22), mtd: scale(data, 0.65), last_3_months: scale(data, 1.0) } };
}

function formatPercent(value) { if (value === null || value === undefined || isNaN(value)) return "—"; return `${value.toFixed(2)}%`; }

// Main Component
export function AggregatedViewTable() {
    const { darkMode } = useTheme();
    const { filters } = useFilters();
    const { channels, selectedChannel } = useContext(FilterContext);
    const [groupBy, setGroupBy] = useState("category");



    const [showDropdown, setShowDropdown] = useState(false);
    const categoryDropdownRef = useRef(null);

    useEffect(() => {
        const handleClickOutside = (e) => {
            if (categoryDropdownRef.current && !categoryDropdownRef.current.contains(e.target) && showDropdown) {
                setShowDropdown(false);
            }
        };
        if (showDropdown) {
            const t = setTimeout(() => document.addEventListener("mousedown", handleClickOutside), 100);
            return () => {
                clearTimeout(t);
                document.removeEventListener("mousedown", handleClickOutside);
            };
        }
    }, [showDropdown]);

    const [data, setData] = useState([]);
    const [totals, setTotals] = useState(null);
    const [untagged, setUntagged] = useState(null);
    const [loading, setLoading] = useState(true);
    const [currentPage, setCurrentPage] = useState(1);
    const [pageSize, setPageSize] = useState(5);
    const [comparePeriods, setComparePeriods] = useState(false);
    const [expandedRows, setExpandedRows] = useState(new Set());
    const [periodComparison, setPeriodComparison] = useState(null);
    const [useImpressionsConversion, setUseImpressionsConversion] = useState(false);
    const [isPeriodPanelOpen, setIsPeriodPanelOpen] = useState(false);
    const [pmPlatforms, setPmPlatforms] = useState([]);
    const [localPlatformFilter, setLocalPlatformFilter] = useState([]);
    const [showPlatformDropdown, setShowPlatformDropdown] = useState(false);
    const platformDropdownRef = useRef(null);

    useEffect(() => {
        const handleClickOutside = (e) => {
            if (platformDropdownRef.current && !platformDropdownRef.current.contains(e.target) && showPlatformDropdown) {
                setShowPlatformDropdown(false);
            }
        };
        if (showPlatformDropdown) {
            const t = setTimeout(() => document.addEventListener("mousedown", handleClickOutside), 100);
            return () => {
                clearTimeout(t);
                document.removeEventListener("mousedown", handleClickOutside);
            };
        }
    }, [showPlatformDropdown]);

    useEffect(() => {
        const fetchPmPlatforms = async () => {
            const res = await authGet('/api/watchtower/pm-platforms');
            if (res.success && res.data && res.data.length > 0) {
                const validPlatforms = res.data.filter(p => p !== "All");
                setPmPlatforms(validPlatforms);
                // Set default to first valid platform
                setLocalPlatformFilter([...validPlatforms]);
            }
        };
        fetchPmPlatforms();
    }, []);

    const togglePlatform = (platformName) => {
        setLocalPlatformFilter((prev) => {
            const current = Array.isArray(prev) ? prev : (prev && prev !== "All" ? [prev] : []);
            let next;
            if (current.includes(platformName)) {
                next = current.filter((p) => p !== platformName);
            } else {
                next = [...current, platformName];
            }
            setCurrentPage(1);
            return next;
        });
    };

    const isAllPlatformsSelected = pmPlatforms.length > 0 && Array.isArray(localPlatformFilter) && localPlatformFilter.length === pmPlatforms.length;

    const toggleSelectAllPlatforms = () => {
        if (isAllPlatformsSelected) {
            setLocalPlatformFilter([]);
        } else {
            setLocalPlatformFilter([...pmPlatforms]);
        }
        setCurrentPage(1);
    };

    const platformButtonLabel = useMemo(() => {
        if (!pmPlatforms || pmPlatforms.length === 0) return "Platform";
        const selected = Array.isArray(localPlatformFilter) ? localPlatformFilter : (localPlatformFilter && localPlatformFilter !== "All" ? [localPlatformFilter] : []);
        if (selected.length === 0 || selected.length === pmPlatforms.length) {
            return "All Platforms";
        }
        if (selected.length === 1) {
            return selected[0];
        }
        if (selected.length === 2) {
            return `${selected[0]}, ${selected[1]}`;
        }
        return `${selected[0]} + ${selected.length - 1} more`;
    }, [localPlatformFilter, pmPlatforms]);

    const [selectedPeriods, setSelectedPeriods] = useState([
        { key: "previous_period", label: "Prev Period", type: "preset" },
        { key: "last_week", label: "Last Week", type: "preset" },
        { key: "mtd", label: "MTD", type: "preset" },
        { key: "last_3_months", label: "Last 3M", type: "preset" },
    ]);
    const [activeComparePeriodKey, setActiveComparePeriodKey] = useState("previous_period");
    const [showCompareSelectDropdown, setShowCompareSelectDropdown] = useState(false);
    const compareSelectDropdownRef = useRef(null);

    useEffect(() => {
        const handleClickOutside = (e) => {
            if (compareSelectDropdownRef.current && !compareSelectDropdownRef.current.contains(e.target) && showCompareSelectDropdown) {
                setShowCompareSelectDropdown(false);
            }
        };
        if (showCompareSelectDropdown) {
            const t = setTimeout(() => document.addEventListener("mousedown", handleClickOutside), 100);
            return () => {
                clearTimeout(t);
                document.removeEventListener("mousedown", handleClickOutside);
            };
        }
    }, [showCompareSelectDropdown]);

    const activeComparePeriod = useMemo(() => {
        if (!selectedPeriods || selectedPeriods.length === 0) return null;
        const found = selectedPeriods.find((p) => p.key === activeComparePeriodKey);
        return found || selectedPeriods[0];
    }, [selectedPeriods, activeComparePeriodKey]);

    const fetchIdRef = useRef(0);
    // slicerFilters removed — filter panel hidden

    useEffect(() => { if (selectedPeriods.length > 0 && !comparePeriods) setComparePeriods(true); else if (selectedPeriods.length === 0 && comparePeriods) setComparePeriods(false); }, [selectedPeriods.length]);

    const currentDimension = GROUP_DIMENSIONS.find((d) => d.value === groupBy) || GROUP_DIMENSIONS[0];
    const totalPages = Math.ceil(data.length / pageSize);
    const paginatedData = data.slice((currentPage - 1) * pageSize, currentPage * pageSize);

    useEffect(() => { if (!comparePeriods) setExpandedRows(new Set()); }, [comparePeriods]);
    const handlePageSizeChange = (newSize) => { setPageSize(newSize); setCurrentPage(1); };
    const toggleRowExpand = (tag) => { const n = new Set(expandedRows); n.has(tag) ? n.delete(tag) : n.add(tag); setExpandedRows(n); };

    const [apiError, setApiError] = useState(null);

    const fetchData = useCallback(async () => {
        const currentFetchId = ++fetchIdRef.current;
        setLoading(true);
        setApiError(null);
        try {
            const accountId = sessionStorage.getItem("selectedAccountId") || "";
            const companyId = sessionStorage.getItem("selectedCompanyId") || sessionStorage.getItem("company_id") || filters.companyId || "";
            const params = new URLSearchParams();
            if (accountId) params.set("platform_account_id", accountId);
            if (companyId) params.set("company_id", companyId);

            if (Array.isArray(localPlatformFilter)) {
                if (localPlatformFilter.length > 0 && localPlatformFilter.length < pmPlatforms.length) {
                    const joined = localPlatformFilter.join(",");
                    params.set("platform", joined);
                    params.set("platform_uuid", joined);
                } else if (localPlatformFilter.length === pmPlatforms.length || localPlatformFilter.length === 0) {
                    params.set("platform", "All");
                    params.set("platform_uuid", "All");
                }
            } else if (localPlatformFilter && localPlatformFilter !== "All") {
                params.set("platform", localPlatformFilter);
                params.set("platform_uuid", localPlatformFilter);
            } else if (filters.platform?.length > 0 && !filters.platform.includes("all") && !filters.platform.includes("All")) {
                params.set("platform_uuid", filters.platform.join(","));
            }
            
            // Ensure we follow the global channel filter from FilterContext
            if (selectedChannel && selectedChannel !== "All") {
                const ch = Array.isArray(selectedChannel) ? selectedChannel.join(",") : selectedChannel;
                params.set("channel", ch);
            } else {
                params.delete("channel");
            }
            
            if (filters.category?.length > 0 && !filters.category.includes("All")) params.set("category", filters.category.join(","));
            if (filters.brand && filters.brand !== "All") params.set("brand", Array.isArray(filters.brand) ? filters.brand.join(",") : filters.brand);
            if (filters.subBrand && filters.subBrand !== "All") params.set("subBrand", Array.isArray(filters.subBrand) ? filters.subBrand.join(",") : filters.subBrand);
            if (filters.location?.length > 0 && !filters.location.includes("All")) params.set("location", filters.location.join(","));

            // Pass the global context dates if they exist
            if (filters.dateStart) params.set("startDate", filters.dateStart);
            if (filters.dateEnd) params.set("endDate", filters.dateEnd);
            if (filters.compareStartDate) params.set("compareStartDate", filters.compareStartDate);
            if (filters.compareEndDate) params.set("compareEndDate", filters.compareEndDate);

            params.set("group_by", groupBy);
            // Pass selected period keys so backend can compute comparison data
            if (selectedPeriods.length > 0) {
                const periodParams = selectedPeriods.map(p => {
                    if ((p.key === 'previous_period' || p.key === 'prev_period') && filters.compareStartDate && filters.compareEndDate) {
                        return `previous_period:${filters.compareStartDate}:${filters.compareEndDate}`;
                    }
                    if (p.type === 'custom' && p.startDate && p.endDate) {
                        return `${p.key}:${p.startDate}:${p.endDate}`;
                    }
                    return p.key;
                });
                params.set("compare_periods", periodParams.join(","));
            }
            const res = await authGet(`/api/watchtower/performance-breakdown?${params.toString()}`);

            // Race condition check
            if (currentFetchId !== fetchIdRef.current) return;

            const result = res.data;
            if (res.success && result?.success && result.data?.length > 0) {
                const useImpConv = Boolean(result.useImpressionsConversion);
                setUseImpressionsConversion(useImpConv);
                setData(result.data);

                // Dynamically calculate totals strictly based on the fetched row data
                const calcTotals = result.data.reduce((acc, row) => {
                    acc.impressions += (parseFloat(row.impressions) || 0);
                    acc.clicks += (parseFloat(row.clicks) || 0);
                    acc.atc += (parseFloat(row.atc) || 0);
                    acc.spends += (parseFloat(row.spends) || 0);
                    acc.orders += (parseFloat(row.orders) || 0);
                    acc.sales += (parseFloat(row.sales) || 0);
                    return acc;
                }, { impressions: 0, clicks: 0, atc: 0, spends: 0, orders: 0, sales: 0 });

                const totalClicks = calcTotals.clicks + calcTotals.atc;

                calcTotals.ctr = calcTotals.impressions > 0 ? (totalClicks / calcTotals.impressions) * 100 : 0;
                calcTotals.cpc = totalClicks > 0 ? (calcTotals.spends / totalClicks) : 0;
                calcTotals.cvr = useImpConv
                    ? (calcTotals.impressions > 0 ? (calcTotals.orders / calcTotals.impressions) * 100 : 0)
                    : (totalClicks > 0 ? (calcTotals.orders / totalClicks) * 100 : 0);
                calcTotals.aov = calcTotals.orders > 0 ? (calcTotals.sales / calcTotals.orders) : 0;

                setTotals(calcTotals);
                setUntagged(result.untagged || null);
                setPeriodComparison(result.period_comparison || null);
            } else {
                // No data returned — show empty state gracefully instead of erroring
                setUseImpressionsConversion(false);
                setData([]);
                setTotals(null);
                setUntagged(null);
                setPeriodComparison(null);
            }
        } catch (e) {
            if (currentFetchId === fetchIdRef.current) {
                console.error("Failed to fetch performance breakdown:", e);
                setApiError(e.message || "Failed to load Performance Breakdown data");
            }
        } finally {
            if (currentFetchId === fetchIdRef.current) {
                setLoading(false);
            }
        }
    }, [groupBy, filters, selectedPeriods, selectedChannel, localPlatformFilter]);
    // DO NOT ADD fetchOptions or objects to dependencies that change on render

    useEffect(() => {
        fetchData();
    }, [fetchData]);

    useEffect(() => {
        try {
            window.__performanceBreakdownData = {
                totals,
                data,
                loading,
                startDate: filters.dateStart,
                endDate: filters.dateEnd
            };
        } catch (_) {}
    }, [totals, data, loading, filters.dateStart, filters.dateEnd]);

    const isQuickcommPlatform = (platformName, channelName) => {
        const c = String(channelName || '').toLowerCase();
        if (c === 'quickcomm' || c === 'qcommerce' || c === 'quick commerce' || c.includes('quick')) return true;
        if (c === 'ecommerce' || c === 'ecom' || c.includes('ecom')) return false;
        const list = Array.isArray(platformName) ? platformName : (platformName ? [platformName] : []);
        if (list.length === 0 || list.includes('All') || list.includes('all')) return false;
        return list.every(item => {
            const p = String(item || '').toLowerCase();
            return (
                p.includes('zepto') ||
                p.includes('blinkit') ||
                p.includes('instamart') ||
                p.includes('swiggy') ||
                p.includes('dunzo') ||
                p.includes('bbnow') ||
                p.includes('quick')
            );
        });
    };

    const isEcommercePlatform = (platformName, channelName) => {
        const c = String(channelName || '').toLowerCase();
        if (c === 'ecommerce' || c === 'ecom' || c.includes('ecom')) return true;
        if (c === 'quickcomm' || c === 'qcommerce' || c === 'quick commerce' || c.includes('quick')) return false;
        const list = Array.isArray(platformName) ? platformName : (platformName ? [platformName] : []);
        if (list.length === 0 || list.includes('All') || list.includes('all')) return false;
        return list.every(item => {
            const p = String(item || '').toLowerCase();
            return (
                p.includes('amazon') ||
                p.includes('flipkart') ||
                p.includes('myntra') ||
                p.includes('nykaa') ||
                p.includes('jiomart') ||
                p.includes('ecom')
            );
        });
    };

    const isQuick = isQuickcommPlatform(localPlatformFilter, selectedChannel);
    const isEcom = isEcommercePlatform(localPlatformFilter, selectedChannel);

    let showClicks = true;
    let showAtc = true;

    if (isQuick) {
        showClicks = false;
        showAtc = true;
    } else if (isEcom) {
        showClicks = true;
        showAtc = false;
    } else if (totals) {
        if (totals.clicks > 0 && (totals.atc === 0 || !totals.atc)) {
            showClicks = true;
            showAtc = false;
        } else if (totals.atc > 0 && (totals.clicks === 0 || !totals.clicks)) {
            showClicks = false;
            showAtc = true;
        }
    }

    const tableHeaders = ["Impressions"];
    if (showClicks) tableHeaders.push("Clicks");
    if (showAtc) tableHeaders.push("ATC");
    tableHeaders.push("CTR", "% Spends", "Spends", "CPC", "Orders", "AOV", "CVR", "Ad Sales");

    const totalCols = tableHeaders.length + 1;

    const isPidilite = isPidiliteAccount();
    const formatNumber = (num) => { if (num === null || num === undefined) return "—"; if (num >= 10000000) return `${(num / 10000000).toFixed(2)} Cr`; if (num >= 100000) return `${(num / 100000).toFixed(2)} Lac`; if (num >= 1000) return `${(num / 1000).toFixed(1)} K`; return num.toLocaleString("en-IN"); };
    const formatCurrency = (num) => (num === null || num === undefined ? "—" : `₹${formatNumber(num)}`);
    const formatSpendOrSalesCurrency = (num) => {
        if (num === null || num === undefined || isNaN(num)) return "—";
        return isPidilite ? formatCurrencyInLacs(num, { prefix: "₹" }) : formatCurrency(num);
    };
    const getPeriodData = (tag, periodKey) => {
        if (!periodComparison || !periodComparison[periodKey]) return null;
        const clean = String(tag || '').trim().toLowerCase();
        return periodComparison[periodKey].find((d) => String(d.tag || '').trim().toLowerCase() === clean) || null;
    };

    const calculateDelta = (currentVal, compareVal) => {
        if (currentVal === null || currentVal === undefined || compareVal === null || compareVal === undefined) return null;
        const cur = parseFloat(currentVal);
        const prev = parseFloat(compareVal);
        if (isNaN(cur) || isNaN(prev)) return null;
        if (prev === 0) {
            if (cur === 0) return 0;
            return 100;
        }
        return ((cur - prev) / Math.abs(prev)) * 100;
    };

    const renderDelta = (delta, isInverse = false) => {
        if (delta === null || delta === undefined || isNaN(delta)) {
            return <span className={`text-[10px] leading-tight ${darkMode ? "text-slate-500" : "text-slate-400"}`}>—</span>;
        }
        const isZero = Math.abs(delta) < 0.05;
        const isGood = isInverse ? delta < 0 : delta > 0;
        const isBad = isInverse ? delta > 0 : delta < 0;

        let colorClass = darkMode ? "text-slate-400" : "text-slate-500";
        if (!isZero) {
            if (isGood) {
                colorClass = darkMode ? "text-emerald-400" : "text-emerald-600";
            } else if (isBad) {
                colorClass = darkMode ? "text-rose-400" : "text-rose-600";
            }
        }

        const Icon = delta > 0.05 ? ArrowUp : delta < -0.05 ? ArrowDown : null;
        const sign = delta > 0 ? "+" : "";

        return (
            <span className={`inline-flex items-center gap-0.5 text-[10px] sm:text-[11px] font-semibold leading-tight mt-0.5 ${colorClass}`}>
                {Icon && <Icon className="w-2.5 h-2.5 flex-shrink-0 stroke-[2.5]" />}
                {sign}{delta.toFixed(1)}%
            </span>
        );
    };

    const activeCompareTotals = useMemo(() => {
        if (!activeComparePeriod || !periodComparison || !periodComparison[activeComparePeriod.key]) {
            return null;
        }
        const list = periodComparison[activeComparePeriod.key];
        if (!Array.isArray(list) || list.length === 0) return null;

        const acc = list.reduce((a, row) => {
            a.impressions += (parseFloat(row.impressions) || 0);
            a.clicks += (parseFloat(row.clicks) || 0);
            a.atc += (parseFloat(row.atc) || 0);
            a.spends += (parseFloat(row.spends) || 0);
            a.orders += (parseFloat(row.orders) || 0);
            a.sales += (parseFloat(row.sales) || 0);
            return a;
        }, { impressions: 0, clicks: 0, atc: 0, spends: 0, orders: 0, sales: 0 });

        const totalClicks = acc.clicks + acc.atc;
        acc.ctr = acc.impressions > 0 ? (totalClicks / acc.impressions) * 100 : 0;
        acc.cpc = totalClicks > 0 ? (acc.spends / totalClicks) : 0;
        acc.cvr = useImpressionsConversion
            ? (acc.impressions > 0 ? (acc.orders / acc.impressions) * 100 : 0)
            : (totalClicks > 0 ? (acc.orders / totalClicks) * 100 : 0);
        acc.aov = acc.orders > 0 ? (acc.sales / acc.orders) : 0;
        acc.spend_percent_share = 100;
        return acc;
    }, [activeComparePeriod, periodComparison, useImpressionsConversion]);

    const totalsDeltas = useMemo(() => {
        if (!totals || !activeCompareTotals) return null;
        return {
            impressions: calculateDelta(totals.impressions, activeCompareTotals.impressions),
            clicks: calculateDelta(totals.clicks, activeCompareTotals.clicks),
            atc: calculateDelta(totals.atc, activeCompareTotals.atc),
            ctr: calculateDelta(totals.ctr, activeCompareTotals.ctr),
            spend_percent_share: 0,
            spends: calculateDelta(totals.spends, activeCompareTotals.spends),
            cpc: calculateDelta(totals.cpc, activeCompareTotals.cpc),
            orders: calculateDelta(totals.orders, activeCompareTotals.orders),
            aov: calculateDelta(totals.aov, activeCompareTotals.aov),
            cvr: calculateDelta(totals.cvr, activeCompareTotals.cvr),
            sales: calculateDelta(totals.sales, activeCompareTotals.sales),
        };
    }, [totals, activeCompareTotals]);

    const thCls = (dm) => `px-2 py-3 text-right text-xs font-semibold uppercase tracking-wider ${dm ? "text-slate-400" : "text-slate-500"}`;

    return (
        <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} className={`rounded-2xl border overflow-hidden ${darkMode ? "bg-gradient-to-br from-slate-800 via-slate-800 to-slate-900 border-slate-700" : "bg-white border-slate-200 shadow-xl shadow-slate-200/50"}`}>
            {/* MultiSlicerBar removed per request — filters hidden */}
            {/* Header */}
            <div className={`px-3 py-3 sm:p-5 border-b ${darkMode ? "border-slate-700" : "border-slate-100"}`}>
                <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
                    <div className="flex items-center gap-3">
                        <div className={`p-2.5 rounded-xl ${darkMode ? "bg-gradient-to-br from-violet-500/20 to-purple-500/20" : "bg-gradient-to-br from-violet-50 to-purple-50"}`}>
                            <Layers className={`w-5 h-5 ${darkMode ? "text-violet-400" : "text-violet-600"}`} />
                        </div>
                        <div>
                            <h3 className={`text-base sm:text-lg font-semibold ${darkMode ? "text-white" : "text-slate-900"}`}>Performance Breakdown</h3>
                            <p className={`text-xs sm:text-sm ${darkMode ? "text-slate-400" : "text-slate-500"}`}>Analyze by dimensions{activeComparePeriod ? ` • vs ${activeComparePeriod.label} delta` : ""}</p>
                        </div>
                    </div>
                    <div className="flex items-center gap-2 sm:gap-3 flex-wrap">


                        {/* PM Platform Multi-Select Filter */}
                        <div className="relative" ref={platformDropdownRef}>
                            <button
                                onClick={() => {
                                    setShowPlatformDropdown(!showPlatformDropdown);
                                    if (!showPlatformDropdown) {
                                        setShowDropdown(false);
                                        setIsPeriodPanelOpen(false);
                                    }
                                }}
                                className={`flex items-center gap-2 px-3 sm:px-4 py-2 rounded-xl border text-sm font-medium transition-all cursor-pointer ${
                                    showPlatformDropdown
                                        ? darkMode
                                            ? "bg-violet-500/20 border-violet-500/50 text-violet-400"
                                            : "bg-violet-50 border-violet-300 text-violet-700"
                                        : darkMode
                                            ? "bg-slate-700/50 border-slate-600 hover:bg-slate-700 text-white"
                                            : "bg-slate-50 border-slate-200 hover:bg-slate-100 text-slate-900"
                                }`}
                            >
                                <span className="capitalize">{platformButtonLabel}</span>
                                <ChevronDown className={`w-4 h-4 text-slate-400 transition-transform ${showPlatformDropdown ? "rotate-180" : ""}`} />
                            </button>

                            <AnimatePresence>
                                {showPlatformDropdown && (
                                    <motion.div
                                        initial={{ opacity: 0, y: -10, scale: 0.95 }}
                                        animate={{ opacity: 1, y: 0, scale: 1 }}
                                        exit={{ opacity: 0, y: -10, scale: 0.95 }}
                                        className={`absolute left-0 mt-2 min-w-[200px] max-w-[260px] max-h-[320px] overflow-y-auto rounded-xl border shadow-xl z-50 ${
                                            darkMode ? "bg-slate-800 border-slate-700" : "bg-white border-slate-200"
                                        }`}
                                    >
                                        <div className="p-2 space-y-1">
                                            {/* Select All Option */}
                                            <button
                                                onClick={toggleSelectAllPlatforms}
                                                className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-left text-sm font-medium transition-colors ${
                                                    isAllPlatformsSelected
                                                        ? darkMode
                                                            ? "bg-violet-500/20 text-violet-300"
                                                            : "bg-violet-50 text-violet-700"
                                                        : darkMode
                                                            ? "hover:bg-slate-700 text-slate-300"
                                                            : "hover:bg-slate-50 text-slate-700"
                                                }`}
                                            >
                                                <div
                                                    className={`w-4 h-4 rounded border flex items-center justify-center transition-colors ${
                                                        isAllPlatformsSelected
                                                            ? "bg-violet-600 border-violet-600"
                                                            : darkMode
                                                                ? "border-slate-500"
                                                                : "border-slate-300"
                                                    }`}
                                                >
                                                    {isAllPlatformsSelected && <Check className="w-3 h-3 text-white" />}
                                                </div>
                                                <span className="flex-1">Select All</span>
                                                <span className={`text-xs ${darkMode ? "text-slate-400" : "text-slate-500"}`}>
                                                    ({pmPlatforms.length})
                                                </span>
                                            </button>

                                            <div className={`h-px my-1 ${darkMode ? "bg-slate-700" : "bg-slate-100"}`} />

                                            {/* Platform Items */}
                                            {pmPlatforms.map((p) => {
                                                const isSelected = localPlatformFilter.includes(p);
                                                return (
                                                    <button
                                                        key={p}
                                                        onClick={() => togglePlatform(p)}
                                                        className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-left text-sm transition-colors ${
                                                            isSelected
                                                                ? darkMode
                                                                    ? "bg-violet-500/20 text-violet-300 font-medium"
                                                                    : "bg-violet-50 text-violet-700 font-medium"
                                                                : darkMode
                                                                    ? "hover:bg-slate-700 text-slate-300"
                                                                    : "hover:bg-slate-50 text-slate-700"
                                                        }`}
                                                    >
                                                        <div
                                                            className={`w-4 h-4 rounded border flex items-center justify-center transition-colors ${
                                                                isSelected
                                                                    ? "bg-violet-600 border-violet-600"
                                                                    : darkMode
                                                                        ? "border-slate-500"
                                                                        : "border-slate-300"
                                                            }`}
                                                        >
                                                            {isSelected && <Check className="w-3 h-3 text-white" />}
                                                        </div>
                                                        <span className="flex-1 capitalize truncate">{p}</span>
                                                    </button>
                                                );
                                            })}
                                        </div>
                                    </motion.div>
                                )}
                            </AnimatePresence>
                        </div>

                        <PeriodComparisonPanel selectedPeriods={selectedPeriods} onPeriodsChange={setSelectedPeriods} isOpen={isPeriodPanelOpen} onToggle={() => { setIsPeriodPanelOpen(!isPeriodPanelOpen); if (!isPeriodPanelOpen) { setShowDropdown(false); setShowPlatformDropdown(false); setShowCompareSelectDropdown(false); } }} />
                        {selectedPeriods && selectedPeriods.length > 0 && (
                            <div className="relative" ref={compareSelectDropdownRef}>
                                <button
                                    onClick={() => {
                                        setShowCompareSelectDropdown(!showCompareSelectDropdown);
                                        if (!showCompareSelectDropdown) {
                                            setShowDropdown(false);
                                            setShowPlatformDropdown(false);
                                            setIsPeriodPanelOpen(false);
                                        }
                                    }}
                                    title="Comparison baseline for % change deltas"
                                    className={`flex items-center gap-1.5 px-3 py-2 rounded-xl border text-xs sm:text-sm font-medium transition-all cursor-pointer ${
                                        showCompareSelectDropdown
                                            ? darkMode
                                                ? "bg-violet-500/20 border-violet-500/50 text-violet-300"
                                                : "bg-violet-50 border-violet-300 text-violet-700"
                                            : darkMode
                                                ? "bg-slate-700/50 border-slate-600 hover:bg-slate-700 text-slate-200"
                                                : "bg-slate-50 border-slate-200 hover:bg-slate-100 text-slate-700"
                                    }`}
                                >
                                    <span className="text-slate-400 font-normal">vs</span>
                                    <span className="font-semibold">{activeComparePeriod?.label || "Period"}</span>
                                    {selectedPeriods.length > 1 && (
                                        <ChevronDown className={`w-3.5 h-3.5 text-slate-400 transition-transform ${showCompareSelectDropdown ? "rotate-180" : ""}`} />
                                    )}
                                </button>

                                {selectedPeriods.length > 1 && (
                                    <AnimatePresence>
                                        {showCompareSelectDropdown && (
                                            <motion.div
                                                initial={{ opacity: 0, y: -10, scale: 0.95 }}
                                                animate={{ opacity: 1, y: 0, scale: 1 }}
                                                exit={{ opacity: 0, y: -10, scale: 0.95 }}
                                                className={`absolute left-0 mt-2 min-w-[160px] rounded-xl border shadow-xl z-50 p-1.5 ${
                                                    darkMode ? "bg-slate-800 border-slate-700" : "bg-white border-slate-200"
                                                }`}
                                            >
                                                <div className={`px-2 py-1 text-[10px] font-semibold uppercase tracking-wider ${darkMode ? "text-slate-400" : "text-slate-500"}`}>
                                                    Delta Compared To
                                                </div>
                                                {selectedPeriods.map((p) => {
                                                    const isCurrent = activeComparePeriod?.key === p.key;
                                                    return (
                                                        <button
                                                            key={p.key}
                                                            onClick={() => {
                                                                setActiveComparePeriodKey(p.key);
                                                                setShowCompareSelectDropdown(false);
                                                            }}
                                                            className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-left text-xs font-medium transition-colors ${
                                                                isCurrent
                                                                    ? darkMode
                                                                        ? "bg-violet-500/20 text-violet-300"
                                                                        : "bg-violet-50 text-violet-700"
                                                                    : darkMode
                                                                        ? "hover:bg-slate-700 text-slate-300"
                                                                        : "hover:bg-slate-50 text-slate-700"
                                                            }`}
                                                        >
                                                            <span>{p.label}</span>
                                                            {isCurrent && <Check className="w-3.5 h-3.5 text-violet-500" />}
                                                        </button>
                                                    );
                                                })}
                                            </motion.div>
                                        )}
                                    </AnimatePresence>
                                )}
                            </div>
                        )}
                        {untagged && untagged.percent > 0 && (<div className={`px-3 py-1.5 rounded-full text-xs font-medium ${darkMode ? "bg-amber-500/10 text-amber-400" : "bg-amber-50 text-amber-700"}`}>{untagged.percent.toFixed(1)}% untagged</div>)}
                        <div className="relative" ref={categoryDropdownRef}>
                            <button onClick={() => { setShowDropdown(!showDropdown); if (!showDropdown) { setIsPeriodPanelOpen(false); setShowPlatformDropdown(false); } }} className={`flex items-center gap-2 px-4 py-2 rounded-xl border transition-all ${darkMode ? "bg-slate-700/50 border-slate-600 hover:bg-slate-700 text-white" : "bg-slate-50 border-slate-200 hover:bg-slate-100 text-slate-900"}`}>
                                <span className="text-lg">{currentDimension.icon}</span>
                                <span className="text-sm font-medium">{currentDimension.label}</span>
                                <ChevronDown className={`w-4 h-4 transition-transform ${showDropdown ? "rotate-180" : ""}`} />
                            </button>
                            <AnimatePresence>
                                {showDropdown && (
                                    <motion.div initial={{ opacity: 0, y: -10, scale: 0.95 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: -10, scale: 0.95 }} className={`absolute right-0 mt-2 w-[80vw] max-w-[14rem] rounded-xl border shadow-xl z-50 ${darkMode ? "bg-slate-800 border-slate-700" : "bg-white border-slate-200"}`}>
                                        <div className="p-2">
                                            {GROUP_DIMENSIONS.map((dim) => (
                                                <button key={dim.value} onClick={() => { setGroupBy(dim.value); setShowDropdown(false); setCurrentPage(1); }} className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-left transition-colors ${groupBy === dim.value ? (darkMode ? "bg-violet-500/20 text-violet-400" : "bg-violet-50 text-violet-700") : (darkMode ? "hover:bg-slate-700 text-slate-300" : "hover:bg-slate-50 text-slate-700")}`}>
                                                    <span className="text-lg">{dim.icon}</span>
                                                    <span className="text-sm font-medium">{dim.label}</span>
                                                </button>
                                            ))}
                                        </div>
                                    </motion.div>
                                )}
                            </AnimatePresence>
                        </div>
                        <button onClick={() => {
                            // CSV Download with Compare period (Overall, Last Week, MTD, Last 3M)
                            const headers = [currentDimension.label, "Compare period", ...tableHeaders];
                            const csvRows = [headers.join(",")];
                            const periodsToExport = selectedPeriods && selectedPeriods.length > 0 ? selectedPeriods : [
                                { key: "last_week", label: "Last Week" },
                                { key: "mtd", label: "MTD" },
                                { key: "last_3_months", label: "Last 3M" }
                            ];

                            data.forEach(row => {
                                // 1. Overall row
                                const overallRowVals = [
                                    `"${(row.tag || '').replace(/"/g, '""')}"`,
                                    `"Overall"`,
                                    row.impressions ?? 0
                                ];
                                if (showClicks) overallRowVals.push(row.clicks ?? 0);
                                if (showAtc) overallRowVals.push(row.atc ?? 0);
                                overallRowVals.push(
                                    `${(row.ctr || 0).toFixed(2)}%`,
                                    `${(row.spend_percent_share || 0).toFixed(2)}%`,
                                    row.spends ?? 0,
                                    (row.cpc || 0).toFixed(2),
                                    row.orders ?? 0,
                                    (row.aov || 0).toFixed(2),
                                    `${(row.cvr || 0).toFixed(2)}%`,
                                    row.sales ?? 0
                                );
                                csvRows.push(overallRowVals.join(","));

                                // 2. Comparison period rows (Last Week, MTD, Last 3M)
                                periodsToExport.forEach(period => {
                                    const pd = getPeriodData(row.tag, period.key);
                                    const periodRowVals = [
                                        `"${(row.tag || '').replace(/"/g, '""')}"`,
                                        `"${period.label}"`
                                    ];

                                    if (pd) {
                                        const pdTotalClicks = (pd.clicks || 0) + (pd.atc || 0);
                                        const ctr = pd.ctr !== undefined && pd.ctr !== null
                                            ? pd.ctr
                                            : (pd.impressions > 0 ? (pdTotalClicks / pd.impressions) * 100 : 0);
                                        const spendShare = pd.spend_percent_share !== undefined && pd.spend_percent_share !== null
                                            ? pd.spend_percent_share
                                            : 0;
                                        const cpc = pd.cpc !== undefined && pd.cpc !== null
                                            ? pd.cpc
                                            : (pdTotalClicks > 0 ? pd.spends / pdTotalClicks : 0);
                                        const aov = pd.aov !== undefined && pd.aov !== null
                                            ? pd.aov
                                            : (pd.orders > 0 ? pd.sales / pd.orders : 0);
                                        const cvr = pd.cvr !== undefined && pd.cvr !== null
                                            ? pd.cvr
                                            : (useImpressionsConversion
                                                ? (pd.impressions > 0 ? (pd.orders / pd.impressions) * 100 : 0)
                                                : (pdTotalClicks > 0 ? (pd.orders / pdTotalClicks) * 100 : 0));

                                        periodRowVals.push(pd.impressions ?? 0);
                                        if (showClicks) periodRowVals.push(pd.clicks ?? 0);
                                        if (showAtc) periodRowVals.push(pd.atc ?? 0);
                                        periodRowVals.push(
                                            `${(ctr || 0).toFixed(2)}%`,
                                            `${(spendShare || 0).toFixed(2)}%`,
                                            pd.spends ?? 0,
                                            (cpc || 0).toFixed(2),
                                            pd.orders ?? 0,
                                            (aov || 0).toFixed(2),
                                            `${(cvr || 0).toFixed(2)}%`,
                                            pd.sales ?? 0
                                        );
                                    } else {
                                        periodRowVals.push(0);
                                        if (showClicks) periodRowVals.push(0);
                                        if (showAtc) periodRowVals.push(0);
                                        periodRowVals.push(
                                            "0.00%",
                                            "0.00%",
                                            0,
                                            "0.00",
                                            0,
                                            "0.00",
                                            "0.00%",
                                            0
                                        );
                                    }
                                    csvRows.push(periodRowVals.join(","));
                                });
                            });

                            const blob = new Blob(["\uFEFF" + csvRows.join("\n")], { type: "text/csv;charset=utf-8;" });
                            const url = URL.createObjectURL(blob);
                            const a = document.createElement("a");
                            a.href = url; a.download = `performance_breakdown_${groupBy}_${new Date().toISOString().split('T')[0]}.csv`;
                            document.body.appendChild(a); a.click(); document.body.removeChild(a); URL.revokeObjectURL(url);
                        }} className={`p-2 rounded-lg border transition-colors ${darkMode ? "border-slate-700 hover:bg-slate-700 text-slate-400" : "border-slate-200 hover:bg-slate-50 text-slate-500"}`}><Download className="w-4 h-4" /></button>
                    </div>
                </div>
            </div>
            {/* Table */}
            <div className="w-full overflow-x-auto">
                <table className="w-full table-fixed" style={{ minWidth: '900px' }}>
                    <colgroup>
                        <col className="w-[16%]" />
                        <col className="w-[8%]" />
                        {showClicks && <col className="w-[7%]" />}
                        {showAtc && <col className="w-[7%]" />}
                        <col className="w-[7%]" />
                        <col className="w-[7%]" />
                        <col className="w-[9%]" />
                        <col className="w-[7%]" />
                        <col className="w-[7%]" />
                        <col className="w-[9%]" />
                        <col className="w-[7%]" />
                        <col className="w-[9%]" />
                    </colgroup>
                    <thead>
                        <tr className={darkMode ? "bg-slate-800/50" : "bg-slate-50/50"}>
                            <th className={`px-4 py-3 text-left text-xs font-semibold uppercase tracking-wider ${darkMode ? "text-slate-400" : "text-slate-500"}`}>{currentDimension.label}</th>
                            {tableHeaders.map((h) => (<th key={h} className={thCls(darkMode)}>{h}</th>))}
                        </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-700/50">
                        {totals && (
                            <tr className={darkMode ? "bg-gradient-to-r from-violet-500/10 to-purple-500/10" : "bg-gradient-to-r from-violet-50/50 to-purple-50/50"}>
                                <td className={`px-4 py-2.5 font-semibold ${darkMode ? "text-white" : "text-slate-900"}`}>
                                    <div className="flex items-center gap-2">
                                        <Sparkles className="w-4 h-4 text-violet-500 flex-shrink-0" />
                                        <div>
                                            <div>Total</div>
                                            {activeComparePeriod && (
                                                <div className={`text-[10px] font-normal leading-tight ${darkMode ? "text-slate-400" : "text-slate-500"}`}>
                                                    vs {activeComparePeriod.label}
                                                </div>
                                            )}
                                        </div>
                                    </div>
                                </td>
                                <td className="px-2 py-2.5 text-right">
                                    <div className="flex flex-col items-end justify-center">
                                        <span className={`text-sm font-semibold leading-tight ${darkMode ? "text-white" : "text-slate-900"}`}>{formatNumber(totals.impressions)}</span>
                                        {activeComparePeriod && renderDelta(totalsDeltas?.impressions)}
                                    </div>
                                </td>
                                {showClicks && (
                                    <td className="px-2 py-2.5 text-right">
                                        <div className="flex flex-col items-end justify-center">
                                            <span className={`text-sm font-semibold leading-tight ${darkMode ? "text-white" : "text-slate-900"}`}>{formatNumber(totals.clicks)}</span>
                                            {activeComparePeriod && renderDelta(totalsDeltas?.clicks)}
                                        </div>
                                    </td>
                                )}
                                {showAtc && (
                                    <td className="px-2 py-2.5 text-right">
                                        <div className="flex flex-col items-end justify-center">
                                            <span className={`text-sm font-semibold leading-tight ${darkMode ? "text-white" : "text-slate-900"}`}>{formatNumber(totals.atc)}</span>
                                            {activeComparePeriod && renderDelta(totalsDeltas?.atc)}
                                        </div>
                                    </td>
                                )}
                                <td className="px-2 py-2.5 text-right">
                                    <div className="flex flex-col items-end justify-center">
                                        <span className={`text-sm font-semibold leading-tight ${darkMode ? "text-white" : "text-slate-900"}`}>{formatPercent(totals.ctr)}</span>
                                        {activeComparePeriod && renderDelta(totalsDeltas?.ctr)}
                                    </div>
                                </td>
                                <td className="px-2 py-2.5 text-right">
                                    <div className="flex flex-col items-end justify-center">
                                        <span className={`text-sm font-semibold leading-tight ${darkMode ? "text-white" : "text-slate-900"}`}>100.00%</span>
                                        {activeComparePeriod && renderDelta(0)}
                                    </div>
                                </td>
                                <td className="px-2 py-2.5 text-right">
                                    <div className="flex flex-col items-end justify-center">
                                        <span className={`text-sm font-semibold leading-tight ${darkMode ? "text-white" : "text-slate-900"}`}>{formatSpendOrSalesCurrency(totals.spends)}</span>
                                        {activeComparePeriod && renderDelta(totalsDeltas?.spends)}
                                    </div>
                                </td>
                                <td className="px-2 py-2.5 text-right">
                                    <div className="flex flex-col items-end justify-center">
                                        <span className={`text-sm font-semibold leading-tight ${darkMode ? "text-white" : "text-slate-900"}`}>{formatCurrency(totals.cpc)}</span>
                                        {activeComparePeriod && renderDelta(totalsDeltas?.cpc, true)}
                                    </div>
                                </td>
                                <td className="px-2 py-2.5 text-right">
                                    <div className="flex flex-col items-end justify-center">
                                        <span className={`text-sm font-semibold leading-tight ${darkMode ? "text-white" : "text-slate-900"}`}>{formatNumber(totals.orders)}</span>
                                        {activeComparePeriod && renderDelta(totalsDeltas?.orders)}
                                    </div>
                                </td>
                                <td className="px-2 py-2.5 text-right">
                                    <div className="flex flex-col items-end justify-center">
                                        <span className={`text-sm font-semibold leading-tight ${darkMode ? "text-white" : "text-slate-900"}`}>{formatCurrency(totals.aov)}</span>
                                        {activeComparePeriod && renderDelta(totalsDeltas?.aov)}
                                    </div>
                                </td>
                                <td className="px-2 py-2.5 text-right">
                                    <div className="flex flex-col items-end justify-center">
                                        <span className={`text-sm font-semibold leading-tight ${darkMode ? "text-white" : "text-slate-900"}`}>{formatPercent(totals.cvr)}</span>
                                        {activeComparePeriod && renderDelta(totalsDeltas?.cvr)}
                                    </div>
                                </td>
                                <td className="px-2 py-2.5 text-right">
                                    <div className="flex flex-col items-end justify-center">
                                        <span className={`text-sm font-semibold leading-tight ${darkMode ? "text-white" : "text-slate-900"}`}>{formatSpendOrSalesCurrency(totals.sales)}</span>
                                        {activeComparePeriod && renderDelta(totalsDeltas?.sales)}
                                    </div>
                                </td>
                            </tr>
                        )}
                        {loading ? (
                            [...Array(5)].map((_, i) => (<tr key={i}><td colSpan={totalCols} className="px-4 py-3"><div className={`h-8 rounded-lg animate-pulse ${darkMode ? "bg-slate-700" : "bg-slate-100"}`} /></td></tr>))
                        ) : apiError ? (
                            <tr><td colSpan={totalCols}><ErrorRetryOverlay onRetry={fetchData} message={apiError} /></td></tr>
                        ) : data.length === 0 ? (
                            <tr><td colSpan={totalCols} className="px-4 py-12 text-center"><LayoutGrid className={`w-12 h-12 mx-auto mb-3 ${darkMode ? "text-slate-600" : "text-slate-300"}`} /><p className={`text-sm ${darkMode ? "text-slate-400" : "text-slate-500"}`}>No data available</p></td></tr>
                        ) : (
                            paginatedData.map((row, idx) => {
                                const pd = activeComparePeriod ? getPeriodData(row.tag, activeComparePeriod.key) : null;
                                const pdTotalClicks = (pd?.clicks || 0) + (pd?.atc || 0);
                                const pdCtr = pd?.ctr !== undefined && pd?.ctr !== null
                                    ? pd.ctr
                                    : (pd?.impressions > 0 ? (pdTotalClicks / pd.impressions) * 100 : null);
                                const pdCpc = pd?.cpc !== undefined && pd?.cpc !== null
                                    ? pd.cpc
                                    : (pdTotalClicks > 0 ? pd.spends / pdTotalClicks : null);
                                const pdCvr = pd?.cvr !== undefined && pd?.cvr !== null
                                    ? pd.cvr
                                    : (useImpressionsConversion
                                        ? (pd?.impressions > 0 ? (pd.orders / pd.impressions) * 100 : null)
                                        : (pdTotalClicks > 0 ? (pd.orders / pdTotalClicks) * 100 : null));
                                const pdAov = pd?.aov !== undefined && pd?.aov !== null
                                    ? pd.aov
                                    : (pd?.orders > 0 ? pd.sales / pd.orders : null);
                                const pdSpendShare = pd?.spend_percent_share !== undefined && pd?.spend_percent_share !== null
                                    ? pd.spend_percent_share
                                    : null;

                                const rowCells = [
                                    { formatted: formatNumber(row.impressions), delta: calculateDelta(row.impressions, pd?.impressions) },
                                ];
                                if (showClicks) {
                                    rowCells.push({ formatted: formatNumber(row.clicks), delta: calculateDelta(row.clicks, pd?.clicks) });
                                }
                                if (showAtc) {
                                    rowCells.push({ formatted: formatNumber(row.atc), delta: calculateDelta(row.atc, pd?.atc) });
                                }
                                rowCells.push(
                                    { formatted: formatPercent(row.ctr), delta: calculateDelta(row.ctr, pdCtr) },
                                    { formatted: `${(row.spend_percent_share || 0).toFixed(1)}%`, delta: calculateDelta(row.spend_percent_share, pdSpendShare) },
                                    { formatted: formatSpendOrSalesCurrency(row.spends), delta: calculateDelta(row.spends, pd?.spends) },
                                    { formatted: formatCurrency(row.cpc), delta: calculateDelta(row.cpc, pdCpc), isInverse: true },
                                    { formatted: formatNumber(row.orders), delta: calculateDelta(row.orders, pd?.orders) },
                                    { formatted: formatCurrency(row.aov), delta: calculateDelta(row.aov, pdAov) },
                                    { formatted: formatPercent(row.cvr), delta: calculateDelta(row.cvr, pdCvr) },
                                    { formatted: formatSpendOrSalesCurrency(row.sales), delta: calculateDelta(row.sales, pd?.sales) }
                                );
                                const spendShareIdx = (showClicks && showAtc) ? 4 : 3;

                                return (
                                    <React.Fragment key={row.tag || idx}>
                                        <motion.tr initial={{ opacity: 0, x: -10 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: idx * 0.03 }} className={`transition-colors cursor-pointer ${darkMode ? "hover:bg-slate-700/30" : "hover:bg-slate-50"}`} onClick={() => comparePeriods && toggleRowExpand(row.tag)}>
                                            <td className={`px-4 py-2.5 ${darkMode ? "text-white" : "text-slate-900"}`}>
                                                <div className="flex items-center gap-2">
                                                    {comparePeriods && (<motion.div animate={{ rotate: expandedRows.has(row.tag) ? 90 : 0 }} className="flex-shrink-0"><ChevronRight className="w-4 h-4 text-slate-400" /></motion.div>)}
                                                    <div className={`w-2 h-2 rounded-full flex-shrink-0 ${idx === 0 ? "bg-emerald-500" : idx === 1 ? "bg-blue-500" : idx === 2 ? "bg-violet-500" : "bg-slate-400"}`} />
                                                    <span className="font-medium text-sm truncate" title={row.tag}>{row.tag}</span>
                                                </div>
                                            </td>
                                            {rowCells.map((cell, ci) => (
                                                <td key={ci} className={`px-2 py-2.5 text-right`}>
                                                    <div className="flex flex-col items-end justify-center">
                                                        <span className={`text-sm leading-tight ${ci === spendShareIdx ? (darkMode ? "text-slate-400" : "text-slate-500") : (darkMode ? "text-slate-200" : "text-slate-700 font-medium")}`}>
                                                            {cell.formatted}
                                                        </span>
                                                        {activeComparePeriod && renderDelta(cell.delta, cell.isInverse)}
                                                    </div>
                                                </td>
                                            ))}
                                        </motion.tr>
                                        <AnimatePresence>
                                            {comparePeriods && expandedRows.has(row.tag) && selectedPeriods.length > 0 && selectedPeriods.map((period) => {
                                                const pd = getPeriodData(row.tag, period.key);
                                                const pdTotalClicks = (pd?.clicks || 0) + (pd?.atc || 0);
                                                const periodValues = [pd ? formatNumber(pd.impressions) : "—"];
                                                if (showClicks) periodValues.push(pd ? formatNumber(pd.clicks) : "—");
                                                if (showAtc) periodValues.push(pd ? formatNumber(pd.atc) : "—");
                                                periodValues.push(
                                                    pd?.ctr ? formatPercent(pd.ctr) : (pd?.impressions > 0 ? formatPercent((pdTotalClicks / pd.impressions) * 100) : "—"),
                                                    pd?.spend_percent_share !== undefined ? `${pd.spend_percent_share.toFixed(1)}%` : "—",
                                                    pd ? formatSpendOrSalesCurrency(pd.spends) : "—",
                                                    pd?.cpc ? formatCurrency(pd.cpc) : (pd && pdTotalClicks > 0 ? formatCurrency(pd.spends / pdTotalClicks) : "—"),
                                                    pd ? formatNumber(pd.orders) : "—",
                                                    pd?.aov ? formatCurrency(pd.aov) : (pd?.orders > 0 ? formatCurrency(pd.sales / pd.orders) : "—"),
                                                    pd?.cvr !== undefined && pd?.cvr !== null
                                                        ? formatPercent(pd.cvr)
                                                        : (pd && (useImpressionsConversion ? pd.impressions > 0 : pdTotalClicks > 0)
                                                            ? formatPercent((pd.orders / (useImpressionsConversion ? pd.impressions : pdTotalClicks)) * 100)
                                                            : "—"),
                                                    pd ? formatSpendOrSalesCurrency(pd.sales) : "—"
                                                );

                                                return (
                                                    <motion.tr key={`${row.tag}-${period.key}`} initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} exit={{ opacity: 0, height: 0 }} className={darkMode ? "bg-slate-900/50" : "bg-slate-50/50"}>
                                                        <td className={`px-4 py-2 ${darkMode ? "text-slate-400" : "text-slate-600"}`}>
                                                            <div className="flex items-center gap-2 pl-6">
                                                                <Calendar className="w-3 h-3" /><span className="text-sm">{period.label}</span>
                                                                {period.type === "preset" && (() => { const r = getPresetDateRange(period.key, filters); return r ? (<div className="relative group"><Info className={`w-3 h-3 cursor-help ${darkMode ? "text-slate-500 hover:text-slate-300" : "text-slate-400 hover:text-slate-600"}`} /><div className={`absolute left-1/2 -translate-x-1/2 bottom-full mb-1 px-2 py-1 text-xs rounded shadow-lg opacity-0 group-hover:opacity-100 transition-opacity whitespace-nowrap z-50 pointer-events-none ${darkMode ? "bg-slate-700 text-white" : "bg-slate-900 text-white"}`}>{formatDateRangeShort(r)}</div></div>) : null; })()}
                                                            </div>
                                                        </td>
                                                        {periodValues.map((v, i) => (
                                                            <td key={i} className={`px-2 py-2 text-right text-sm ${i === periodValues.length - 1 ? (darkMode ? "text-emerald-400" : "text-emerald-600") : (darkMode ? "text-slate-400" : "text-slate-600")}`}>{v}</td>
                                                        ))}
                                                    </motion.tr>
                                                );
                                            })}
                                        </AnimatePresence>
                                    </React.Fragment>
                                );
                            })
                        )}
                    </tbody>
                </table>
            </div>
            {/* Pagination */}
            {data.length > 0 && (
                <div className={`px-3 py-3 sm:px-5 sm:py-4 border-t flex flex-col sm:flex-row items-center justify-between gap-3 ${darkMode ? "border-slate-700" : "border-slate-100"}`}>
                    <div className="flex items-center gap-2 sm:gap-4 flex-wrap">
                        <span className={`text-xs sm:text-sm ${darkMode ? "text-slate-400" : "text-slate-500"}`}>Showing {(currentPage - 1) * pageSize + 1} - {Math.min(currentPage * pageSize, data.length)} of {data.length}</span>
                        <div className="flex items-center gap-2">
                            <span className={`text-sm ${darkMode ? "text-slate-400" : "text-slate-500"}`}>Rows:</span>
                            <select value={pageSize} onChange={(e) => handlePageSizeChange(Number(e.target.value))} className={`px-2 py-1 rounded-lg border text-sm ${darkMode ? "bg-slate-700 border-slate-600 text-white" : "bg-white border-slate-200 text-slate-700"}`}>
                                {PAGE_SIZES.map((s) => (<option key={s} value={s}>{s}</option>))}
                            </select>
                        </div>
                    </div>
                    <div className="flex items-center gap-1.5 sm:gap-2 flex-wrap justify-center">
                        {["First", "Prev", "Next", "Last"].map((label) => {
                            const isFirst = label === "First" || label === "Prev";
                            const disabled = isFirst ? currentPage === 1 : currentPage >= totalPages;
                            const onClick = label === "First" ? () => setCurrentPage(1) : label === "Prev" ? () => setCurrentPage((p) => Math.max(1, p - 1)) : label === "Next" ? () => setCurrentPage((p) => Math.min(totalPages, p + 1)) : () => setCurrentPage(totalPages);
                            return (<button key={label} onClick={onClick} disabled={disabled} className={`px-2 py-1 sm:px-3 sm:py-1.5 rounded-lg text-xs sm:text-sm font-medium transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${darkMode ? "bg-slate-700 hover:bg-slate-600 text-white disabled:hover:bg-slate-700" : "bg-slate-100 hover:bg-slate-200 text-slate-700 disabled:hover:bg-slate-100"}`}>{label}</button>);
                        })}
                        <span className={`px-3 py-1.5 text-sm font-medium ${darkMode ? "text-white" : "text-slate-700"}`}>{currentPage} / {totalPages || 1}</span>
                    </div>
                </div>
            )}
        </motion.div>
    );
}

export default AggregatedViewTable;
