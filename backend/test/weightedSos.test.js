import assert from 'node:assert/strict';
import test from 'node:test';
import { rollUpWeightedSos, weightedSosQuery } from '../src/services/weightedSos.js';

const sample = {
    platform_name: 'blinkit', keyword_category: 'grains', keyword: 'oats',
    all_cities: 1, volume: 100, rank_sum: 0.896, ad_share: 0.1042, overall_share: 0.1771,
    ad_rank_sum: 0.1042, overall_rank_sum: 0.1771
};

test('rank contributions are additive and volume is applied at the category and platform levels', () => {
    const { keywords, summary } = rollUpWeightedSos([
        sample,
        { ...sample, keyword: 'flakes', volume: 300, ad_share: 0, overall_share: 0, ad_rank_sum: 0, overall_rank_sum: 0 },
        { ...sample, keyword: 'dates', keyword_category: 'fruit', volume: 600, ad_share: 0, overall_share: 0.2, ad_rank_sum: 0, overall_rank_sum: 0.2 }
    ]);
    assert.deepEqual(keywords.get('oats'), {
        searchVolume: 100, weightedOverallSOS: 17.71, weightedAdSOS: 10.42, weightedOrganicSOS: 7.29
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
    assert.equal(summary.searchVolume, 400);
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
