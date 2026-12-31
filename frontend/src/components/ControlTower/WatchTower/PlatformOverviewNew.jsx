import { Fragment, useState, useMemo, useContext, useEffect, useCallback, useRef } from 'react'
import axiosInstance from '../../../api/axiosInstance'
import { motion } from 'framer-motion'
import { FilterContext } from '../../../utils/FilterContext'
import { useAuth } from '../../../utils/AuthContext'
import {
    TrendingUp,
    TrendingDown,
    Monitor,
    Tag,
    Calendar,
    Grid3X3,
    Package,
    LineChart,
    MapPin,
    SlidersHorizontal,
    Scale,
    PieChart,
    ChevronDown,
    ExternalLink,
    ArrowUp,
    ArrowDown,
    ArrowUpDown,
    Download
} from 'lucide-react'
import * as XLSX from 'xlsx'
import dayjs from 'dayjs'
import BrandPlatformPicker from './BrandPlatformPicker'
import BrandKpiViews from './BrandKpiViews'
import LockedKpiBlock from './LockedKpiBlock'
import AdvancedFilterModal from './AdvancedFilterModal'
import { useNavigate } from 'react-router-dom'
import { cn } from '../../../lib/utils'
import FlipkartLogo from '@/lib/Flipkart logo.png'
import { copyToClipboard } from '../../../utils/clipboard'
import { isPrestigeAccount, isPrestigeHiddenKpi, isDrlAccount, isDrlHiddenKpi, isMaricoAccount } from '../../../utils/tenantConfig'
import {
    ALL_ENTITY_IDENTIFIERS,
    buildMergedLockGrid,
    formatLockedBlockCopy,
    isAllEntityIdentifier,
    isLockedSalesKpi,
    LOCKED_KPI_MESSAGE,
    orderPlatformsWithAmazonFirst,
} from '../../../utils/platformKpiLock'

/* --- HELPER COMPONENTS & UTILS --- */
const safeLower = (val) => {
    if (!val) return '';
    if (typeof val === 'string') return val.toLowerCase();
    if (Array.isArray(val)) return val.map(v => String(v || '')).join(',').toLowerCase();
    return String(val).toLowerCase();
};

// Platform classification helpers for KPI visibility
const QCOM_PLATFORM_NAMES = ['blinkit', 'zepto', 'swiggy', 'instamart', 'bbnow', 'minutes', 'quickcomm', 'quick commerce', 'amazon now', 'now'];

const isQcomPlatform = (name) => {
    if (!name) return false;
    const n = safeLower(name);
    return QCOM_PLATFORM_NAMES.some(p => n.includes(p));
};

const isEcomPlatform = (name) => {
    if (!name) return false;
    if (isQcomPlatform(name)) return false; // Prevent 'flipkart minutes' from matching ecom
    const n = safeLower(name);
    return ['amazon', 'flipkart', 'myntra', 'nykaa', 'jiomart', 'ecom'].some(p => n.includes(p));
};

const isBuyBoxPlatform = (name) => {
    if (!name || name === 'All') return false;
    if (isQcomPlatform(name)) return false;
    const n = safeLower(name).trim();
    return n.includes('amazon') || n.includes('flipkart');
};

// KPIs that are ecom-only at SKU level (not shown for qcom platforms)
const SKU_ECOM_ONLY_KPIS = ['spend', 'conversion', 'cpc', 'roas_x'];
const BrandLogo = ({ name, src, className, imgClassName }) => {
    const [error, setError] = useState(false);

    if (error || !src) {
        return (
            <div className={cn("flex items-center justify-center font-bold text-white uppercase", className, imgClassName)}
                style={{ fontSize: '10px' }}>
                {name?.slice(0, 1) || '?'}
            </div>
        );
    }

    return (
        <img
            src={src}
            alt={name}
            className={cn(className, imgClassName, "object-contain")}
            onError={() => setError(true)}
        />
    );
};

const getStatusText = (delta) => {
    if (!delta || delta.dir === 'flat') return "text-slate-500";
    return delta.dir === 'up' ? "text-emerald-500" : "text-rose-500";
};


// Truncate text to a given number of words, appending "..." if truncated
const truncateToWords = (text, maxWords = 5) => {
    if (!text) return '';
    const words = text.split(/\s+/);
    if (words.length <= maxWords) return text;
    return words.slice(0, maxWords).join(' ') + '...';
};

const cardSize = {
    minW: 'min-w-[100px] sm:min-w-[125px]',
    py: 'py-2 sm:py-2.5',
    text: 'text-[13px] sm:text-[15px]',
    delta: 'text-[9px] sm:text-[10px]'
};

const kpiLabels = {
    offtakes: 'Offtakes',
    spOfftake: 'SP Offtake',
    mrpOfftake: 'MRP Offtake',
    quantitySold: 'Qty Sold',
    spend: 'Spend',
    tacos: 'TACoS',
    roas_x: 'ROAS',
    availability: 'OSA',
    wtOsa: 'Wt OSA',
    wtDiscount: 'Wt Discount',
    listingPercent: 'Listing %',
    marketShare: 'Mkt Share',
    mktShareMrp: 'Mkt Share on MRP',
    mktShareAsp: 'Mkt Share on ASP',
    conversion: 'Conversion',
    shareOfVolume: 'SOS',
    ad_sov: 'Ad SOS',
    organic_sov: 'Organic SOS',
    inorgSales: 'Inorganic Sales',
    asp: 'ASP',
    categorySize: 'Cat Size',
    catSizeMrp: 'Cat Size on MRP',
    catSizeAsp: 'Cat Size on ASP',
    discount: 'Discount',
    deliveryTime: 'Delivery Time',
    aov: 'AOV'
};

const WEIGHTED_OVERALL_SOS = 'Wt Overall SOS';

// Map backend KPI title → frontend kpiKey
const BACKEND_TITLE_TO_KEY = {
    'Offtakes': 'offtakes',
    'SP Offtake': 'spOfftake',
    'MRP Offtake': 'mrpOfftake',
    'sp_offtake': 'spOfftake',
    'mrp_offtake': 'mrpOfftake',
    'Qty Sold': 'quantitySold',
    'Quantity Sold': 'quantitySold',
    'Spend': 'spend',
    'TACoS': 'tacos',
    'ROAS': 'roas_x',
    'Inorg Sales': 'inorgSales',
    'Conversion': 'conversion',
    'Availability': 'availability',
    'OSA': 'availability',
    'Stock Availability': 'availability',
    'On Shelf Availability': 'availability',
    'Wt OSA': 'wtOsa',
    'Wt Discount': 'wtDiscount',
    'Weighted Discount': 'wtDiscount',
    'Listing %': 'listingPercent',
    'Listing Percentage': 'listingPercent',
    'listing_percentage': 'listingPercent',
    'Listing': 'listingPercent',
    'SOS': 'shareOfVolume',
    'Share of Search': 'shareOfVolume',
    'Overall SOV': 'overall_sov',
    [WEIGHTED_OVERALL_SOS]: 'overall_sov',
    'Overall Sov': 'overall_sov',
    'overall_sov': 'overall_sov',
    'SOV': 'overall_sov',
    'Ad SOS': 'ad_sov',
    'Ad SOV': 'ad_sov',
    'Organic SOS': 'organic_sov',
    'Organic SOV': 'organic_sov',
    'Mkt Share': 'marketShare',
    'Market Share': 'marketShare',
    'Mkt Share on MRP': 'mktShareMrp',
    'Mkt Share on ASP': 'mktShareAsp',
    'Mkt share on MRP': 'mktShareMrp',
    'Mkt share on ASP': 'mktShareAsp',
    'Cat Size': 'categorySize',
    'Category Size': 'categorySize',
    'Cat Size on MRP': 'catSizeMrp',
    'Cat Size on ASP': 'catSizeAsp',
    'CPM': 'cpm',
    'CPC': 'cpc',
    'ASP': 'asp',
    'Discount': 'discount',
    'Promo': 'discount',
    'Promo-My': 'discount',
    'Promo Compete': 'promoCompete',
    'Buy Box %': 'buyBoxPct',
    'Delivery Time': 'deliveryTime',
    'AOV': 'aov'
}

// Map backend API response entity → frontend entity format
// Brand comparisons show movement relative to the previous period.
const brandDelta = (text) => {
    const amount = parseFloat(text)
    if (!Number.isFinite(amount)) return null
    return {
        value: text.replace(/^[+-]/, ''),
        dir: amount === 0 ? 'flat' : amount > 0 ? 'up' : 'down'
    }
}

const platformMetricKey = (platform, metric) => `${platform.trim().toLowerCase()}:${metric}`

const citySummaryKpis = [
    { key: 'offtakes', label: 'Offtake' },
    { key: 'marketShare', label: 'Market Share' },
    { key: 'shareOfVolume', label: 'SOS Overall' }
]
const summaryKpis = [...citySummaryKpis, { key: 'spend', label: 'Ad Spend' }]

// spOfftake, mrpOfftake, and overall_sov remain available in Filters but are deselected by default
const BASE_DEFAULT_KPI_KEYS = [
    'offtakes',
    'quantitySold',
    'spend',
    'inorgSales',
    'availability',
    'wtOsa',
    'asp',
    'listingPercent',
    'ad_sov',
    'organic_sov',
    'shareOfVolume',
    'marketShare',
    'categorySize',
    'mktShareMrp',
    'mktShareAsp',
    'catSizeMrp',
    'catSizeAsp',
    'roas_x',
    'conversion'
]

const mapApiEntityToFrontend = (apiEntity, dimension) => {
    const data = {}
    if (apiEntity.columns && Array.isArray(apiEntity.columns)) {
        apiEntity.columns.forEach(col => {
            const key = BACKEND_TITLE_TO_KEY[col.title]
            if (key) {
                const changeText = col.change?.text || '0%'
                const isPositive = col.change?.positive !== false
                data[col.platform ? platformMetricKey(col.platform, key) : key] = {
                    value: dimension === 'brand' || col.platform ? (col.value ?? 'N/A') : (col.value || '0'),
                    rawVal: col.rawVal ?? col.rawValue ?? null,
                    meta: col.meta || null,
                    delta: dimension === 'brand' || col.platform || col.title === WEIGHTED_OVERALL_SOS ? brandDelta(col.change?.text) : {
                        value: changeText.replace(/^[+-]/, ''),
                        dir: isPositive ? 'up' : 'down'
                    }
                }
            }
        })
    }
    return data
}

const getFullDisplayValue = (kpiKey, cell) => {
    if (!cell || cell?.value === 'N/A' || cell?.value === undefined) return 'N/A';
    if (kpiKey === 'quantitySold' || kpiKey === 'offtakes' || kpiKey === 'spOfftake' || kpiKey === 'mrpOfftake') {
        if (cell.rawVal !== undefined && cell.rawVal !== null && !isNaN(cell.rawVal)) {
            return Math.round(Number(cell.rawVal)).toLocaleString('en-IN');
        }
        const cleanStr = String(cell.value).replace(/,/g, '').trim();
        const numMatch = cleanStr.match(/-?[\d.]+/);
        if (numMatch) {
            let val = parseFloat(numMatch[0]);
            if (!isNaN(val)) {
                const lower = cleanStr.toLowerCase();
                if (lower.includes('cr')) val *= 10000000;
                else if (lower.includes('lac') || lower.includes('lak') || lower.includes('lakh')) val *= 100000;
                else if (lower.includes('m')) val *= 1000000;
                else if (lower.includes('k')) val *= 1000;

                return Math.round(val).toLocaleString('en-IN');
            }
        }
    }
    return cell?.value || '0';
};

