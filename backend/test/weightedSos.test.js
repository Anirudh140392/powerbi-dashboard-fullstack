import assert from 'node:assert/strict';
import test from 'node:test';
import { rollUpWeightedOverview, rollUpWeightedSos, weightedSosQuery } from '../src/services/weightedSos.js';

const sample = {
    platform_name: 'blinkit', keyword_category: 'grains', keyword: 'oats',
    all_cities: 1, volume: 100, rank_sum: 0.896, ad_share: 0.1042, overall_share: 0.1771,
    ad_rank_sum: 0.1042, overall_rank_sum: 0.1771
};

test('overview matches Search Terms and weights each trend day independently of the period', () => {
    const period = [
        { ...sample, trend_date: null, overall_share: 0.3 },
        { ...sample, trend_date: null, keyword: 'flakes', volume: 300, overall_share: 0 }
    ];
    const result = rollUpWeightedOverview([
        ...period,
        { ...sample, trend_date: '2026-12-02', overall_share: 0 },
        { ...sample, trend_date: '2026-12-01', overall_share: 0.6 },
        { ...sample, trend_date: '2026-12-01', keyword: 'flakes', volume: 100, overall_share: 0 },
        { ...sample, trend_date: '2026-12-03', volume: 0 }
    ]);
    assert.equal(result.value, rollUpWeightedSos(period).summary.weightedOverallSOS);
    assert.equal(result.value, 7.5);
    assert.deepEqual(result.trend, [
        { date: '2026-12-01', value: 30 },
        { date: '2026-12-02', value: 0 }
    ]);
});

test('comparison periods distinguish no coverage from zero brand share', () => {
    assert.equal(rollUpWeightedOverview([{ ...sample, rank_sum: 0 }]).value, null);
    assert.equal(rollUpWeightedOverview([{ ...sample, volume: null }]).value, null);
    assert.deepEqual(rollUpWeightedOverview([{ ...sample, overall_share: 0 }]), { value: 0, trend: [] });
});

test('platform overview keeps one combined row per platform, category and keyword', () => {
    const sql = weightedSosQuery({
        columns: new Set(['position', 'share_of_rank', 'volume_search', 'overall', 'spons']),
        where: 'POSITION <= 10', match: "lower(brand) IN ('test')", overview: true
    });
    assert.match(sql, /SELECT platform_name, keyword_category, keyword, 1 AS all_cities/);
    assert.match(sql, /WHERE POSITION <= 10 AND notEmpty\(keyword\)/);
    assert.doesNotMatch(sql, /GROUPING SETS|weighted_impressions/);
    const rows = [sample, { ...sample, platform_name: 'zepto', volume: 300, overall_share: 0 }];
    const { summary } = rollUpWeightedSos(rows);
    assert.equal(summary.weightedOverallSOS, rollUpWeightedOverview(rows).value);
    assert.equal(summary.weightedOverallSOS, 4.43);
    assert.deepEqual(summary.platforms.map(p => p.weightedOverallSOS), [17.71, 0]);
});

test('rank contributions are additive and volume is applied at the category and platform levels', () => {
    const { keywords, summary } = rollUpWeightedSos([
        sample,
        { ...sample, keyword: 'flakes', volume: 300, ad_share: 0, overall_share: 0, ad_rank_sum: 0, overall_rank_sum: 0 },
        { ...sample, keyword: 'dates', keyword_category: 'fruit', volume: 600, ad_share: 0, overall_share: 0.2, ad_rank_sum: 0, overall_rank_sum: 0.2 }
    ]);
    assert.deepEqual(keywords.get('oats'), {
        weightedOverallSOS: 17.71, weightedAdSOS: 10.42, weightedOrganicSOS: 7.29
    });
    assert.equal(keywords.get('flakes').weightedOverallSOS, 0);
    assert.equal(summary.weightedOverallSOS, 13.77);
    assert.equal(summary.weightedAdSOS, 1.04);
    assert.equal(summary.weightedOrganicSOS, 12.73);
    assert.equal(summary.platforms[0].shareOfRankSum, 2.688);
    assert.deepEqual(summary.platforms[0].rankSums, {
        weightedOverallSOS: 0.3771, weightedAdSOS: 0.1042, weightedOrganicSOS: 0.2729
    });
});

