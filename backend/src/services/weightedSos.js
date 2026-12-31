export const ownSearchBrands = `SELECT DISTINCT lower(Brand) FROM rb_pdp_olap WHERE Comp_flag = 0 AND Brand IS NOT NULL AND Brand != '' AND lower(Brand) NOT IN ('other', 'others')`;

export function weightedSosQuery({ columns, where, match, overview = false, includeTrend = false }) {
    const required = ['position', 'share_of_rank', 'volume_search', 'overall', 'spons'];
    if (!required.every(name => columns.has(name))) return null;

    // The overview needs only the combined city average. Compute each day's
    // terms alongside the full period so both use the same rank contributions.
    const term = 'platform_name, keyword_category, keyword';
    const dailyGrouping = overview ? `${term}, DATE` : `GROUPING SETS (
                (${term}, DATE, location_name),
                (${term}, DATE)
            )`;
    const termGrouping = !overview ? `${term}, all_cities, city`
        : includeTrend ? `GROUPING SETS ((${term}, DATE), (${term}))` : term;
    const dimensions = !overview ? `${term}, city, all_cities`
        : includeTrend ? 'if(grouping(DATE) = 1, NULL, DATE) AS trend_date' : `${term}, 1 AS all_cities`;

    // Keep searches where the brand did not appear, contributing zero share.
    // POSITION follows the dashboard's rank filter. Each result already has
    // its platform-specific PDF weight in share_of_rank.
    return `
        WITH searches AS (
            SELECT platform_name, keyword_category, keyword, DATE, location_name,
                   max(toFloat64(volume_search)) AS volume,
                   sum(share_of_rank) AS total_share,
                   sumIf(ifNull(share_of_rank, 0), ${match}) AS overall_share,
                   sumIf(ifNull(share_of_rank, 0), (${match}) AND spons = 1) AS ad_share
            FROM rb_kw_olap
            WHERE ${where} AND notEmpty(keyword) AND POSITION > 0 AND overall = 1
            GROUP BY platform_name, keyword_category, keyword, DATE, location_name
        ), days AS (
            SELECT platform_name, keyword_category, keyword, DATE,
                   ${overview ? '' : 'location_name AS city, grouping(location_name) AS all_cities,'}
                   max(volume) AS daily_volume, sum(total_share) AS daily_total,
                   sum(overall_share) AS overall_sum, sum(ad_share) AS ad_sum,
                   avgIf(overall_share, total_share > 0) AS daily_overall,
                   avgIf(ad_share, total_share > 0) AS daily_ad
            FROM searches
            GROUP BY ${dailyGrouping}
        )
        SELECT ${dimensions},
               avg(daily_volume) AS volume, sum(daily_total) AS rank_sum,
               sum(overall_sum) AS overall_rank_sum, sum(ad_sum) AS ad_rank_sum,
               avgIf(daily_overall, daily_total > 0) AS overall_share,
               avgIf(daily_ad, daily_total > 0) AS ad_share
        FROM days
        GROUP BY ${termGrouping}
    `;
}

const percentage = share => Number((100 * share).toFixed(2));

function totals() {
    return { volume: 0, weightedVolume: 0, overall: 0, ad: 0, rankSum: 0, overallRank: 0, adRank: 0 };
}

// The PDF's two volume factors cancel the intermediate category volume:
// (keyword volume / category volume) * (category volume / platform volume).
// Rows have already been reduced to one per platform, category and keyword.
function accumulate(total, row) {
    const volume = Number(row.volume) || 0;
    if (volume > 0) total.volume += volume;
    if (!(Number(row.rank_sum) > 0)) return;
    total.rankSum += Number(row.rank_sum);
    total.overallRank += Number(row.overall_rank_sum);
    total.adRank += Number(row.ad_rank_sum);
    if (volume > 0) {
        total.weightedVolume += volume;
        total.ad += volume * Number(row.ad_share);
        total.overall += volume * Number(row.overall_share);
    }
}

function metrics(total, keywordRow = null) {
    // A single keyword's rank sum needs no search volume. Higher levels do.
    const direct = keywordRow && Number(keywordRow.rank_sum) > 0;
    const ad = direct ? Number(keywordRow.ad_share) : total.ad / total.weightedVolume;
    const overall = direct ? Number(keywordRow.overall_share) : total.overall / total.weightedVolume;
    // Never overwrite the original result counts, volumes or leading brand.
    return {
        weightedOverallSOS: Number.isFinite(overall) ? percentage(overall) : null,
        weightedAdSOS: Number.isFinite(ad) ? percentage(ad) : null,
        weightedOrganicSOS: Number.isFinite(overall - ad) ? percentage(overall - ad) : null
    };
}

export function rollUpWeightedOverview(rows) {
    const period = totals();
    const days = new Map();
    for (const row of rows) {
        if (row.trend_date == null) {
            accumulate(period, row);
        } else {
            if (!days.has(row.trend_date)) days.set(row.trend_date, totals());
            accumulate(days.get(row.trend_date), row);
        }
    }
    const trend = [];
    for (const date of [...days.keys()].sort()) {
        const value = metrics(days.get(date)).weightedOverallSOS;
        if (value != null) trend.push({ date, value });
    }
    return { value: metrics(period).weightedOverallSOS, trend };
}

export function rollUpWeightedSos(rows, drilldown = false) {
    const summary = totals();
    const keywords = new Map();
    const cities = new Map();
    const platforms = new Map();
    function add(group, key, row) {
        if (!group.has(key)) group.set(key, totals());
        const total = group.get(key);
        accumulate(total, row);
        total.singleRow = total.singleRow === undefined ? row : null;
    }
    for (const row of rows) {
        if (Number(row.all_cities)) {
            accumulate(summary, row);
            add(keywords, row.keyword.toLowerCase(), row);
            add(platforms, row.platform_name, row);
        } else {
            add(cities, row.city?.toLowerCase(), row);
        }
    }
    for (const [name, total] of keywords) keywords.set(name, metrics(total, total.singleRow));
    for (const [city, total] of cities) cities.set(city, metrics(total, drilldown && total.singleRow));
    return {
        keywords, cities,
        summary: {
            ...metrics(summary),
            platforms: Array.from(platforms, ([platform, total]) => ({
                platform,
                searchVolume: Math.round(total.volume) || null,
                shareOfRankSum: total.rankSum ? Number(total.rankSum.toFixed(4)) : null,
                rankSums: total.rankSum ? {
                    weightedOverallSOS: Number(total.overallRank.toFixed(4)),
                    weightedAdSOS: Number(total.adRank.toFixed(4)),
                    weightedOrganicSOS: Number((total.overallRank - total.adRank).toFixed(4))
                } : null,
                ...metrics(total)
            })).sort((a, b) => String(a.platform).localeCompare(String(b.platform)))
        }
    };
}