const parseKpiValue = (cell) => {
    if (!cell || cell?.value === 'N/A' || cell?.value === undefined || cell?.value === null) {
        return null;
    }
    if (cell.rawVal !== undefined && cell.rawVal !== null && !isNaN(cell.rawVal)) {
        return Number(cell.rawVal);
    }
    const cleanStr = String(cell.value).replace(/,/g, '').trim();
    const numMatch = cleanStr.match(/-?[\d.]+/);
    if (!numMatch) return null;
    let val = parseFloat(numMatch[0]);
    if (isNaN(val)) return null;
    const lower = cleanStr.toLowerCase();
    if (lower.includes('cr')) val *= 10000000;
    else if (lower.includes('lac') || lower.includes('lak') || lower.includes('lakh')) val *= 100000;
    else if (lower.includes('m')) val *= 1000000;
    else if (lower.includes('k')) val *= 1000;
    return val;
};

// KPIs sourced from rb_pm_olap (Paid Media marketing metrics)
const PM_KPIS = ['spend', 'inorgSales', 'roas_x', 'tacos', 'conversion', 'cpm', 'cpc', 'ad_sov'];

// Dimension → API endpoint mapping
const DIMENSION_API_MAP = {
    platform: '/watchtower/platform-overview',
    brand: '/watchtower/brands-overview',
    month: '/watchtower/month-overview',
    category: '/watchtower/category-overview',
    sku: '/watchtower/sku-overview',
    location: '/watchtower/city-overview',
}

// Color palette for dynamically created entities
const ENTITY_COLORS = ['#6366f1', '#8b5cf6', '#f97316', '#14b8a6', '#e11d48', '#06b6d4', '#0ea5e9', '#22c55e', '#eab308', '#ec4899', '#a855f7', '#f43f5e'];

const KPIS = [
    { key: 'offtakes', label: 'Offtakes' },
    { key: 'spOfftake', label: 'SP Offtake' },
    { key: 'mrpOfftake', label: 'MRP Offtake' },
    { key: 'quantitySold', label: 'Qty Sold' },
    { key: 'spend', label: 'Spend' },
    { key: 'inorgSales', label: 'Inorganic Sales' },
    { key: 'aov', label: 'AOV' },
    { key: 'cpm', label: 'CPM' },
    { key: 'cpc', label: 'CPC' },
    { key: 'tacos', label: 'TACoS' },
    { key: 'availability', label: 'OSA' },
    { key: 'wtOsa', label: 'Wt OSA' },
    { key: 'wtDiscount', label: 'Wt Discount' },
    { key: 'asp', label: 'ASP' },
    { key: 'listingPercent', label: 'Listing %' },
    { key: 'overall_sov', label: 'Overall SOV' },
    { key: 'ad_sov', label: 'Ad SOS' },
    { key: 'organic_sov', label: 'Organic SOS' },
    { key: 'shareOfVolume', label: 'SOS' },
    { key: 'marketShare', label: 'Mkt Share' },
    { key: 'categorySize', label: 'Cat Size' },
    { key: 'mktShareMrp', label: 'Mkt Share on MRP' },
    { key: 'mktShareAsp', label: 'Mkt Share on ASP' },
    { key: 'catSizeMrp', label: 'Cat Size on MRP' },
    { key: 'catSizeAsp', label: 'Cat Size on ASP' },
    { key: 'roas_x', label: 'ROAS' },
    { key: 'conversion', label: 'Conversion' },
    { key: 'buyBoxPct', label: 'Buy Box %' },
    { key: 'deliveryTime', label: 'Delivery Time' },
];

// Static dimension metadata (icons, logos for known platforms)
const DIMENSION_META = {
    platform: { label: 'Platform', icon: Monitor },
    location: { label: 'City', icon: MapPin },
    brand: { label: 'Brand', icon: Tag },
    month: { label: 'Month', icon: Calendar },
    category: { label: 'Category', icon: Grid3X3 },
    sku: { label: 'SKU', icon: Package },
};

// Known platform logos for enriching API data
const PLATFORM_LOGOS = {
    'blinkit': 'https://upload.wikimedia.org/wikipedia/commons/2/2f/Blinkit-yellow-app-icon.svg',
    'instamart': '/instamart_photo.png',
    'swiggy instamart': '/instamart_photo.png',
    'swiggy': '/instamart_photo.png',
    'zepto': 'https://upload.wikimedia.org/wikipedia/commons/8/81/Zepto_Logo.svg',
    'flipkart': FlipkartLogo,
    'amazon': 'https://upload.wikimedia.org/wikipedia/commons/a/a9/Amazon_logo.svg',
};

const PLATFORM_COLORS = {
    'blinkit': '#fbbf24', 'instamart': '#f97316', 'swiggy instamart': '#f97316', 'swiggy': '#f97316',
    'zepto': '#8b5cf6', 'flipkart': '#2874f0', 'amazon': '#f59e0b',
};

const SectionWrapper = ({
    title,
    icon: Icon,
    children,
    className = '',
    chip,
    headerRight
}) => {
    return (
        <motion.div
            className={`bg-white rounded-3xl shadow-lg border border-slate-100/60 ${className}`}
            style={{ boxShadow: '0 2px 0px rgba(0, 0, 0, 0.04)' }}
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.4 }}
        >
            {/* Header */}
            <div className="px-3 py-3 sm:px-6 sm:py-4 border-b border-slate-100/60">
                <div className="flex items-center justify-between flex-wrap gap-2 sm:gap-3">
                    {/* Left: Icon + Title + Chip */}
                    <div className="flex items-center gap-3">
                        <div className="w-8 h-8 sm:w-10 sm:h-10 rounded-xl bg-blue-50 flex items-center justify-center">
                            <Icon size={18} className="text-blue-600 sm:w-5 sm:h-5" />
                        </div>
                        <span className="text-[14px] sm:text-[17px] font-bold text-slate-900" style={{ fontFamily: 'Roboto, sans-serif' }}>{title}</span>
                        {/* {chip && (
                            <span className="px-3 py-1 text-xs font-medium text-slate-600 bg-slate-100 rounded-full border border-slate-200">
                                {chip}
                            </span>
                        )} */}
                    </div>

                    {/* Right: Custom Actions */}
                    {headerRight && (
                        <div className="flex items-center gap-3">
                            {headerRight}
                        </div>
                    )}
                </div>
            </div>

            {/* Content */}
            <div className="p-3 sm:p-6">
                {children}
            </div>
        </motion.div>
    )
}

