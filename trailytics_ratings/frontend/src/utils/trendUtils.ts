import type { Review } from '../types';
import type { TrendItem } from '../hooks/useRatingsAPI';

export type TrendDirection = 'improving' | 'declining' | 'stable';

export interface PeriodBounds {
    priorStartMs: number;
    recentStartMs: number;
    recentEndMs: number;
}

export interface TrendSummary {
    direction: TrendDirection;
    recentNegRate?: number;
    olderNegRate?: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Parses review dates ('YYYY-MM-DD' or 'YYYY-MM-DD HH:mm:ss') at UTC midnight
 * so client-side window splits match ClickHouse `toDate(review_date)` boundaries.
 */
export function parseReviewDateUtcMs(dateStr: string): number {
    const trimmed = dateStr.trim();
    const datePart = trimmed.split(/[T ]/)[0];
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(datePart);
    if (match) {
        return Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
    }
    return new Date(trimmed).getTime();
}

/**
 * Builds [priorStartMs, recentStartMs) and [recentStartMs, recentEndMs] boundaries
 * matching `/api/ratings/trends`.
 */
export function getPeriodBounds(
    trendPeriodMonths: number = 6,
    dateFrom?: string,
    dateTo?: string,
): PeriodBounds {
    if (dateFrom && dateTo) {
        const dFromMs = parseReviewDateUtcMs(dateFrom);
        const dToMs = parseReviewDateUtcMs(dateTo);
        const halfDays = Math.floor(Math.max(0, dToMs - dFromMs) / DAY_MS / 2);
        const recentStartMs = dFromMs + halfDays * DAY_MS;
        const recentEndMs = dateTo.includes('T') ? new Date(dateTo).getTime() : dToMs + (DAY_MS - 1);
        return { priorStartMs: dFromMs, recentStartMs, recentEndMs };
    }

    const now = new Date();
    const recentEndMs = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 23, 59, 59, 999);
    const recentStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    recentStart.setUTCMonth(recentStart.getUTCMonth() - trendPeriodMonths);
    const priorStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    priorStart.setUTCMonth(priorStart.getUTCMonth() - trendPeriodMonths * 2);

    return {
        priorStartMs: priorStart.getTime(),
        recentStartMs: recentStart.getTime(),
        recentEndMs,
    };
}

/**
 * Resolves health trend direction from server `/api/ratings/trends` data when present,
 * falling back to period-over-period negative rate comparison over full history.
 */
export function resolveTrendSummary(
    reviews: Review[],
    bounds: PeriodBounds,
    trendInfo?: TrendItem,
): TrendSummary {
    if (trendInfo) {
        let direction: TrendDirection = 'stable';
        if (trendInfo.isEscalating) direction = 'declining';
        else if (trendInfo.isImproving) direction = 'improving';
        else if (trendInfo.change > 0.01 && trendInfo.recentNegativeRate > 0.10) direction = 'declining';
        else if (trendInfo.change < -0.01) direction = 'improving';

        return {
            direction,
            recentNegRate: trendInfo.recentNegativeRate,
            olderNegRate: trendInfo.olderNegativeRate,
        };
    }

    const recent: Review[] = [];
    const older: Review[] = [];

    for (const r of reviews) {
        if (!r.date) continue;
        const dMs = parseReviewDateUtcMs(r.date);
        if (Number.isNaN(dMs)) continue;
        if (dMs >= bounds.recentStartMs && dMs <= bounds.recentEndMs) recent.push(r);
        else if (dMs >= bounds.priorStartMs && dMs < bounds.recentStartMs) older.push(r);
    }

    if (recent.length < 5 || older.length < 5) {
        return { direction: 'stable' };
    }

    const recentNegRate = recent.filter(r => r.sentiment?.toUpperCase() === 'NEGATIVE').length / recent.length;
    const olderNegRate = older.filter(r => r.sentiment?.toUpperCase() === 'NEGATIVE').length / older.length;
    const change = recentNegRate - olderNegRate;

    let direction: TrendDirection = 'stable';
    if (change > 0.01 && recentNegRate > 0.10) direction = 'declining';
    else if (change < -0.01) direction = 'improving';

    return { direction, recentNegRate, olderNegRate };
}

export function getHealthTrendBadgeClasses(direction: TrendDirection): string {
    if (direction === 'improving') {
        return 'text-emerald-700 dark:text-emerald-400 bg-emerald-100/80 dark:bg-emerald-900/30 border border-emerald-200/60 dark:border-emerald-800/50';
    }
    if (direction === 'declining') {
        return 'text-rose-700 dark:text-rose-400 bg-rose-100/80 dark:bg-rose-900/30 border border-rose-200/60 dark:border-rose-800/50';
    }
    return 'text-indigo-500/80 dark:text-indigo-400/80 bg-indigo-100/50 dark:bg-indigo-900/30';
}

