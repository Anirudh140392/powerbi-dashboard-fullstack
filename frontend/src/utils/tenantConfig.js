/**
 * Tenant-specific configuration and KPI filtering utilities.
 * Allows customizing visible KPIs and features per client (e.g. Prestige).
 */

/**
 * Detects if the currently logged-in / active workspace database is Prestige.
 * Checks sessionStorage activeWorkspaceDb, user context, and localStorage.
 */
export const isPrestigeAccount = (user = null) => {
    try {
        const u = user || JSON.parse(sessionStorage.getItem('user') || sessionStorage.getItem('kiryana_user') || localStorage.getItem('user') || '{}');
        const activeDb = (sessionStorage.getItem('activeWorkspaceDb') || u?.dbName || u?.db_name || u?.database || u?.company_name || '').toLowerCase().trim();
        return activeDb.includes('prestige');
    } catch {
        return false;
    }
};

export const isMaricoAccount = (user = null) => {
    try {
        const u = user || JSON.parse(sessionStorage.getItem('user') || sessionStorage.getItem('kiryana_user') || localStorage.getItem('user') || '{}');
        const activeDb = (sessionStorage.getItem('activeWorkspaceDb') || u?.dbName || u?.db_name || u?.database || u?.company_name || '').toLowerCase().trim();
        return activeDb.includes('marico');
    } catch {
        return false;
    }
};

/**
 * Checks if a KPI key or label is one of the hidden KPIs for Prestige:
 * 1. Ad spend (Spend, Ad Spend, spend, ad_spend, Promo Spends)
 * 2. All KPIs related to pm_olap:
 *    spend, inorgSales, inorg_sales, roas, roas_x, roas_new, tacos,
 *    conversion, cpm, cpc, ad_sales, impressions, clicks,
 *    ad_units, ad_quantity_sold, aov, bmi, bmisalesratio
 * 3. Market share & Offtake Share KPIs (Market Share, Mkt Share, Offtake Share, marketShare, MWMarketShare, MLMarketShare, etc.)
 * 4. Category Size (Category Size, Cat Size, categorySize, est_cat_share)
 * 5. Wt. Discount (Wt Discount, Wt. Discount, Wt. Discount%, wtDiscount, wt_discount)
 * 6. Overall SOV (Overall SOV, Overall Sov, overall_sov, overallSOV; keep overallSOS from rb_kw_olap visible)
 * 7. Inventory / DOI (DOI, Days of Inventory)
 */
export const isPrestigeHiddenKpi = (kpiKeyOrLabel) => {
    if (!kpiKeyOrLabel) return false;
    const str = String(kpiKeyOrLabel).trim();
    const normalized = str.toLowerCase().replace(/[^a-z0-9]/g, '');

    // 1. Ad spend
    if (normalized === 'spend' || normalized === 'adspend' || normalized === 'promospends' || normalized === 'promospend') return true;

    // 2. pm_olap metrics (Note: ad_sov/ad_sos and overall_sos belong to rb_kw_olap, NOT rb_pm_olap)
    const PM_METRICS = [
        'inorgsales', 'inorganicsales', 'inorganic',
        'roas', 'roasx', 'roasnew',
        'tacos',
        'conversion', 'cvr',
        'cpm',
        'cpc',
        'adsales',
        'impressions',
        'clicks',
        'ctr',
        'atc',
        'adunits',
        'adquantitysold',
        'aov',
        'bmi', 'bmisalesratio', 'bmisales'
    ];
    if (PM_METRICS.includes(normalized)) return true;

    // 3. Market share & Offtake Share KPIs
    if (
        normalized.includes('marketshare') ||
        normalized === 'mktshare' ||
        normalized === 'mwmarketshare' ||
        normalized === 'mlmarketshare' ||
        normalized === 'estmktshare' ||
        normalized === 'offtakeshare'
    ) return true;

    // 4. Category Size
    if (normalized === 'categorysize' || normalized === 'catsize' || normalized === 'estcatshare') return true;

    // 5. Wt. Discount
    if (normalized === 'wtdiscount' || normalized === 'weighteddiscount' || normalized === 'wtdisc') return true;

    // 6. Overall SOV (keep overallSOS / adSOS / organicSOS from rb_kw_olap visible)
    if (normalized === 'overallsov') return true;

    // 7. Inventory / DOI (missing for Prestige)
    if (
        normalized === 'doi' ||
        normalized === 'doidays' ||
        normalized === 'daysofinventory' ||
        normalized === 'daysinventory' ||
        normalized === 'daysofinventorydoi'
    ) return true;

    return false;
};