const PlatformOverviewNew = ({
    onViewTrends = () => { },
    onViewRca = () => { },
}) => {
    const {
        platform: globalPlatform,
        selectedBrand,
        brands: globalBrands,
        selectedCategory,
        categories: globalCategories,
        selectedLocation,
        selectedChannel,
        platforms: globalPlatforms,
        timeStart,
        setTimeStart,
        timeEnd,
        setTimeEnd,
        compareStart,
        setCompareStart,
        compareEnd,
        setCompareEnd,
        setUserSetDate,
        setComparisonLabel,
        maxDate,
        minDate,
        datesFetched,
        platformsFetched,
        selectedMsl,
        selectedSubBrand
    } = useContext(FilterContext);
    const { user } = useAuth();
    const isPrestige = useMemo(() => isPrestigeAccount(user), [user]);
    const isDrl = useMemo(() => isDrlAccount(user), [user]);
    const isMarico = useMemo(() => isMaricoAccount(user), [user]);

    const [drlSource, setDrlSource] = useState('all'); // 'all' (Combined - default for DRL) | 'rk' | 'buymore'

    const handleDrlSourceChange = (newSource) => {
        if (newSource === drlSource) return;
        setApiLoading(true);
        setDrlSource(newSource);
    };
    // An unset tab uses every available platform; an empty selection requests the combined view.
    const [platformSelections, setPlatformSelections] = useState({})
    const [collapsedByTab, setCollapsedByTab] = useState({})
    const [layoutsByTab, setLayoutsByTab] = useState({})
    const [dimension, setDimension] = useState('platform')
    const selectYearToDate = () => {
        const end = maxDate || dayjs()
        const yearStart = end.startOf('year')
        const start = minDate && minDate.isAfter(yearStart) ? minDate : yearStart
        const periodDays = end.diff(start, 'day') + 1
        const previousEnd = start.subtract(1, 'day')
        const previousStart = previousEnd.subtract(periodDays - 1, 'day')

        setTimeStart(start)
        setTimeEnd(end)
        setCompareStart(minDate && previousStart.isBefore(minDate) ? minDate : previousStart)
        setCompareEnd(minDate && previousEnd.isBefore(minDate) ? minDate : previousEnd)
        setComparisonLabel('VS PREV. PERIOD')
        setUserSetDate(true)
    }
    const [apiData, setApiData] = useState({})
    const useWeightedSos = dimension === 'platform' && (
        apiData.platform?.[0]?.columns?.some(col => col.title === WEIGHTED_OVERALL_SOS)
        ?? safeLower(sessionStorage.getItem('activeWorkspaceDb') || user?.dbName).includes('marico')
    )
    const comparisonTab = ['brand', 'location', 'month', 'category'].includes(dimension)
    const setComparisonPlatforms = values => setPlatformSelections(prev => ({ ...prev, [dimension]: values }))
    const collapsedPlatforms = collapsedByTab[dimension] || {}
    const brandLayout = layoutsByTab[dimension] || 'table'
    const [localPlatformFilter, setLocalPlatformFilter] = useState('All')
    const [skuPlatformFilter, setSkuPlatformFilter] = useState('All')
    const [toastMessage, setToastMessage] = useState('');
    const [sortConfig, setSortConfig] = useState({ key: null, direction: 'desc' });

    const handleSort = (kpiKey) => {
        setSortConfig(prev => {
            if (prev.key === kpiKey) {
                if (prev.direction === 'desc') {
                    return { key: kpiKey, direction: 'asc' };
                } else if (prev.direction === 'asc') {
                    return { key: null, direction: 'desc' };
                }
            }
            return { key: kpiKey, direction: 'desc' };
        });
        setCurrentPage(1);
    };

    useEffect(() => {
        setSortConfig({ key: null, direction: 'desc' });
    }, [dimension]);

    const handleCopy = async (title, value) => {
        try {
            await copyToClipboard(`${title}: ${value}`);
            setToastMessage(`Copied: ${value}`);
            setTimeout(() => setToastMessage(''), 2500);
        } catch (err) {
            console.error('Failed to copy', err);
        }
    };

    const handleLockedKpiClick = useCallback((platformScope, label) => {
        const cleanPlat = platformScope && !isAllEntityIdentifier(platformScope) ? platformScope : 'this platform';
        setToastMessage(`${LOCKED_KPI_MESSAGE} — Unlock ${label} for ${cleanPlat}`);
        setTimeout(() => setToastMessage(''), 3000);
    }, []);

    const handleExportToExcel = () => {
        if (!entities || entities.length === 0) return;

        try {
            const excelRows = entities.map(e => {
                const rowObj = {};
                const dimLabel = currentDimension?.label || 'Entity';
                rowObj[dimLabel] = e.name || e.key || '';

                displayKpis.forEach(kpi => {
                    const label = kpiLabels[kpi.key] || kpi.label;
                    const metricKey = kpi.metricKey || kpi.key;
                    const cellPlatform = getEntityPlatformScope(e, kpi.platform);
                    if (isLockedSalesKpi({ isPrestige, kpiKey: metricKey, platformScope: cellPlatform })) {
                        rowObj[label] = LOCKED_KPI_MESSAGE;
                        rowObj[`${label} (Change)`] = '-';
                        return;
                    }
                    const cell = e.data?.[kpi.key];
                    const val = getFullDisplayValue(metricKey, cell);
                    rowObj[label] = val;

                    if (cell?.delta?.value) {
                        const dirSymbol = cell.delta.dir === 'flat' ? '' : cell.delta.dir === 'up' ? '+' : '-';
                        rowObj[`${label} (Change)`] = `${dirSymbol}${cell.delta.value}`;
                    } else {
                        rowObj[`${label} (Change)`] = '-';
                    }
                });

                return rowObj;
            });

            const workbook = XLSX.utils.book_new();
            const worksheet = XLSX.utils.json_to_sheet(excelRows);
            const sheetName = `${(currentDimension?.label || 'Platform').replace(/[\s\\/?*[\]:]+/g, '_')}_Overview`.slice(0, 31);
            XLSX.utils.book_append_sheet(workbook, worksheet, sheetName);

            const colWidths = {};
            excelRows.forEach(row => {
                Object.keys(row).forEach(key => {
                    const len = String(row[key] || '').length;
                    colWidths[key] = Math.max(colWidths[key] || key.length, len);
                });
            });
            worksheet['!cols'] = Object.keys(colWidths).map(key => ({
                wch: Math.min(Math.max(colWidths[key] + 3, 12), 40)
            }));

            const fileName = `${(currentDimension?.label || 'Platform').replace(/[\s\\/?*[\]:]+/g, '_')}_Overview_${dimension}_${dayjs().format('YYYYMMDD_HHmmss')}.xlsx`;
            XLSX.writeFile(workbook, fileName);

            setToastMessage('Exported to Excel successfully!');
            setTimeout(() => setToastMessage(''), 2500);
        } catch (err) {
            console.error('[PlatformOverviewNew] Excel export error:', err);
        }
    };

    // Keep local platform filters in sync when globalPlatform changes from top global header dropdown
    useEffect(() => {
        if (globalPlatform) {
            const platVal = Array.isArray(globalPlatform)
                ? (globalPlatform.length === 1 ? globalPlatform[0] : (globalPlatform.includes('All') ? 'All' : globalPlatform.join(',')))
                : globalPlatform;
            setLocalPlatformFilter(platVal || 'All');
            setSkuPlatformFilter(platVal || 'All');
        }
    }, [globalPlatform]);

    const effectivePlatform = useMemo(() => {
        if (globalPlatform && globalPlatform !== 'All') {
            return Array.isArray(globalPlatform) ? globalPlatform.join(',') : globalPlatform;
        }
        return 'All';
    }, [globalPlatform]);

    const brandPlatformOptions = useMemo(() => {
        const scope = effectivePlatform.toLowerCase().split(',').map(p => p.trim())
        const seen = new Set()
        const filtered = (globalPlatforms || []).filter(platform => {
            const name = platform.trim().toLowerCase()
            if (!name || name === 'all' || seen.has(name) || user?.tabPermissions?.[`platform_${name}`] === false) return false
            seen.add(name)
            return scope.includes('all') || scope.includes(name)
        })
        return isPrestige ? orderPlatformsWithAmazonFirst(filtered) : filtered
    }, [effectivePlatform, globalPlatforms, user, isPrestige])
    const chosenBrandPlatforms = useMemo(() => {
        const selected = platformSelections[dimension] ?? brandPlatformOptions
        const chosen = new Set(selected.map(p => p.toLowerCase()))
        return brandPlatformOptions.filter(p => chosen.has(p.toLowerCase()))
    }, [brandPlatformOptions, dimension, platformSelections])
    const comparedPlatforms = comparisonTab && chosenBrandPlatforms.length > 1 ? chosenBrandPlatforms : null

    const activeTabPlatformScope = dimension === 'sku'
        ? (skuPlatformFilter !== 'All' ? skuPlatformFilter : effectivePlatform)
        : comparisonTab
            ? (chosenBrandPlatforms.length === 1 ? chosenBrandPlatforms[0] : effectivePlatform)
            : (dimension !== 'platform'
                ? (localPlatformFilter !== 'All' ? localPlatformFilter : effectivePlatform)
                : effectivePlatform)

    const getEntityPlatformScope = useCallback((entity, kpiPlatform) => {
        if (kpiPlatform) return kpiPlatform;
        if (dimension !== 'platform') return activeTabPlatformScope;
        if (isAllEntityIdentifier(entity?.key) || isAllEntityIdentifier(entity?.name)) return 'All';
        return entity?.key || entity?.name || 'All';
    }, [dimension, activeTabPlatformScope]);

    // Determine the active platform filter for non-platform, non-sku dimensions
    // (Brand, Category, Month now use a platform dropdown instead of channel)
    const activePlatformFilter = comparisonTab ? (chosenBrandPlatforms.length === 1 && dimension !== 'brand' ? chosenBrandPlatforms[0] : effectivePlatform) : (dimension !== 'platform' && dimension !== 'sku')
        ? (localPlatformFilter !== 'All' ? localPlatformFilter : effectivePlatform)
        : (dimension === 'sku')
            ? (skuPlatformFilter !== 'All' ? skuPlatformFilter : effectivePlatform)
            : effectivePlatform;

    // Derive isEcom / isQuick from the selected platform name
    const isEcom = activePlatformFilter !== 'All' && isEcomPlatform(activePlatformFilter);
    const isQuick = activePlatformFilter !== 'All' && isQcomPlatform(activePlatformFilter);

    // For SKU dimension: determine if selected platform is qcom
    const isSkuQcom = dimension === 'sku' && activePlatformFilter !== 'All' && isQcomPlatform(activePlatformFilter);

    const isPidilite = useMemo(() => {
        try {
            const storedUser = JSON.parse(sessionStorage.getItem('user') || sessionStorage.getItem('kiryana_user') || '{}');
            return storedUser?.dbName?.toLowerCase() === 'pidilite';
        } catch {
            return false;
        }
    }, []);

    // Filter out unwanted KPIs
    const filteredKpis = useMemo(() => {
        if (dimension === 'brand' && chosenBrandPlatforms.length) {
            return KPIS.filter(kpi => {
                if (['categorySize', 'marketShare'].includes(kpi.key)) return false
                if (kpi.key === 'buyBoxPct') return chosenBrandPlatforms.some(isBuyBoxPlatform)
                if (kpi.key === 'deliveryTime') return chosenBrandPlatforms.some(isEcomPlatform)
                if (kpi.key === 'cpm' && chosenBrandPlatforms.length === 1) return !isEcomPlatform(chosenBrandPlatforms[0])
                if (kpi.key === 'cpc' && chosenBrandPlatforms.length === 1) return isPidilite || !isQcomPlatform(chosenBrandPlatforms[0])
                if (isPrestige && isPrestigeHiddenKpi(kpi.key)) return false
                if (isDrl && isDrlHiddenKpi(kpi.key)) return false
                return true
            })
        }
        let baseKpis = KPIS;
        const activePlat = dimension === 'sku' ? skuPlatformFilter : activePlatformFilter;
        const allowBuyBox = isBuyBoxPlatform(activePlat);

        if (dimension === 'platform' || !allowBuyBox) {
            baseKpis = baseKpis.filter(k => k.key !== 'buyBoxPct');
        }
        if (dimension === 'platform') {
            baseKpis = baseKpis.filter(k => k.key !== 'deliveryTime');
            if (useWeightedSos) {
                baseKpis = baseKpis.map(k => k.key === 'overall_sov' ? { ...k, label: WEIGHTED_OVERALL_SOS } : k);
            }
        }

        if (isEcom) {
            baseKpis = baseKpis.filter(k => k.key !== 'categorySize' && k.key !== 'marketShare' && k.key !== 'cpm');
        } else if (isQuick) {
            baseKpis = baseKpis.filter(k => k.key !== 'buyBoxPct' && k.key !== 'deliveryTime' && (isPidilite ? true : k.key !== 'cpc'));
        } else {
            baseKpis = baseKpis.filter(k => k.key !== 'buyBoxPct' && k.key !== 'deliveryTime');
        }

        if (isPrestige) {
            baseKpis = baseKpis.filter(k => !isPrestigeHiddenKpi(k.key));
        }
        if (isDrl) {
            baseKpis = baseKpis.filter(k => !isDrlHiddenKpi(k.key));
        }
        const isMaricoFourKpiTab = isMarico && ['platform', 'city', 'month', 'category'].includes(dimension);
        const isMaricoSkuTab = isMarico && dimension === 'sku';
        if (isMaricoFourKpiTab) {
            baseKpis = baseKpis.filter(k => k.key !== 'marketShare' && k.key !== 'categorySize');
        } else if (isMaricoSkuTab) {
            baseKpis = baseKpis.filter(k => k.key !== 'marketShare' && k.key !== 'categorySize' && k.key !== 'catSizeMrp' && k.key !== 'catSizeAsp');
        } else {
            baseKpis = baseKpis.filter(k => !['mktShareMrp', 'mktShareAsp', 'catSizeMrp', 'catSizeAsp'].includes(k.key));
        }

        if (dimension === 'location') {
            return baseKpis.filter(k => !PM_KPIS.includes(k.key) && k.key !== 'shareOfVolume' && k.key !== 'organic_sov' && k.key !== 'overall_sov');
        }
        if (dimension === 'sku') {
            return baseKpis.filter(k => {
                if (k.key === 'categorySize' || k.key === 'shareOfVolume' || k.key === 'ad_sov' || k.key === 'organic_sov' || k.key === 'overall_sov') return false;
                // CPM is never shown at SKU level
                if (k.key === 'cpm') return false;
                // Spend/Conversion/CPC are ecom-only at SKU level
                if (isSkuQcom && SKU_ECOM_ONLY_KPIS.includes(k.key)) {
                    if (isPidilite && k.key === 'cpc') return true;
                    return false;
                }
                return true;
            });
        }
        if (dimension === 'brand') return baseKpis.filter(k => k.key !== 'categorySize' && k.key !== 'marketShare');
        return baseKpis;
    }, [dimension, activePlatformFilter, skuPlatformFilter, isEcom, isQuick, isSkuQcom, isPidilite, isPrestige, isDrl, isMarico, chosenBrandPlatforms, useWeightedSos]);

    const defaultKpiKeys = useMemo(() => {
        let base = [...BASE_DEFAULT_KPI_KEYS];
        if (isPrestige) {
            base = base.filter(k => !isPrestigeHiddenKpi(k));
        }
        if (isDrl) {
            base = base.filter(k => !isDrlHiddenKpi(k));
        }
        const isMaricoFourKpiTab = isMarico && ['platform', 'city', 'month', 'category'].includes(dimension);
        const isMaricoSkuTab = isMarico && dimension === 'sku';
        if (isMaricoFourKpiTab) {
            base = base.filter(k => k !== 'marketShare' && k !== 'categorySize');
        } else if (isMaricoSkuTab) {
            base = base.filter(k => k !== 'marketShare' && k !== 'categorySize' && k !== 'catSizeMrp' && k !== 'catSizeAsp');
        } else {
            base = base.filter(k => !['mktShareMrp', 'mktShareAsp', 'catSizeMrp', 'catSizeAsp'].includes(k));
        }
        const activePlat = dimension === 'sku' ? skuPlatformFilter : activePlatformFilter;
        const allowBuyBox = isBuyBoxPlatform(activePlat);

        if (dimension === 'location') {
            return base.filter(k => !PM_KPIS.includes(k) && k !== 'shareOfVolume' && k !== 'organic_sov' && k !== 'overall_sov');
        }

        if (dimension === 'platform') {
            if (isEcom) base = base.filter(k => k !== 'categorySize' && k !== 'marketShare' && k !== 'cpm');
            else if (isQuick) {
                if (!isPidilite) base = base.filter(k => k !== 'cpc');
            }
        } else {
            if (isEcom) {
                if (allowBuyBox) base.push('buyBoxPct');
                base = base.filter(k => k !== 'cpm');
            } else if (isQuick) {
                if (!isPidilite) base = base.filter(k => k !== 'cpc');
            } else {
                if (allowBuyBox) base.push('buyBoxPct');
            }
        }

        if (dimension === 'sku') {
            let skuBase = base.filter(k => k !== 'categorySize' && k !== 'shareOfVolume' && k !== 'ad_sov' && k !== 'organic_sov' && k !== 'overall_sov' && k !== 'cpm');
            if (!allowBuyBox) skuBase = skuBase.filter(k => k !== 'buyBoxPct');
            if (isSkuQcom) {
                skuBase = skuBase.filter(k => isPidilite && k === 'cpc' ? true : !SKU_ECOM_ONLY_KPIS.includes(k));
            }
            return skuBase;
        }
        if (dimension === 'brand') {
            let brandBase = base.filter(k => k !== 'categorySize' && k !== 'marketShare');
            if (!allowBuyBox) brandBase = brandBase.filter(k => k !== 'buyBoxPct');
            return brandBase;
        }
        if (!allowBuyBox) base = base.filter(k => k !== 'buyBoxPct');
        return base;
    }, [dimension, activePlatformFilter, skuPlatformFilter, isEcom, isQuick, isSkuQcom, isPidilite, isPrestige, isDrl]);

    const [glanceKpis, setGlanceKpis] = useState(() => {
        return BASE_DEFAULT_KPI_KEYS.filter(k => {
            if (isPrestigeAccount() && isPrestigeHiddenKpi(k)) return false;
            if (isDrlAccount() && isDrlHiddenKpi(k)) return false;
            return true;
        });
    });

    useEffect(() => {
        if (isPrestige || isDrl) {
            const isHidden = (k) => (isPrestige && isPrestigeHiddenKpi(k)) || (isDrl && isDrlHiddenKpi(k));
            setGlanceKpis(prev => prev.filter(k => !isHidden(k)));
            setAdvancedFilters(prev => ({
                ...prev,
                kpis: (prev.kpis || []).filter(k => !isHidden(k))
            }));
        }
    }, [isPrestige, isDrl]);
    const [isFilterModalOpen, setIsFilterModalOpen] = useState(false)
    const navigate = useNavigate()
    const [currentPage, setCurrentPage] = useState(1)
    const pageSize = 50
    const [apiLoading, setApiLoading] = useState(true)
    const [apiError, setApiError] = useState(null)
    const [isRetrying, setIsRetrying] = useState(false)
    const [productOptions] = useState([])
    const [advancedFilters, setAdvancedFilters] = useState({
        brands: [],
        categories: [],
        platforms: [],
        subBrands: [],
        skus: [],
        sapCodes: [],
        skuName: '',
        skuCode: '',
        msl: '0',
        kpis: defaultKpiKeys,
        filterLogic: 'OR',
    })
    const fetchIdRef = useRef(0)

    // Reset advanced filters when global filters are reset to defaults
    useEffect(() => {
        const isGlobalPlatformReset = globalPlatform === "All" || (Array.isArray(globalPlatform) && globalPlatform.includes("All")) || globalPlatform === "";
        const isGlobalBrandReset = selectedBrand === "All";
        const isGlobalCategoryReset = selectedCategory === "All";
        const isGlobalLocationReset = selectedLocation === "All";
        const isGlobalSubBrandReset = selectedSubBrand === "All" || (Array.isArray(selectedSubBrand) && selectedSubBrand.includes("All")) || !selectedSubBrand;

        if (isGlobalPlatformReset && isGlobalBrandReset && isGlobalCategoryReset && isGlobalLocationReset && isGlobalSubBrandReset) {
            setPlatformSelections({});
            setAdvancedFilters(prev => ({
                ...prev,
                brands: [],
                categories: [],
                platforms: [],
                subBrands: [],
                skus: [],
                sapCodes: [],
                skuName: '',
                skuCode: '',
                msl: '0',
                filterLogic: 'OR',
            }));
        }
    }, [globalPlatform, selectedBrand, selectedCategory, selectedLocation, selectedSubBrand]);

    // Update glanceKpis when defaultKpiKeys change
    useEffect(() => {
        setGlanceKpis(defaultKpiKeys);
    }, [defaultKpiKeys]);

    // Keep glanceKpis in sync with dimension switch & platform changes
    useEffect(() => {
        if (dimension === 'location') {
            setGlanceKpis(prev => prev.filter(k => !PM_KPIS.includes(k) && k !== 'shareOfVolume' && k !== 'organic_sov' && k !== 'overall_sov'));
        } else if (dimension === 'sku') {
            setGlanceKpis(prev => {
                let next = prev.filter(k => k !== 'categorySize' && k !== 'shareOfVolume' && k !== 'ad_sov' && k !== 'organic_sov' && k !== 'overall_sov' && k !== 'cpm');
                if (isSkuQcom) {
                    next = next.filter(k => isPidilite && k === 'cpc' ? true : !SKU_ECOM_ONLY_KPIS.includes(k));
                }
                return next;
            });
        } else if (dimension === 'brand') {
            setGlanceKpis(prev => {
                let next = prev.filter(k => k !== 'categorySize' && k !== 'marketShare' && k !== 'buyBoxPct');
                if (!next.includes('spend')) next.push('spend');
                if (!next.includes('conversion')) next.push('conversion');
                if (isEcom) {
                    next = next.filter(k => k !== 'cpm');
                    if (!next.includes('cpc')) next.push('cpc');
                } else if (isQuick) {
                    next = next.filter(k => k !== 'deliveryTime' && (isPidilite ? true : k !== 'cpc'));
                    if (!next.includes('cpm')) next.push('cpm');
                    if (isPidilite && !next.includes('cpc')) next.push('cpc');
                } else {
                    next = next.filter(k => k !== 'deliveryTime');
                    if (isBuyBoxPlatform(activePlatformFilter)) {
                        if (!next.includes('buyBoxPct')) next.push('buyBoxPct');
                    } else {
                        next = next.filter(k => k !== 'buyBoxPct');
                    }
                    if (!next.includes('cpc')) next.push('cpc');
                    if (!next.includes('cpm')) next.push('cpm');
                }
                return next;
            });
        }
    }, [dimension, activePlatformFilter, skuPlatformFilter, isEcom, isQuick, isSkuQcom, isPidilite]);

    const filterKey = useMemo(() => {
        let reqPlatform;
        if (dimension === 'sku') {
            reqPlatform = skuPlatformFilter !== 'All' ? skuPlatformFilter : effectivePlatform;
        } else if (comparisonTab) {
            reqPlatform = chosenBrandPlatforms.length === 1 ? chosenBrandPlatforms[0] : effectivePlatform
        } else if (dimension !== 'platform') {
            reqPlatform = localPlatformFilter !== 'All' ? localPlatformFilter : effectivePlatform;
        } else {
            reqPlatform = effectivePlatform;
        }
        const reqBrand = advancedFilters.brands?.length > 0 ? advancedFilters.brands.join(',')
            : (selectedBrand && selectedBrand !== 'All' ? (Array.isArray(selectedBrand) ? selectedBrand.join(',') : selectedBrand) : '');
        const reqCategory = advancedFilters.categories?.length > 0 ? advancedFilters.categories.join(',')
            : (selectedCategory === 'All' ? 'All' : (Array.isArray(selectedCategory) ? selectedCategory.join(',') : selectedCategory));
        const reqStartDate = timeStart ? timeStart.format('YYYY-MM-DD') : '';
        const reqEndDate = timeEnd ? timeEnd.format('YYYY-MM-DD') : '';
        const reqCompareStart = compareStart ? compareStart.format('YYYY-MM-DD') : '';
        const reqCompareEnd = compareEnd ? compareEnd.format('YYYY-MM-DD') : '';
        const reqLocation = selectedLocation === 'All' ? 'All' : (Array.isArray(selectedLocation) ? selectedLocation.join(',') : selectedLocation);

        const reqChannel = selectedChannel === 'All' ? undefined : selectedChannel;
        const reqSapCode = advancedFilters.sapCodes?.length > 0 ? advancedFilters.sapCodes.join(',') : '';
        const reqSubBrand = advancedFilters.subBrands?.length > 0
            ? advancedFilters.subBrands.join(',')
            : (selectedSubBrand === 'All' ? 'All' : (Array.isArray(selectedSubBrand) ? selectedSubBrand.join(',') : selectedSubBrand));

        return JSON.stringify({
            dimension,
            reqPlatform,
            comparePlatforms: comparedPlatforms || undefined,
            reqBrand,
            reqCategory,
            reqLocation,
            reqChannel,
            reqSubBrand,
            reqStartDate,
            reqEndDate,
            reqCompareStart,
            reqCompareEnd,
            reqSapCode,
            skuPlatformFilter: dimension === 'sku' ? (skuPlatformFilter !== 'All' ? skuPlatformFilter : effectivePlatform) : undefined,
            localPlatformFilter: (!comparisonTab && dimension !== 'platform' && dimension !== 'sku') ? (localPlatformFilter !== 'All' ? localPlatformFilter : effectivePlatform) : undefined,
            drlSource: isDrl ? drlSource : undefined,
            advancedFilters: {
                subBrands: advancedFilters.subBrands,
                skuName: advancedFilters.skuName,
                skuCode: advancedFilters.skuCode,
                sapCodes: advancedFilters.sapCodes,
                filterLogic: advancedFilters.filterLogic,
                msl: advancedFilters.msl
            },
            selectedMsl,
            selectedSubBrand
        });
    }, [dimension, effectivePlatform, selectedBrand, selectedCategory, selectedLocation, selectedChannel, timeStart, timeEnd, compareStart, compareEnd, localPlatformFilter, advancedFilters, skuPlatformFilter, selectedMsl, selectedSubBrand, isDrl, drlSource, comparedPlatforms, chosenBrandPlatforms]);

    const waitingForBrandData = comparisonTab && apiData.brandFilterKey !== filterKey

    // Fetch data from backend API when filters change (stable version)
    const requestController = useRef(null)
    const fetchDimensionData = useCallback(async (currentFetchId) => {
        const endpoint = DIMENSION_API_MAP[dimension]
        if (!endpoint) return

        requestController.current?.abort()
        const controller = new AbortController()
        requestController.current = controller
        setApiError(null)
        try {
            const parsed = JSON.parse(filterKey);
            const skuCodeVal = parsed.reqSapCode || (parsed.advancedFilters.skuCode ? (Array.isArray(parsed.advancedFilters.skuCode) ? parsed.advancedFilters.skuCode.join(',') : parsed.advancedFilters.skuCode) : undefined);
            const params = {
                platform: parsed.reqPlatform === 'All' ? undefined : parsed.reqPlatform,
                brand: parsed.reqBrand || undefined,
                category: parsed.reqCategory === 'All' ? undefined : parsed.reqCategory,
                channel: parsed.reqChannel || undefined,
                location: parsed.reqLocation === 'All' ? undefined : parsed.reqLocation,
                subBrand: parsed.reqSubBrand === 'All' ? undefined : parsed.reqSubBrand,
                startDate: parsed.reqStartDate || undefined,
                endDate: parsed.reqEndDate || undefined,
                compareStartDate: compareStart ? compareStart.format('YYYY-MM-DD') : undefined,
                compareEndDate: compareEnd ? compareEnd.format('YYYY-MM-DD') : undefined,
                skuName: parsed.advancedFilters.skuName || undefined,
                skuCode: skuCodeVal || undefined,
                sapCode: parsed.reqSapCode || undefined,
                filterLogic: parsed.advancedFilters.filterLogic || 'OR',
                drlSource: isDrl ? parsed.drlSource : undefined,
                msl: (parsed.selectedMsl && parsed.selectedMsl !== 'All') ? (Array.isArray(parsed.selectedMsl) ? parsed.selectedMsl.join(',') : parsed.selectedMsl) : (parsed.advancedFilters.msl === '1' ? '1' : undefined)
            };

            console.log(`[PlatformOverviewNew] Fetching ${dimension} data`, params)
            if (parsed.comparePlatforms) {
                params.breakdown = 'platform'
                params.platform = parsed.comparePlatforms.join(',')
            }
            const { data: rows } = await axiosInstance.get(endpoint, {
                params, timeout: parsed.comparePlatforms ? 180000 : 60000, signal: controller.signal
            })

            // Only update state if this is still the most recent fetch
            if (currentFetchId !== fetchIdRef.current) return;

            setApiData(prev => ({
                ...prev,
                ...(comparisonTab && { brandFilterKey: filterKey }),
                [dimension]: Array.isArray(rows) ? rows : []
            }))
        } catch (err) {
            if (currentFetchId === fetchIdRef.current) {
                console.error(`[PlatformOverviewNew] API error:`, err.message)
                setApiError(err.message || `Failed to load ${dimension} data`)
                setApiData(prev => ({ ...prev, ...(comparisonTab && { brandFilterKey: filterKey }), [dimension]: null }))
            }
        } finally {
            if (currentFetchId === fetchIdRef.current) {
                setApiLoading(false)
            }
        }
    }, [dimension, filterKey, compareStart, compareEnd, isDrl]);

    // Use a ref so the effect doesn't re-fire when fetchDimensionData is recreated
    const fetchDimensionDataRef = useRef(fetchDimensionData);
    useEffect(() => {
        fetchDimensionDataRef.current = fetchDimensionData
    }, [fetchDimensionData])

    // Ref to track last fetched filter key without triggering re-render loops
    const lastFetchedKeyRef = useRef(null);

    // Trigger API fetch when filterKey changes
    useEffect(() => {
        if (!selectedChannel || !selectedLocation) return;

        if (lastFetchedKeyRef.current === filterKey) {
            return;
        }

        setApiLoading(true);
        if (comparisonTab) setCurrentPage(1);
        // Clear old dimension data so previous response never renders while loading
        setApiData(prev => ({ ...prev, [dimension]: undefined }));

        const currentFetchId = ++fetchIdRef.current;
        const timer = setTimeout(() => {
            if (currentFetchId !== fetchIdRef.current) {
                return;
            }

            lastFetchedKeyRef.current = filterKey;
            fetchDimensionDataRef.current(currentFetchId);
        }, 50);

        return () => {
            clearTimeout(timer)
            requestController.current?.abort()
            ++fetchIdRef.current
            lastFetchedKeyRef.current = null
        };
    }, [filterKey, selectedChannel, selectedLocation, dimension]);

    // Manual retry handler
    const handleRetry = async () => {
        setIsRetrying(true);
        setApiLoading(true);
        setApiError(null);
        setApiData(prev => ({ ...prev, [dimension]: undefined }));
        lastFetchedKeyRef.current = null;
        const currentFetchId = ++fetchIdRef.current;
        await fetchDimensionDataRef.current(currentFetchId);
        setIsRetrying(false);
    };
    const retryFetch = handleRetry;

    // Handle filter apply from modal
    // Handle filter apply from modal (segment-specific filter)
    const handleApplyFilters = (filters) => {
        if (comparisonTab) {
            setComparisonPlatforms(filters.platforms || [])
            setAdvancedFilters({ ...filters, platforms: advancedFilters.platforms })
        } else {
            setAdvancedFilters(filters)
        }
        setGlanceKpis(filters.kpis);
    };
    // Count active dimension filters
    const activeDimensionFilters = [
        advancedFilters.brands?.length > 0,
        advancedFilters.categories?.length > 0,
        comparisonTab ? chosenBrandPlatforms.length > 0 : advancedFilters.platforms?.length > 0,
        advancedFilters.subBrands?.length > 0,
        advancedFilters.skus?.length > 0,
        advancedFilters.sapCodes?.length > 0,
        advancedFilters.skuName?.length > 0,
        advancedFilters.skuCode?.length > 0,
        advancedFilters.msl === '1',
    ].filter(Boolean).length

    const currentDimension = DIMENSION_META[dimension] || DIMENSION_META.platform
    // Get selected KPIs in display order
    const selectedKpis = filteredKpis.filter(k => glanceKpis.includes(k.key))
    const kpiCount = selectedKpis.length
    const displayKpis = comparedPlatforms ? comparedPlatforms.flatMap(platform => {
        const summary = dimension === 'location' ? citySummaryKpis : summaryKpis
        const metrics = brandLayout === 'table' && collapsedPlatforms[platform] !== false ? summary : selectedKpis
        return metrics.map(kpi => ({
            key: platformMetricKey(platform, kpi.key),
            metricKey: kpi.key,
            metricLabel: kpi.label,
            label: `${kpi.label} · ${platform}`,
            platform
        }))
    }) : selectedKpis

    const brandSortVisible = displayKpis.some(kpi => kpi.key === sortConfig.key)
    useEffect(() => {
        if (comparisonTab && sortConfig.key && !brandSortVisible) {
            setSortConfig({ key: null, direction: 'desc' })
        }
    }, [dimension, sortConfig.key, brandSortVisible])

    // Build entities from API data only — NO hardcoded fallback
    const entities = useMemo(() => {
        const rawApiEntities = waitingForBrandData ? undefined : apiData[dimension]

        let result = []
        if (rawApiEntities && rawApiEntities.length > 0) {
            // Use real API data
            result = rawApiEntities.map((apiEntity, idx) => {
                const key = (apiEntity.key || apiEntity.label || `entity-${idx}`).toLowerCase()
                const name = apiEntity.label || apiEntity.key || `Entity ${idx + 1}`
                const logoSrc = apiEntity.logo || PLATFORM_LOGOS[key] || null
                const color = PLATFORM_COLORS[key] || ENTITY_COLORS[idx % ENTITY_COLORS.length]
                return {
                    key,
                    name,
                    logoSrc,
                    color,
                    offtakeShare: apiEntity.offtakeShare,
                    page_url: apiEntity.page_url || null,
                    data: mapApiEntityToFrontend(apiEntity, dimension)
                }
            })
        }

        // Check if user has any platform restriction in their tabPermissions
        const ALL_ROW_IDENTIFIERS = ALL_ENTITY_IDENTIFIERS;
        let hasRestrictedPlatforms = false;
        try {
            const storedUser = JSON.parse(sessionStorage.getItem('user') || sessionStorage.getItem('kiryana_user') || '{}');
            const tabPerms = storedUser?.tabPermissions || {};
            hasRestrictedPlatforms = Object.keys(tabPerms).some(
                key => key.startsWith('platform_') && tabPerms[key] === false
            );
        } catch { /* ignore */ }

        // When dimension is 'platform' and a specific platform is selected,
        // only show the selected platform rows (remove the 'All' row)
        if (dimension === 'platform' && globalPlatform && globalPlatform !== 'All') {
            const selectedPlatforms = Array.isArray(globalPlatform)
                ? globalPlatform.map(p => p.toLowerCase())
                : globalPlatform.split(',').map(p => p.trim().toLowerCase())

            result = result.filter(e => {
                const entityKey = e.key.toLowerCase()
                const entityName = e.name.toLowerCase()
                // Exclude the 'All' row when a specific platform is selected
                if (ALL_ROW_IDENTIFIERS.includes(entityKey) || ALL_ROW_IDENTIFIERS.includes(entityName)) return false
                // Keep rows matching selected platforms
                return selectedPlatforms.some(p => entityKey.includes(p) || entityName.includes(p) || p.includes(entityKey))
            })
        } else if (dimension === 'platform' && hasRestrictedPlatforms) {
            // Even if globalPlatform is 'All', hide the 'All' aggregate row
            // when the user does not have access to all platforms
            result = result.filter(e => {
                const entityKey = e.key.toLowerCase()
                const entityName = e.name.toLowerCase()
                return !ALL_ROW_IDENTIFIERS.includes(entityKey) && !ALL_ROW_IDENTIFIERS.includes(entityName)
            })
        }

        // Apply sorting based on sortConfig or default brand sort
        if (sortConfig.key) {
            const allRows = result.filter(e => {
                const k = e.key.toLowerCase();
                const n = e.name.toLowerCase();
                return ALL_ROW_IDENTIFIERS.includes(k) || ALL_ROW_IDENTIFIERS.includes(n);
            });
            const otherRows = result.filter(e => {
                const k = e.key.toLowerCase();
                const n = e.name.toLowerCase();
                return !ALL_ROW_IDENTIFIERS.includes(k) && !ALL_ROW_IDENTIFIERS.includes(n);
            });

            const resolveEntityCellSortVal = (entity, sortKey) => {
                const kpiObj = displayKpis.find(k => k.key === sortKey);
                const metricKey = kpiObj?.metricKey || sortKey;
                const cellPlatform = getEntityPlatformScope(entity, kpiObj?.platform);
                if (isLockedSalesKpi({ isPrestige, kpiKey: metricKey, platformScope: cellPlatform })) {
                    return null;
                }
                return parseKpiValue(entity.data?.[sortKey]);
            };

            otherRows.sort((a, b) => {
                const valA = resolveEntityCellSortVal(a, sortConfig.key);
                const valB = resolveEntityCellSortVal(b, sortConfig.key);

                if (valA === null && valB === null) return 0;
                if (valA === null) return 1;
                if (valB === null) return -1;

                return sortConfig.direction === 'asc' ? valA - valB : valB - valA;
            });

            result = [...allRows, ...otherRows];
        } else if (dimension === 'platform' && isPrestige) {
            result = orderPlatformsWithAmazonFirst(result, (e) => [e.key, e.name]);
        } else if (dimension === 'brand') {
            result.sort((a, b) => {
                const valA = parseKpiValue(a.data?.marketShare) ?? 0;
                const valB = parseKpiValue(b.data?.marketShare) ?? 0;
                return valB - valA;
            });
        } else if (dimension === 'sku') {
            const allRows = result.filter(e => {
                const k = e.key.toLowerCase();
                const n = e.name.toLowerCase();
                return ALL_ROW_IDENTIFIERS.includes(k) || ALL_ROW_IDENTIFIERS.includes(n);
            });
            const otherRows = result.filter(e => {
                const k = e.key.toLowerCase();
                const n = e.name.toLowerCase();
                return !ALL_ROW_IDENTIFIERS.includes(k) && !ALL_ROW_IDENTIFIERS.includes(n);
            });

            otherRows.sort((a, b) => {
                const valA = parseKpiValue(a.data?.availability) ?? parseKpiValue(a.data?.wtOsa);
                const valB = parseKpiValue(b.data?.availability) ?? parseKpiValue(b.data?.wtOsa);

                if (valA === null && valB === null) return 0;
                if (valA === null) return 1;
                if (valB === null) return -1;

                return valB - valA;
            });

            result = [...allRows, ...otherRows];
        }

        return result
    }, [apiData, dimension, globalPlatform, localPlatformFilter, skuPlatformFilter, sortConfig, waitingForBrandData, isPrestige, displayKpis, getEntityPlatformScope])


    // Pagination logic
    const totalPages = Math.ceil(entities.length / pageSize)
    const paginatedEntities = useMemo(() => {
        return entities.slice((currentPage - 1) * pageSize, currentPage * pageSize)
    }, [entities, currentPage, pageSize])

    const mergedLockGrid = useMemo(() => {
        if (!isPrestige || dimension === 'brand' || comparedPlatforms) {
            return buildMergedLockGrid(0, 0, () => false);
        }
        return buildMergedLockGrid(
            paginatedEntities.length,
            selectedKpis.length,
            (r, c) => isLockedSalesKpi({
                isPrestige,
                kpiKey: selectedKpis[c]?.key,
                platformScope: getEntityPlatformScope(paginatedEntities[r]),
            })
        );
    }, [isPrestige, dimension, comparedPlatforms, paginatedEntities, selectedKpis, getEntityPlatformScope])

    return (
        <>
            <div>
                {/* SECTION 2: Performance Matrix - Wrapped in PowerBI Container */}
                <SectionWrapper
                    title={`${currentDimension.label} Overview`}
                    icon={currentDimension.icon}
                    chip={`${entities.length} ${currentDimension.label} × ${kpiCount} KPIs`}
                    headerRight={
                        <div className="flex items-center gap-2 sm:gap-3 flex-wrap">
                            {/* DRL Source Toggle (Portal vs Buymore vs Combined) */}
                            {isDrl && (
                                <div className="flex items-center gap-1 p-1 bg-amber-50/90 rounded-xl border border-amber-200/80 shadow-xs">
                                    <span className="text-[10px] font-bold text-amber-800 px-1.5 uppercase tracking-wider hidden xs:inline">Source:</span>
                                    <button
                                        type="button"
                                        onClick={() => handleDrlSourceChange('rk')}
                                        className={cn(
                                            'px-2.5 py-1 rounded-lg text-xs font-bold transition-all cursor-pointer',
                                            drlSource === 'rk' || drlSource === 'portal'
                                                ? 'bg-amber-600 text-white shadow-sm'
                                                : 'text-amber-800 hover:bg-amber-100/60'
                                        )}
                                        title="Show data from rb_pdp_olap table (Portal)"
                                    >
                                        Portal
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => handleDrlSourceChange('buymore')}
                                        className={cn(
                                            'px-2.5 py-1 rounded-lg text-xs font-bold transition-all cursor-pointer',
                                            drlSource === 'buymore'
                                                ? 'bg-amber-600 text-white shadow-sm'
                                                : 'text-amber-800 hover:bg-amber-100/60'
                                        )}
                                        title="Show data from buymore_rb_pdp_olap table (Buymore)"
                                    >
                                        Buymore
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => handleDrlSourceChange('all')}
                                        className={cn(
                                            'px-2 py-1 rounded-lg text-[11px] font-bold transition-all cursor-pointer',
                                            drlSource === 'all'
                                                ? 'bg-amber-600 text-white shadow-sm'
                                                : 'text-amber-700 hover:bg-amber-100/60'
                                        )}
                                        title="Show combined Portal + Buymore data"
                                    >
                                        Combined
                                    </button>
                                </div>
                            )}
                            {/* SKU dimension: Platform dropdown (single-select) instead of Channel */}
                            {dimension === 'sku' && (
                                <div className="relative flex items-center">
                                    <select
                                        value={skuPlatformFilter === 'All' ? 'All' : (globalPlatforms?.find(p => p.toLowerCase() === (skuPlatformFilter || '').toLowerCase()) || skuPlatformFilter || 'All')}
                                        onChange={(e) => {
                                            setApiLoading(true);
                                            setSkuPlatformFilter(e.target.value);
                                        }}
                                        className="appearance-none bg-indigo-50 border border-indigo-100 text-indigo-700 py-1.5 pl-3 pr-8 rounded-xl outline-none focus:ring-2 focus:ring-indigo-500 font-medium text-xs shadow-sm cursor-pointer transition-all hover:bg-indigo-100/50"
                                        style={{ fontFamily: 'Roboto, sans-serif' }}
                                    >
                                        <option value="All">All Platforms</option>
                                        {(isPrestige ? orderPlatformsWithAmazonFirst(globalPlatforms?.filter(p => p !== 'All')) : globalPlatforms?.filter(p => p !== 'All'))?.map(p => (
                                            <option key={p} value={p}>{p}</option>
                                        ))}
                                    </select>
                                    <ChevronDown className="absolute right-2.5 top-1/2 -translate-y-1/2 text-indigo-500 pointer-events-none" size={14} />
                                </div>
                            )}
                            {comparisonTab && (
                                <BrandPlatformPicker
                                    options={brandPlatformOptions}
                                    selected={chosenBrandPlatforms}
                                    combinedLabel={effectivePlatform === 'All' ? 'All platforms' : effectivePlatform.replaceAll(',', ', ')}
                                    onChange={setComparisonPlatforms}
                                />
                            )}
                            {!comparisonTab && dimension !== 'platform' && dimension !== 'sku' && (
                                <div className="relative flex items-center">
                                    <select
                                        value={localPlatformFilter === 'All' ? 'All' : (globalPlatforms?.find(p => p.toLowerCase() === (localPlatformFilter || '').toLowerCase()) || localPlatformFilter || 'All')}
                                        onChange={(e) => {
                                            setApiLoading(true);
                                            setLocalPlatformFilter(e.target.value);
                                        }}
                                        className="appearance-none bg-blue-50 border border-blue-100 text-blue-700 py-1.5 pl-3 pr-8 rounded-xl outline-none focus:ring-2 focus:ring-blue-500 font-medium text-xs shadow-sm cursor-pointer transition-all hover:bg-blue-100/50"
                                        style={{ fontFamily: 'Roboto, sans-serif' }}
                                    >
                                        <option value="All">All Platforms</option>
                                        {(isPrestige ? orderPlatformsWithAmazonFirst(globalPlatforms?.filter(p => p !== 'All')) : globalPlatforms?.filter(p => p !== 'All'))?.map(p => (
                                            <option key={p} value={p}>{p}</option>
                                        ))}
                                    </select>
                                    <ChevronDown className="absolute right-2.5 top-1/2 -translate-y-1/2 text-blue-500 pointer-events-none" size={14} />
                                </div>
                            )}

                            {/* Dimension Tabs */}
                            <div className="flex items-center gap-1 p-1 bg-slate-100/80 rounded-xl border border-slate-200/50 overflow-x-auto no-scrollbar max-w-full">
                                {Object.entries(DIMENSION_META).map(([key, dim]) => {
                                    const isSelected = dimension === key
                                    const DimIcon = dim.icon
                                    return (
                                        <button
                                            key={key}
                                            onClick={() => {
                                                if (key === dimension) return;
                                                setApiLoading(true);
                                                if (key !== 'sku') setSkuPlatformFilter('All');
                                                if (key === 'month') selectYearToDate();
                                                setDimension(key);
                                            }}
                                            className={cn(
                                                'flex items-center gap-1 sm:gap-2 px-2.5 sm:px-3.5 py-1.5 rounded-lg text-[11px] sm:text-[12px] font-bold transition-all whitespace-nowrap cursor-pointer',
                                                isSelected
                                                    ? 'bg-white text-blue-600 shadow-[0_2px_8px_rgba(0,0,0,0.08)]'
                                                    : 'text-slate-500 hover:text-slate-800'
                                            )}
                                            style={{ fontFamily: 'Roboto, sans-serif' }}
                                        >
                                            <DimIcon size={13} className="flex-shrink-0" />
                                            <span className="hidden xs:inline sm:inline">{dim.label}</span>
                                        </button>
                                    )
                                })}
                            </div>

                            {/* Advanced Filter Modal Trigger */}
                            <motion.button
                                onClick={() => setIsFilterModalOpen(true)}
                                className={cn(
                                    comparisonTab ? 'flex' : 'hidden sm:flex',
                                    'items-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold transition-all duration-200 border',
                                    activeDimensionFilters > 0
                                        ? 'bg-slate-900 text-white border-slate-900 shadow-md'
                                        : 'bg-white text-slate-600 border-slate-200 hover:border-slate-300 hover:shadow-sm'
                                )}
                                whileHover={{ scale: 1.02 }}
                                whileTap={{ scale: 0.98 }}
                            >
                                <SlidersHorizontal size={14} />
                                <span>Filters</span>
                                {activeDimensionFilters > 0 && (
                                    <span className="bg-emerald-500 text-white text-[10px] px-1.5 py-0.5 rounded-full">
                                        {activeDimensionFilters}
                                    </span>
                                )}
                                <span className="bg-slate-200 text-slate-600 text-[10px] px-1.5 py-0.5 rounded-full">
                                    {kpiCount} KPIs
                                </span>
                            </motion.button>

                            {/* Export Excel Download Button */}
                            <motion.button
                                onClick={handleExportToExcel}
                                disabled={!entities || entities.length === 0}
                                className="flex items-center justify-center p-2 rounded-xl bg-white border border-slate-200 hover:border-slate-300 hover:bg-slate-50 text-slate-600 hover:text-slate-900 shadow-sm transition-all duration-200 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                                whileHover={{ scale: 1.05 }}
                                whileTap={{ scale: 0.95 }}
                                title="Export to Excel"
                            >
                                <Download size={15} className="flex-shrink-0" />
                            </motion.button>

                        </div>
                    }
                >
                    {/* Grid Content - Or Error/Loading State */}
                    {apiLoading || waitingForBrandData ? (
                        /* Loading skeleton rows */
                        <div className="space-y-3 overflow-hidden sm:space-y-4 py-3 sm:py-4">
                            {[1, 2, 3, 4].map((i) => (
                                <div key={i} className="flex items-center gap-2 sm:gap-3 px-1 sm:px-2">
                                    <div className="w-48 sm:w-72 flex-shrink-0 flex items-center gap-2 sm:gap-3">
                                        <div className="h-9 w-9 rounded-lg bg-slate-100 animate-pulse" />
                                        <div className="h-4 w-24 bg-slate-100 rounded animate-pulse" />
                                    </div>
                                    {selectedKpis.map(kpi => (
                                        <div key={kpi.key} className="flex-1 min-w-[125px] px-3 py-4 rounded-xl bg-slate-50 border border-slate-100">
                                            <div className="h-4 w-16 mx-auto bg-slate-100 rounded animate-pulse mb-1" />
                                            <div className="h-3 w-10 mx-auto bg-slate-100 rounded animate-pulse" />
                                        </div>
                                    ))}
                                </div>
                            ))}
                        </div>
                    ) : apiError && entities.length === 0 ? (
                        /* Error state with Refresh button */
                        <div className="rounded-2xl bg-slate-50 border border-slate-200 p-8 flex flex-col items-center justify-center min-h-[200px] gap-4">
                            <div className="h-12 w-12 rounded-full bg-white border border-slate-200 flex items-center justify-center shadow-sm">
                                <svg className="h-6 w-6 text-slate-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
                                </svg>
                            </div>
                            <div className="text-center">
                                <h3 className="text-lg font-semibold text-slate-800 mb-1">Failed to load {currentDimension.label} Overview</h3>
                                <p className="text-sm text-slate-500 mb-4">{apiError}</p>
                            </div>
                            <button
                                onClick={retryFetch}
                                disabled={isRetrying}
                                className={`inline-flex items-center gap-2 px-5 py-2.5 rounded-full text-sm font-medium transition-all
                                    ${isRetrying
                                        ? 'bg-slate-100 text-slate-400 cursor-not-allowed'
                                        : 'bg-slate-700 text-white hover:bg-slate-800 shadow-md hover:shadow-lg'
                                    }`}
                            >
                                {isRetrying ? (
                                    <>
                                        <div className="animate-spin rounded-full h-4 w-4 border-2 border-slate-300 border-t-slate-500" />
                                        <span>Retrying...</span>
                                    </>
                                ) : (
                                    <>
                                        <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
                                        </svg>
                                        <span>Refresh</span>
                                    </>
                                )}
                            </button>
                        </div>
                    ) : entities.length === 0 && apiData[dimension] !== undefined ? (
                        /* No data state - only show if fetch completed and returned nothing */
                        <div className="rounded-2xl bg-slate-50 border border-dashed border-slate-200 p-8 flex flex-col items-center justify-center min-h-[150px] gap-2">
                            <p className="text-sm text-slate-400 font-medium">No data available for the current selection</p>
                        </div>
                    ) : dimension === 'brand' || comparedPlatforms ? (
                        <BrandKpiViews
                            entityLabel={currentDimension.label}
                            brands={paginatedEntities}
                            count={entities.length}
                            kpis={selectedKpis}
                            columns={displayKpis}
                            platforms={comparedPlatforms}
                            collapsedPlatforms={collapsedPlatforms}
                            onTogglePlatform={platform => setCollapsedByTab(prev => ({ ...prev, [dimension]: { ...prev[dimension], [platform]: prev[dimension]?.[platform] === false } }))}
                            layout={brandLayout}
                            onLayoutChange={layout => setLayoutsByTab(prev => ({ ...prev, [dimension]: layout }))}
                            sortConfig={sortConfig}
                            onSort={handleSort}
                            onTrend={name => onViewTrends(name, currentDimension.label, drlSource, chosenBrandPlatforms.join(',') || undefined)}
                            onCopy={handleCopy}
                            getFullValue={getFullDisplayValue}
                            comparison={dimension === 'month' ? 'previous month' : compareStart && compareEnd && `${compareStart.format('D MMM YYYY')} – ${compareEnd.format('D MMM YYYY')}`}
                            isPrestige={isPrestige}
                            activePlatform={activeTabPlatformScope}
                            onLockedClick={handleLockedKpiClick}
                        />
                    ) : (
                        /* Normal data grid */
                        <div className="overflow-x-auto no-scrollbar pb-2">
                            <div
                                className={cn(
                                    "grid items-stretch gap-x-1.5 sm:gap-x-2 gap-y-2 sm:gap-y-3 px-1 pb-2 w-full min-w-max",
                                    "[--kpi-min:100px] sm:[--kpi-min:125px]",
                                    dimension === 'sku'
                                        ? "[--entity-col:13rem] sm:[--entity-col:20rem]"
                                        : "[--entity-col:12rem] sm:[--entity-col:18rem]"
                                )}
                                style={{
                                    gridTemplateColumns: selectedKpis.length > 0
                                        ? `var(--entity-col) repeat(${selectedKpis.length}, minmax(var(--kpi-min), 1fr))`
                                        : 'var(--entity-col)'
                                }}
                            >
                                {/* KPI Labels Header - Premium */}
                                <div
                                    style={{ gridColumn: 1, gridRow: 1 }}
                                    className="sticky left-0 z-30 bg-white pr-2 sm:pr-4 pl-1.5 sm:pl-2 mb-1 sm:mb-2 border-r border-slate-200 shadow-[6px_0_10px_-8px_rgba(15,23,42,0.25)] flex items-center justify-between"
                                >
                                    <span className="text-[10px] sm:text-xs font-bold text-slate-400 uppercase tracking-[0.15em]">Entity</span>
                                    {dimension === 'sku' && (
                                        <motion.button
                                            onClick={() => navigate('/compare-skus')}
                                            className="px-3 py-1.5 rounded-xl border border-blue-100 bg-gradient-to-r from-blue-600 to-blue-500 text-[10px] sm:text-[11px] font-bold text-white shadow-[0_4px_12px_rgba(37,99,235,0.2)] hover:shadow-[0_6px_20px_rgba(37,99,235,0.3)] hover:-translate-y-0.5 transition-all uppercase tracking-wider flex items-center gap-1.5 relative overflow-hidden group"
                                            whileHover={{ scale: 1.05 }}
                                            whileTap={{ scale: 0.95 }}
                                        >
                                            <div className="absolute inset-0 bg-white/10 translate-x-[-100%] group-hover:translate-x-[100%] transition-transform duration-700 skew-x-[-20deg]"></div>
                                            <Scale size={13} className="text-blue-100" strokeWidth={2.5} />
                                            <span>Compare SKU</span>
                                        </motion.button>
                                    )}
                                </div>
                                {selectedKpis.map((kpi, colIdx) => {
                                    const isSorted = sortConfig.key === kpi.key;
                                    const isAsc = isSorted && sortConfig.direction === 'asc';
                                    const isDesc = isSorted && sortConfig.direction === 'desc';

                                    return (
                                        <button
                                            key={kpi.key}
                                            style={{ gridColumn: colIdx + 2, gridRow: 1 }}
                                            onClick={() => handleSort(kpi.key)}
                                            className={cn(
                                                'text-center py-2 px-2 mb-1 sm:mb-2 rounded-lg transition-all duration-200 cursor-pointer select-none group flex items-center justify-center gap-1.5 border',
                                                cardSize.minW,
                                                isSorted
                                                    ? 'bg-blue-50/90 border-blue-300 shadow-sm text-blue-700 font-extrabold'
                                                    : 'bg-white border-slate-100/80 shadow-[0_1px_2px_rgba(0,0,0,0.02)] hover:bg-slate-50 hover:border-slate-300 text-slate-500'
                                            )}
                                            title={`Sort by ${kpiLabels[kpi.key] || kpi.label} (${isSorted ? (isDesc ? 'Descending → Click for Ascending' : 'Ascending → Click to Reset') : 'Click to sort Descending'})`}
                                        >
                                            <span className={cn("text-[10px] font-bold uppercase tracking-[0.12em]", isSorted ? "text-blue-700" : "text-slate-500 group-hover:text-slate-800")}>
                                                {kpiLabels[kpi.key] || kpi.label}
                                            </span>
                                            {isSorted ? (
                                                isAsc ? (
                                                    <ArrowUp size={12} className="text-blue-600 flex-shrink-0 stroke-[2.5]" />
                                                ) : (
                                                    <ArrowDown size={12} className="text-blue-600 flex-shrink-0 stroke-[2.5]" />
                                                )
                                            ) : (
                                                <ArrowUpDown size={11} className="text-slate-300 group-hover:text-slate-500 transition-colors flex-shrink-0 opacity-60 group-hover:opacity-100" />
                                            )}
                                        </button>
                                    )
                                })}

                                {/* Entity Rows */}
                                {paginatedEntities.map((e, rowIdx) => {
                                    const gridRow = rowIdx + 2;
                                    return (
                                        <Fragment key={e.key}>
                                            {/* Keep the entity visible while KPI columns scroll behind its opaque surface. */}
                                            <div
                                                style={{ gridColumn: 1, gridRow }}
                                                className="sticky left-0 z-20 bg-white pr-2 sm:pr-4 pl-1.5 sm:pl-2 py-1.5 sm:py-2 min-h-[54px] sm:min-h-[62px] flex items-center gap-1.5 sm:gap-2 rounded-l-xl hover:bg-slate-50/70 transition-colors border-r border-slate-200 shadow-[6px_0_10px_-8px_rgba(15,23,42,0.25)]"
                                            >
                                                {dimension === 'location' ? (
                                                    <div className="h-6 w-6 sm:h-7 sm:w-7 rounded-lg bg-slate-100/80 flex items-center justify-center flex-shrink-0">
                                                        <MapPin size={15} className="text-slate-700" />
                                                    </div>
                                                ) : e.logoSrc ? (
                                                    <div className="h-7 w-7 sm:h-9 sm:w-9 rounded-lg bg-white shadow-sm ring-1 ring-slate-100 flex items-center justify-center overflow-hidden flex-shrink-0">
                                                        <BrandLogo name={e.name} src={e.logoSrc} className="h-5 w-5 sm:h-6 sm:w-6" imgClassName="h-5 w-5 sm:h-6 sm:w-6" />
                                                    </div>
                                                ) : (
                                                    <div
                                                        className="h-7 w-7 sm:h-9 sm:w-9 rounded-lg flex items-center justify-center text-[9px] sm:text-[10px] font-bold text-white shadow-sm flex-shrink-0"
                                                        style={{ background: `linear-gradient(135deg, ${e.color || '#6366f1'}, ${e.color || '#6366f1'}dd)` }}
                                                    >
                                                        {e.name.slice(0, 2).toUpperCase()}
                                                    </div>
                                                )}
                                                <div className="flex flex-col flex-1 overflow-hidden justify-center">
                                                    <span
                                                        className="text-[11px] sm:text-[13px] font-bold text-slate-700 whitespace-nowrap overflow-hidden text-ellipsis"
                                                        style={{ fontFamily: 'Roboto, sans-serif', maxWidth: dimension === 'sku' ? '180px' : undefined, textTransform: 'capitalize' }}
                                                        title={e.name}
                                                    >
                                                        {dimension === 'sku' ? truncateToWords(e.name, 6) : e.name}
                                                    </span>
                                                    {dimension === 'sku' && e.offtakeShare !== undefined && e.offtakeShare !== null && Number(e.offtakeShare) > 0 && (
                                                        <div className="flex items-center gap-1 mt-0.5" title="Offtake Share">
                                                            <div className="flex items-center gap-1 bg-sky-50 px-1.5 py-0.5 rounded border border-sky-200/50 text-sky-600 font-bold" style={{ fontSize: '9px' }}>
                                                                <PieChart size={10} className="text-sky-500" />
                                                                {e.offtakeShare}% Share
                                                            </div>
                                                        </div>
                                                    )}
                                                </div>

                                                {/* Trend & RCA buttons */}
                                                <div className="hidden sm:flex items-center gap-1">
                                                    {dimension === 'sku' && e.page_url && (
                                                        <a
                                                            href={e.page_url}
                                                            target="_blank"
                                                            rel="noopener noreferrer"
                                                            onClick={(evt) => evt.stopPropagation()}
                                                            className="h-6.5 w-6.5 rounded-md bg-white border border-slate-100 hover:border-slate-200 hover:bg-slate-50 flex items-center justify-center transition-all hover:shadow-[0_2px_8px_rgba(0,0,0,0.05)] hover:text-blue-600 text-slate-400"
                                                            title="Open product page"
                                                        >
                                                            <ExternalLink size={13} />
                                                        </a>
                                                    )}
                                                    {(() => {
                                                        const entityNameLower = safeLower(e.name || e.label).trim();
                                                        const isPanIndia = entityNameLower === 'pan india' || entityNameLower === 'all india';
                                                        const isCityDimension = dimension === 'city' || dimension === 'location' || (currentDimension?.label || '').toLowerCase().includes('city');
                                                        if (isPanIndia && isCityDimension) {
                                                            return null;
                                                        }
                                                        return (
                                                            <button
                                                                onClick={(evt) => {
                                                                    evt.stopPropagation();
                                                                    onViewTrends(e.name || e.label, currentDimension.label, drlSource);
                                                                }}
                                                                className="h-6.5 w-6.5 rounded-md bg-white border border-slate-100 hover:border-slate-200 hover:bg-slate-50 flex items-center justify-center transition-all hover:shadow-[0_2px_8px_rgba(0,0,0,0.05)]"
                                                                title={`View ${e.name} Trend`}
                                                            >
                                                                <LineChart size={13} className="text-slate-400" />
                                                            </button>
                                                        );
                                                    })()}
                                                    {(() => {
                                                        const entityNameLower = safeLower(e.name || e.label).trim();

                                                        // Only show RCA button for Blinkit, Zepto, Amazon (not Amazon Now), and Instamart
                                                        const rcaAllowedPlatforms = ['blinkit', 'zepto', 'amazon', 'instamart'];
                                                        const rcaExcludedPlatforms = ['amazon now'];
                                                        const isExcluded = rcaExcludedPlatforms.some(p => entityNameLower.includes(p));
                                                        const isRcaAllowed = !isExcluded && rcaAllowedPlatforms.some(p => entityNameLower.includes(p));

                                                        if (!isRcaAllowed) {
                                                            return null;
                                                        }

                                                        return (
                                                            <button
                                                                onClick={(evt) => {
                                                                    evt.stopPropagation();
                                                                    onViewRca(e.name || e.label);
                                                                }}
                                                                className="h-6.5 w-6.5 rounded-md bg-white border border-slate-100 hover:border-slate-200 hover:bg-slate-50 flex items-center justify-center transition-all hover:shadow-[0_2px_8px_rgba(0,0,0,0.05)]"
                                                                title={`View ${e.name} RCA`}
                                                            >
                                                                <MapPin size={13} className="text-slate-400" />
                                                            </button>
                                                        );
                                                    })()}
                                                </div>
                                            </div>

                                            {/* KPI Cards / Merged Common Lock Block */}
                                            {selectedKpis.map((kpi, colIdx) => {
                                                const cellKey = `${rowIdx}:${colIdx}`;
                                                if (mergedLockGrid.skipped.has(cellKey)) {
                                                    return null;
                                                }

                                                const lockBlock = mergedLockGrid.blockByOrigin.get(cellKey);
                                                if (lockBlock) {
                                                    const spannedRows = paginatedEntities.slice(
                                                        lockBlock.rowStart,
                                                        lockBlock.rowStart + lockBlock.rowSpan
                                                    );
                                                    const spannedKpis = selectedKpis.slice(
                                                        lockBlock.colStart,
                                                        lockBlock.colStart + lockBlock.colSpan
                                                    );
                                                    const targetNames = spannedRows.flatMap(row =>
                                                        String((dimension === 'platform' ? row.name : getEntityPlatformScope(row)) || '')
                                                            .split(',')
                                                            .map(s => s.trim())
                                                            .filter(Boolean)
                                                    );
                                                    const blockKpiLabels = spannedKpis.map(item => kpiLabels[item.key] || item.label);
                                                    const copy = formatLockedBlockCopy({
                                                        targetNames,
                                                        kpiLabels: blockKpiLabels,
                                                    });

                                                    return (
                                                        <LockedKpiBlock
                                                            key={`lock-${lockBlock.key}`}
                                                            copy={copy}
                                                            rowSpan={lockBlock.rowSpan}
                                                            colSpan={lockBlock.colSpan}
                                                            variant="grid"
                                                            onClick={() => handleLockedKpiClick(
                                                                copy.targetsText || activeTabPlatformScope,
                                                                copy.kpisText || 'these KPIs'
                                                            )}
                                                            style={{
                                                                gridColumn: `${lockBlock.colStart + 2} / span ${lockBlock.colSpan}`,
                                                                gridRow: `${lockBlock.rowStart + 2} / span ${lockBlock.rowSpan}`,
                                                            }}
                                                        />
                                                    );
                                                }

                                                let cell = e.data[kpi.key]

                                                if (dimension === 'platform') {
                                                    const platformName = e.name.toLowerCase();
                                                    const isEcomRow = isEcomPlatform(platformName);
                                                    const isQuickRow = isQcomPlatform(platformName);

                                                    if (isEcomRow && kpi.key === 'cpm') {
                                                        cell = null;
                                                    } else if (isQuickRow && kpi.key === 'cpc' && !isPidilite) {
                                                        cell = null;
                                                    }
                                                }

                                                const isNA = !cell || cell?.value === 'N/A' || cell?.value === undefined
                                                const textColor = isNA ? 'text-slate-400' : getStatusText(cell?.delta)
                                                const isUp = cell?.delta?.dir === 'up'
                                                const neutral = !cell?.delta || cell.delta.dir === 'flat'
                                                const hoverVal = getFullDisplayValue(kpi.key, cell)

                                                return (
                                                    <motion.button
                                                        key={kpi.key}
                                                        style={{ gridColumn: colIdx + 2, gridRow }}
                                                        onClick={() => { if (!isNA) handleCopy(`${e.name} ${kpi.label}`, hoverVal) }}
                                                        className={cn(
                                                            'w-full h-full px-3 rounded-xl text-center transition-all duration-200 relative overflow-hidden',
                                                            'bg-gradient-to-br from-white to-slate-50',
                                                            'border',
                                                            isNA ? 'border-slate-100 cursor-not-allowed opacity-80' : neutral ? 'border-slate-100' : isUp ? 'border-emerald-100' : 'border-rose-100',
                                                            'shadow-[0_4px_16px_rgba(0,0,0,0.06)]',
                                                            !isNA && 'hover:shadow-[0_8px_32px_rgba(0,0,0,0.12)] hover:-translate-y-1 active:scale-[0.98]',
                                                            cardSize.minW, cardSize.py
                                                        )}
                                                        title={isNA ? `${kpi.label}: N/A (Data Not Available)` : neutral ? `${kpi.label}: ${hoverVal}` : `${kpi.label}: ${hoverVal} (${isUp ? '▲' : '▼'} ${cell.delta.value})`}
                                                        whileHover={isNA ? {} : { scale: 1.02 }}
                                                        whileTap={isNA ? {} : { scale: 0.98 }}
                                                    >
                                                        {/* Subtle glow effect */}
                                                        {!isNA && !neutral && (
                                                            <div className={cn(
                                                                'absolute inset-0 opacity-10 rounded-xl',
                                                                isUp ? 'bg-gradient-to-br from-emerald-100 to-transparent' : 'bg-gradient-to-br from-rose-100 to-transparent'
                                                            )} />
                                                        )}
                                                        <div className={cn('font-bold tabular-nums relative z-10 leading-tight', isNA ? 'text-slate-400' : 'text-slate-900', cardSize.text)} style={{ fontFamily: 'Roboto, sans-serif' }}>
                                                            {isNA ? 'N/A' : cell?.value}
                                                        </div>
                                                        <div className={cn('font-bold flex items-center justify-center gap-0.5 mt-0.5 relative z-10', textColor, cardSize.delta)}>
                                                            {isNA || !cell?.delta ? (
                                                                <span className="opacity-60">-</span>
                                                            ) : (
                                                                <>
                                                                    {!neutral && <span className="opacity-80">{isUp ? '↑' : '↓'}</span>}
                                                                    <span>{cell?.delta?.value?.replace(/[+-]/, '')}</span>
                                                                </>
                                                            )}
                                                        </div>
                                                    </motion.button>
                                                )
                                            })}
                                        </Fragment>
                                    )
                                })}
                            </div>
                        </div>
                    )}

                    {/* Generic Pagination Controls */}
                    {entities.length > pageSize && (
                        <div className="mt-4 pt-3 sm:pt-4 border-t border-slate-100 flex flex-col sm:flex-row items-center justify-between gap-3">
                            <span className="text-xs sm:text-sm text-slate-500">
                                Showing {(currentPage - 1) * pageSize + 1} to {Math.min(currentPage * pageSize, entities.length)} of {entities.length} entries
                            </span>
                            <div className="flex items-center gap-2">
                                <button
                                    onClick={() => setCurrentPage(prev => Math.max(1, prev - 1))}
                                    disabled={currentPage === 1}
                                    className="px-3 py-1.5 rounded-lg text-xs font-medium bg-slate-50 border border-slate-200 text-slate-600 disabled:opacity-50 disabled:cursor-not-allowed hover:bg-slate-100 transition-colors"
                                >
                                    Previous
                                </button>
                                <span className="text-xs font-bold text-slate-700 px-2">
                                    Page {currentPage} of {totalPages}
                                </span>
                                <button
                                    onClick={() => setCurrentPage(prev => Math.min(totalPages, prev + 1))}
                                    disabled={currentPage === totalPages}
                                    className="px-3 py-1.5 rounded-lg text-xs font-medium bg-slate-50 border border-slate-200 text-slate-600 disabled:opacity-50 disabled:cursor-not-allowed hover:bg-slate-100 transition-colors"
                                >
                                    Next
                                </button>
                            </div>
                        </div>
                    )}

                    {/* Footer - Summary Stats */}
                    <div className="mt-4 sm:mt-6 pt-3 sm:pt-4 border-t border-slate-100 flex flex-col sm:flex-row items-center justify-between gap-3 sm:gap-0">
                        <div className="flex items-center gap-2 sm:gap-4">
                            <div className="flex items-center gap-1.5 sm:gap-2 bg-white px-3 sm:px-4 py-1.5 sm:py-2 rounded-xl border border-slate-200 shadow-sm">
                                <div className="h-5 w-5 sm:h-6 sm:w-6 rounded-lg bg-slate-900 flex items-center justify-center">
                                    <TrendingUp size={14} className="text-white" />
                                </div>
                                <span className="text-slate-800 text-xs sm:text-sm font-bold">
                                    {entities.reduce((sum, e) => sum + displayKpis.filter(k => !isLockedSalesKpi({ isPrestige, kpiKey: k.metricKey || k.key, platformScope: getEntityPlatformScope(e, k.platform) }) && e.data[k.key]?.delta?.dir === 'up').length, 0)}
                                </span>
                                <span className="text-slate-500 text-xs">positive</span>
                            </div>
                            <div className="flex items-center gap-1.5 sm:gap-2 bg-white px-3 sm:px-4 py-1.5 sm:py-2 rounded-xl border border-slate-200 shadow-sm">
                                <div className="h-5 w-5 sm:h-6 sm:w-6 rounded-lg bg-slate-400 flex items-center justify-center">
                                    <TrendingDown size={14} className="text-white" />
                                </div>
                                <span className="text-slate-800 text-xs sm:text-sm font-bold">
                                    {entities.reduce((sum, e) => sum + displayKpis.filter(k => !isLockedSalesKpi({ isPrestige, kpiKey: k.metricKey || k.key, platformScope: getEntityPlatformScope(e, k.platform) }) && e.data[k.key]?.delta?.dir === 'down').length, 0)}
                                </span>
                                <span className="text-slate-500 text-xs">negative</span>
                            </div>
                        </div>
                        <span className="text-[10px] sm:text-xs text-slate-500 font-medium text-center">{dimension === 'brand' ? 'Click a KPI value to copy it' : 'Click any card to copy • Select KPIs above'}</span>
                    </div>
                </SectionWrapper>
            </div>

            {/* Toast Notification */}
            {toastMessage && (
                <div className="fixed bottom-6 right-6 bg-slate-900 text-white px-4 py-2.5 rounded-xl shadow-xl z-50 text-sm font-medium flex items-center gap-2 animate-in fade-in slide-in-from-bottom-4 duration-300">
                    <div className="w-4 h-4 rounded-full bg-emerald-500 flex items-center justify-center">
                        <span className="text-white text-[10px]">✓</span>
                    </div>
                    {toastMessage}
                </div>
            )}

            {/* Prepare options for advanced filter dropdowns */}
            {(() => {
                const brandOptions = globalBrands.map(b => ({ id: b, name: b }))
                const categoryOptions = globalCategories.map(c => ({ id: c, name: c }))
                const platformOptions = globalPlatforms.map(p => ({ id: p, name: p }))
                // SKUs: if current dimension is sku, use them, else empty (fetching all SKUs is too heavy)
                const skuOptions = productOptions.length > 0 ? productOptions
                    : (dimension === 'sku' ? entities.map(e => ({ id: e.key, name: e.name })) : [])

                return (
                    <AdvancedFilterModal
                        isOpen={isFilterModalOpen}
                        onClose={() => setIsFilterModalOpen(false)}
                        filters={{ ...advancedFilters, ...(comparisonTab && { platforms: chosenBrandPlatforms }), kpis: glanceKpis }}
                        onApply={handleApplyFilters}
                        currentDimension={dimension}
                        platformScope={comparisonTab ? brandPlatformOptions : undefined}
                        brands={brandOptions}
                        categories={categoryOptions}
                        platforms={platformOptions}
                        skus={skuOptions}
                        kpiOptions={filteredKpis}
                    />
                )
            })()}
        </>
    )
}

export default PlatformOverviewNew
