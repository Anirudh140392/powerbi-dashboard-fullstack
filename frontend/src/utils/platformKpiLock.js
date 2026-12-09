export const LOCKED_SALES_KPI_KEYS = new Set([
    'offtakes',
    'spOfftake',
    'mrpOfftake',
    'quantitySold',
]);

export const LOCKED_KPI_MESSAGE = 'Subscribe to know more';

export const ALL_ENTITY_IDENTIFIERS = [
    'all',
    'overall',
    'odd_overall',
    'pan_india',
    'pan india',
];

const ALL_ENTITY_SET = new Set(ALL_ENTITY_IDENTIFIERS);

export const isAllEntityIdentifier = (value) =>
    Boolean(value && ALL_ENTITY_SET.has(String(value).trim().toLowerCase()));

export const isAmazonPlatformName = (value) =>
    Boolean(value && String(value).trim().toLowerCase() === 'amazon');

/**
 * Returns true when the platform scope resolves exclusively to non-Amazon
 * platform(s) (excluding All/Combined and Amazon).
 */
export function isNonAmazonPlatformScope(platformScope) {
    if (!platformScope) return false;
    const raw = Array.isArray(platformScope) ? platformScope : String(platformScope).split(',');
    const tokens = raw.map((p) => String(p || '').trim().toLowerCase()).filter(Boolean);
    if (tokens.length === 0) return false;
    if (tokens.some((t) => ALL_ENTITY_SET.has(t) || t === 'amazon')) {
        return false;
    }
    return true;
}

/**
 * Locks Prestige offtake & qty KPIs on every platform except Amazon (and All aggregates).
 */
export function isLockedSalesKpi({ isPrestige, kpiKey, platformScope }) {
    return Boolean(
        isPrestige &&
        LOCKED_SALES_KPI_KEYS.has(kpiKey) &&
        isNonAmazonPlatformScope(platformScope)
    );
}

/**
 * Orders platform lists so aggregate ("All") rows stay first, followed immediately
 * by Amazon, then all remaining platforms in their existing order.
 */
export function orderPlatformsWithAmazonFirst(items, getName = (item) => item) {
    if (!Array.isArray(items) || items.length === 0) return items || [];
    const allRows = [];
    const amazonRows = [];
    const otherRows = [];

    items.forEach((item) => {
        const raw = getName(item);
        const candidates = Array.isArray(raw) ? raw : [raw];
        if (candidates.some((c) => isAllEntityIdentifier(c))) {
            allRows.push(item);
        } else if (candidates.some((c) => isAmazonPlatformName(c))) {
            amazonRows.push(item);
        } else {
            otherRows.push(item);
        }
    });

    return [...allRows, ...amazonRows, ...otherRows];
}

function formatUniqueList(items, maxVisible = 4) {
    const unique = [];
    const seen = new Set();
    (items || []).forEach((item) => {
        const text = String(item || '').trim();
        if (!text) return;
        const lower = text.toLowerCase();
        if (!seen.has(lower)) {
            seen.add(lower);
            unique.push(text);
        }
    });
    if (unique.length === 0) return '';
    if (unique.length === 1) return unique[0];
    if (unique.length <= maxVisible) {
        return `${unique.slice(0, -1).join(', ')} & ${unique[unique.length - 1]}`;
    }
    const visible = unique.slice(0, maxVisible - 1);
    return `${visible.join(', ')} & ${unique.length - visible.length} more`;
}

/**
 * Formats concise subtitle and aria metadata for a merged lock overlay spanning
 * one or more entities/platforms and KPI columns.
 */
export function formatLockedBlockCopy({ targetNames = [], kpiLabels = [] } = {}) {
    const kpisText = formatUniqueList(kpiLabels, 4);
    const targetsText = formatUniqueList(targetNames, 4);
    let subtitle = '';
    if (kpisText && targetsText) {
        subtitle = `${kpisText} across ${targetsText}`;
    } else if (kpisText) {
        subtitle = `Unlock ${kpisText}`;
    } else if (targetsText) {
        subtitle = `Unlock premium metrics for ${targetsText}`;
    }
    return {
        headline: LOCKED_KPI_MESSAGE,
        kpisText,
        targetsText,
        subtitle,
        ariaLabel: subtitle ? `${LOCKED_KPI_MESSAGE}: ${subtitle}` : LOCKED_KPI_MESSAGE,
    };
}

/**
 * Groups contiguous locked cells in a 2D grid into maximal non-overlapping rectangles
 * so tables/grids can render a single combined lock block instead of per-cell locks.
 */
export function buildMergedLockGrid(rowCount, colCount, isCellLocked) {
    const covered = new Set();
    const skipped = new Set();
    const blockByOrigin = new Map();
    const blocks = [];

    if (rowCount <= 0 || colCount <= 0 || typeof isCellLocked !== 'function') {
        return { covered, skipped, blockByOrigin, blocks };
    }

    const locked = Array.from({ length: rowCount }, (_, r) =>
        Array.from({ length: colCount }, (_, c) => Boolean(isCellLocked(r, c)))
    );
    const visited = Array.from({ length: rowCount }, () => Array(colCount).fill(false));

    for (let r = 0; r < rowCount; r += 1) {
        for (let c = 0; c < colCount; c += 1) {
            if (!locked[r][c] || visited[r][c]) continue;

            let colSpan = 0;
            while (c + colSpan < colCount && locked[r][c + colSpan] && !visited[r][c + colSpan]) {
                colSpan += 1;
            }

            let rowSpan = 1;
            while (r + rowSpan < rowCount) {
                let rowMatches = true;
                for (let dc = 0; dc < colSpan; dc += 1) {
                    if (!locked[r + rowSpan][c + dc] || visited[r + rowSpan][c + dc]) {
                        rowMatches = false;
                        break;
                    }
                }
                if (!rowMatches) break;
                rowSpan += 1;
            }

            const key = `${r}:${c}`;
            const block = { key, rowStart: r, colStart: c, rowSpan, colSpan };
            blocks.push(block);
            blockByOrigin.set(key, block);

            for (let dr = 0; dr < rowSpan; dr += 1) {
                for (let dc = 0; dc < colSpan; dc += 1) {
                    const rr = r + dr;
                    const cc = c + dc;
                    visited[rr][cc] = true;
                    const cellKey = `${rr}:${cc}`;
                    covered.add(cellKey);
                    if (dr !== 0 || dc !== 0) {
                        skipped.add(cellKey);
                    }
                }
            }
        }
    }

    return { covered, skipped, blockByOrigin, blocks };
}