/**
 * Detects if the currently logged-in / active workspace database is Pidilite.
 * Checks sessionStorage activeWorkspaceDb, user context, and localStorage.
 */
export const isPidiliteAccount = (user = null) => {
    try {
        const u = user || JSON.parse(sessionStorage.getItem('user') || sessionStorage.getItem('kiryana_user') || localStorage.getItem('user') || '{}');
        const activeDb = (sessionStorage.getItem('activeWorkspaceDb') || u?.dbName || u?.db_name || u?.database || u?.company_name || '').toLowerCase().trim();
        return activeDb === 'pidilite';
    } catch {
        return (user?.dbName || '').toLowerCase().trim() === 'pidilite';
    }
};

/**
 * Formats currency values in Lacs (never switching to Cr) when forceLacs is true.
 * E.g. 10,000,000 (1 Cr) -> "100.00 Lacs"
 */
export const formatCurrencyInLacs = (num, { prefix = '₹', decimals = 2, trimTrailingZeros = false, lacUnit = 'Lacs' } = {}) => {
    if (num === null || num === undefined || isNaN(num)) return '—';
    const val = Number(num);
    if (val === 0) return `${prefix}0`;
    const absVal = Math.abs(val);
    const fmt = (n) => {
        const s = n.toFixed(decimals);
        return trimTrailingZeros ? s.replace(/\.?0+$/, '') : s;
    };
    if (absVal >= 100000) return `${prefix}${fmt(val / 100000)} ${lacUnit}`;
    if (absVal >= 1000) return `${prefix}${fmt(val / 1000)} K`;
    return `${prefix}${trimTrailingZeros ? parseFloat(val.toFixed(decimals)) : val.toFixed(decimals)}`;
};

/**
 * Detects if the currently logged-in / active workspace database is DRL.
 * Checks sessionStorage activeWorkspaceDb, user context, and localStorage.
 */
export const isDrlAccount = (user = null) => {
    try {
        const u = user || JSON.parse(sessionStorage.getItem('user') || sessionStorage.getItem('kiryana_user') || localStorage.getItem('user') || '{}');
        const activeDb = (sessionStorage.getItem('activeWorkspaceDb') || u?.dbName || u?.db_name || u?.database || u?.company_name || '').toLowerCase().trim();
        return activeDb === 'drl';
    } catch {
        return (user?.dbName || '').toLowerCase().trim() === 'drl';
    }
};

/**
 * Checks if a KPI key or label should be hidden on Platform Overview for DRL:
 * SP Offtake and MRP Offtake (leaving Offtakes visible).
 */
export const isDrlHiddenKpi = (kpiKeyOrLabel) => {
    if (!kpiKeyOrLabel) return false;
    const normalized = String(kpiKeyOrLabel).trim().toLowerCase().replace(/[^a-z0-9]/g, '');
    return normalized === 'spofftake' || normalized === 'mrpofftake';
};

/**
 * Filter an array of KPIs for a tenant.
 * If the tenant is Prestige, filters out all prestige-hidden KPIs.
 * For any other client, returns the original array completely untouched.
 */
export const filterKpisForTenant = (kpis, user = null, keyAccessor = null) => {
    if (!Array.isArray(kpis)) return kpis;
    if (!isPrestigeAccount(user)) return kpis;

    return kpis.filter(item => {
        let keyOrLabel = item;
        if (keyAccessor && typeof keyAccessor === 'function') {
            keyOrLabel = keyAccessor(item);
        } else if (item && typeof item === 'object') {
            keyOrLabel = item.key ?? item.id ?? item.title ?? item.label ?? item.kpiKey ?? item.name;
        }
        return !isPrestigeHiddenKpi(keyOrLabel);
    });
};
