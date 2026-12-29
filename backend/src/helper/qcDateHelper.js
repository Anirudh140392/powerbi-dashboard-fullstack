import dayjs from 'dayjs';

/**
 * Check if the request is from a QC user.
 * QC user has qc_user = 1 (or req.user.qcUser === 1).
 * Supports req.user.qcUser, req.user.qc_user, x-qc-user header, or qcUser query param.
 *
 * @param {Object} req Express request object
 * @returns {boolean} True if QC user, false otherwise
 */
export const isQcUser = (req) => {
    if (!req) return false;
    const userQc = req.user?.qcUser ?? req.user?.qc_user ?? req.headers?.['x-qc-user'] ?? req.query?.qcUser;
    return Number(userQc) === 1;
};

/**
 * Get current browser/client date in YYYY-MM-DD format.
 * Prefers x-current-date header or currentDate query param, fallback to server today date.
 *
 * @param {Object} req Express request object
 * @returns {string} Date string in YYYY-MM-DD format
 */
export const getCurrentDate = (req) => {
    let dateStr = req?.headers?.['x-current-date'] || req?.query?.currentDate || req?.query?.current_date;
    if (dateStr && /^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
        return dateStr;
    }
    return dayjs().format('YYYY-MM-DD');
};

/**
 * Get max allowed data date for the request.
 * QC User -> today's date (current day)
 * Normal User -> today's date minus 1 day (current day - 1)
 *
 * @param {Object} req Express request object
 * @returns {string} Max allowed date string (YYYY-MM-DD)
 */
export const getMaxAllowedDate = (req) => {
    const today = getCurrentDate(req);
    if (isQcUser(req)) {
        return today; // QC user can see up to current day
    }
    return dayjs(today).subtract(1, 'day').format('YYYY-MM-DD'); // Normal user up to current day - 1
};

/**
 * Mutates and returns filters object with QC date restrictions applied.
 * - Adds `filters.isQcUser` (boolean)
 * - Adds `filters.currentDate` (YYYY-MM-DD)
 * - Adds `filters.maxAllowedDate` (YYYY-MM-DD)
 * - Restricts `filters.endDate` to not exceed `maxAllowedDate` for non-QC users
 * - Restricts `filters.startDate` to not exceed `maxAllowedDate` for non-QC users
 * - Restricts `filters.compareEndDate` / `filters.compareStartDate` for non-QC users
 *
 * @param {Object} filters Query/service filters object
 * @param {Object} req Express request object
 * @returns {Object} Updated filters object
 */
export const applyQcDateFilter = (filters = {}, req) => {
    const isQc = isQcUser(req);
    const today = getCurrentDate(req);
    const maxAllowedDate = isQc ? today : dayjs(today).subtract(1, 'day').format('YYYY-MM-DD');

    filters.isQcUser = isQc;
    filters.currentDate = today;
    filters.maxAllowedDate = maxAllowedDate;

    // Darkstore mode: Do not cap dates to maxAllowedDate as rb_pdp_week has its own crawled date boundaries
    const isDarkstore = filters.dataMode === 'darkstore' || filters.reportType === 'Darkstore Data' ||
                        req?.query?.dataMode === 'darkstore' || req?.query?.reportType === 'Darkstore Data';
    if (isDarkstore) {
        return filters;
    }

    if (!isQc) {
        // Cap endDate to maxAllowedDate (current day - 1)
        if (!filters.endDate || dayjs(filters.endDate).isAfter(dayjs(maxAllowedDate))) {
            filters.endDate = maxAllowedDate;
        }

        // Cap startDate if it's after maxAllowedDate
        if (filters.startDate && dayjs(filters.startDate).isAfter(dayjs(maxAllowedDate))) {
            filters.startDate = maxAllowedDate;
        }

        // Cap comparison dates if present
        if (filters.compareEndDate && dayjs(filters.compareEndDate).isAfter(dayjs(maxAllowedDate))) {
            filters.compareEndDate = maxAllowedDate;
        }
        if (filters.compareStartDate && dayjs(filters.compareStartDate).isAfter(dayjs(maxAllowedDate))) {
            filters.compareStartDate = maxAllowedDate;
        }
    } else {
        // For QC users, cap dates to today if set beyond today
        if (filters.endDate && dayjs(filters.endDate).isAfter(dayjs(today))) {
            filters.endDate = today;
        }
        if (filters.startDate && dayjs(filters.startDate).isAfter(dayjs(today))) {
            filters.startDate = today;
        }
    }

    return filters;
};

/**
 * Compute default previous period range: exact same dates in the previous calendar month
 * (e.g., 2026-12-01..2026-12-10 -> 2026-11-01..2026-11-10).
 * If explicit compareStartDate & compareEndDate are provided on filters, return those instead.
 */
export const getComparisonPeriodRange = (filters, startDate, endDate) => {
    if (filters?.compareStartDate && filters?.compareEndDate) {
        const cs = dayjs(filters.compareStartDate);
        const ce = dayjs(filters.compareEndDate);
        if (cs.isValid() && ce.isValid()) {
            return { prevStart: cs, prevEnd: ce };
        }
    }
    return {
        prevStart: dayjs(startDate).subtract(1, 'month'),
        prevEnd: dayjs(endDate).subtract(1, 'month'),
    };
};

/**
 * Formats currency values exclusively in Lacs (never switching to Cr, K, or plain numbers).
 * E.g. 10,000,000 (1 Cr) -> "₹100.00 Lacs", 50,000 -> "₹0.50 Lacs", 300 -> "₹0.003 Lacs".
 */
export const formatCurrencyInLacs = (num, { prefix = '₹', decimals = 2, lacUnit = 'Lacs' } = {}) => {
    if (num === null || num === undefined || num === '' || Number.isNaN(Number(num))) return 'N/A';
    const val = Number(num);
    if (Math.abs(val) < 0.0001) return `${prefix}0`;
    const sign = val < 0 ? '-' : '';
    const absLacs = Math.abs(val) / 100000;
    const formatted = absLacs >= 0.01
        ? absLacs.toFixed(decimals)
        : absLacs.toFixed(Math.max(decimals, absLacs >= 0.001 ? 3 : 4)).replace(/0+$/, '').replace(/\.$/, '');
    return `${sign}${prefix}${formatted} ${lacUnit}`;
};