test('platform sums stay separate and city rows do not double count search volume', () => {
    const { summary, keywords, cities } = rollUpWeightedSos([
        sample,
        { ...sample, platform_name: 'amazon', volume: 300, rank_sum: 1, ad_share: 0.1404, overall_share: 0.1404, ad_rank_sum: 0.1404, overall_rank_sum: 0.1404 },
        { ...sample, city: 'delhi', all_cities: 0, ad_share: 0, overall_share: 0.1042 }
    ]);
    assert.equal(summary.platforms.reduce((sum, p) => sum + p.searchVolume, 0), 400);
    assert.equal(keywords.get('oats').weightedOverallSOS, 14.96);
    assert.deepEqual(summary.platforms.map(p => [p.platform, p.shareOfRankSum, p.weightedOverallSOS]),
        [['amazon', 1, 14.04], ['blinkit', 0.896, 17.71]]);
    assert.equal(cities.get('delhi').weightedOverallSOS, 10.42);
});

test('missing rank coverage stays unavailable, separate from zero owned results', () => {
    const missing = { ...sample, platform_name: '1_mg', rank_sum: null, ad_share: null, overall_share: null };
    const { keywords, summary } = rollUpWeightedSos([missing]);
    assert.equal(keywords.get('oats').weightedOverallSOS, null);
    assert.equal(summary.weightedAdSOS, null);
    assert.equal(summary.platforms[0].shareOfRankSum, null);
    assert.equal(rollUpWeightedSos([sample, missing]).summary.weightedOverallSOS, 17.71);
});

test('keyword rank share needs no volume but the overview does', () => {
    const { keywords, summary, cities } = rollUpWeightedSos([
        { ...sample, volume: null },
        { ...sample, volume: null, all_cities: 0, city: 'delhi' }
    ], true);
    assert.equal(keywords.get('oats').weightedOverallSOS, 17.71);
    assert.equal(cities.get('delhi').weightedOverallSOS, 17.71);
    assert.equal(summary.weightedOverallSOS, null);
});

test('use stored rank shares for overall results and sponsored placements in the current workspace', () => {
    const columns = new Set(['position', 'share_of_rank', 'volume_search', 'overall', 'spons']);
    const query = () => weightedSosQuery({ columns, where: '1=1', match: 'flag = 1' });
    assert.match(query(), /FROM rb_kw_olap/);
    assert.match(query(), /POSITION > 0 AND overall = 1/);
    assert.match(query(), /sumIf.*share_of_rank.*spons = 1/);
    columns.delete('share_of_rank');
    assert.equal(query(), null);
});

test('rank sums are independent of keyword volume and exclude duplicate city rollups', () => {
    const { summary } = rollUpWeightedSos([
        { ...sample, volume: null, overall_rank_sum: 12.5, ad_rank_sum: 5.25 },
        { ...sample, city: 'pune', all_cities: 0 }
    ]);
    assert.equal(summary.platforms[0].weightedOverallSOS, null);
    assert.deepEqual(summary.platforms[0].rankSums, {
        weightedOverallSOS: 12.5, weightedAdSOS: 5.25, weightedOrganicSOS: 7.25
    });
});

test('weighted fields preserve the original SOS, search volume and leading brand', () => {
    const { keywords, summary, cities } = rollUpWeightedSos([
        { ...sample, keyword: 'OATS' },
        { ...sample, all_cities: 0, city: 'Nation' }
    ]);
    const original = {
        overallSOS: 8.82, organicSOS: 8.44, paidSOS: 16.44,
        leadingBrand: 'Yoga Bar', searchVolume: 456, totalSearchVolume: 678
    };
    for (const metrics of [keywords.get('oats'), summary, cities.get('nation')]) {
        const merged = { ...original, ...metrics };
        for (const [field, value] of Object.entries(original)) assert.equal(merged[field], value);
        assert.deepEqual([
            merged.overallSOS, merged.organicSOS, merged.paidSOS,
            merged.weightedOverallSOS, merged.weightedOrganicSOS, merged.weightedAdSOS
        ], [8.82, 8.44, 16.44, 17.71, 7.29, 10.42]);
    }
});
