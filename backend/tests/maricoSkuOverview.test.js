import test from 'node:test';
import assert from 'node:assert/strict';
import { buildMaricoSkuQuery, assembleMaricoSkuRows } from '../src/services/maricoSkuOverviewService.js';
import { dbStorage, isMaricoDb, queryClickHouse } from '../src/config/clickhouse.js';

const columns = names => new Map(names.map(name => [name.toLowerCase(), name]));
const pdpColumns = columns(['DATE', 'Comp_flag', 'Platform', 'Brand', 'Category', 'msl', 'channel', 'Location', 'sap_code', 'Web_Pid', 'Sales', 'Qty_Sold', 'Ad_Spend', 'Ad_sales', 'Ad_Clicks', 'Ad_Impressions', 'Ad_Quantity_sold', 'neno_osa', 'deno_osa', 'buy_box_neno_osa', 'Selling_Price', 'listing_percent', 'MRP', 'delivery_date']);
const skuColumns = columns(['sap_Code', 'web_pid', 'sub_brand', 'rb_sku_platform_id', 'sku_title', 'image_url']);
const build = (filters = {}, extra = {}) => buildMaricoSkuQuery({ pdpColumns, skuColumns, filters, startDate: '2026-11-01', endDate: '2026-11-30', ...extra });

test('Marico tenant gate leaves other client databases on their existing path', () => {
    for (const db of ['marico', 'marico_beardo', 'marico_true_element', 'marico_4700bc', 'marico_justherbs_kaya']) assert.equal(isMaricoDb(db), true);
    for (const db of ['mars', 'boat', 'drl', 'prestige']) assert.equal(isMaricoDb(db), false);
});

test('identifiers require the approved columns and preserve casing', () => {
    const { query } = build();
    assert.match(query, /s\.`sap_Code`/);
    assert.match(query, /p\.`sap_code`/);
    const wrongColumns = new Map(skuColumns);
    wrongColumns.delete('sap_code');
    wrongColumns.set('item_code', 'item_code');
    assert.throws(() => build({}, { skuColumns: wrongColumns }), /requires rb_sku_platform.sap_code/);
    assert.deepEqual([...new Set([...query.matchAll(/FROM (rb_\w+)/g)].map(m => m[1]))].sort(), ['rb_pdp_olap', 'rb_sku_platform']);
});

test('SAP and PID filters remain separate, parameterized, and case preserving', () => {
    const attack = "a' OR 1=1 --";
    const { query, params } = build({ sapCode: ['SAP-A'], skuCode: ['PID-1'], skuName: [attack], platform: 'Amazon,Flipkart', channel: 'E-commerce' });
    assert.deepEqual(params.sapCodes, ['SAP-A']);
    assert.deepEqual(params.webPids, ['PID-1']);
    assert.deepEqual(params.platforms, ['amazon', 'flipkart']);
    assert.deepEqual(params.channels, ['ecommerce']);
    assert.equal(query.includes(attack), false);
    assert.deepEqual(params.skuNames, [attack]);
});

test('same title on different SAPs stays distinct; platform totals and comparisons use SAP identity', () => {
    const row = (sap, platform, sales) => ({ entity_key: `sap:${sap}`, sap_code: sap, sku_title: 'Same title', platform, sales, neno: 2, deno: 4, listing_percent: 50 });
    const current = [row('A', 'amazon', 100), row('A', 'flipkart', 100), row('B', 'amazon', 25)];
    const previous = [row('B', 'amazon', 20), row('A', 'flipkart', 80), row('A', 'amazon', 50)];
    const result = assembleMaricoSkuRows(current, previous, m => [{ title: 'Offtakes', rawVal: m.offtake, previous: m.prevOfftake }], true);
    assert.equal(result.length, 2);
    assert.equal(result[0].totalSales, 200);
    assert.deepEqual(result[0].columns.map(c => [c.platform, c.rawVal, c.previous]), [['amazon', 100, 50], ['flipkart', 100, 80]]);
    assert.equal(result[1].sapCode, 'B');
});

test('zero sales remains a real zero, not missing data', () => {
    const [row] = assembleMaricoSkuRows([{ entity_key: 'sap:A', sap_code: 'A', sku_title: 'Title', platform: 'amazon', sales: 0 }], [], () => [{ title: 'Offtakes', value: 'N/A' }], true);
    assert.equal(row.totalSales, 0);
    assert.equal(row.columns[0].value, '₹0');
    assert.equal(row.columns[0].rawVal, 0);
});

// Opt-in read-only ClickHouse integration. All fixture records are SELECT literals;
// no CREATE, INSERT, temporary tables, or other database mutations are used.
const integration = process.env.MARICO_SKU_INTEGRATION === '1';
const pdpFixture = `SELECT toDate(f.1) AS DATE, f.2 AS sap_code, f.3 AS Web_Pid, f.4 AS Platform,
    f.5 AS Sales, f.6 AS Selling_Price, 0 AS Comp_flag, 'brand' AS Brand, 'category' AS Category,
    1 AS msl, 'ecommerce' AS channel, 'national' AS Location, 1 AS Qty_Sold, 10 AS Ad_Spend,
    20 AS Ad_sales, 5 AS Ad_Clicks, 100 AS Ad_Impressions, 1 AS Ad_Quantity_sold,
    1 AS neno_osa, 2 AS deno_osa, 1 AS buy_box_neno_osa, 50 AS listing_percent,
    100 AS MRP, '' AS delivery_date
    FROM (SELECT arrayJoin([
        ('2026-11-01','A','pid-1','amazon',100.,10.),
        ('2026-11-02','A','pid-1','amazon',100.,20.),
        ('2026-11-03','A','pid-3','amazon',25.,30.),
        ('2026-11-01','A','pid-2','flipkart',50.,80.),
        ('2026-11-01','B','pid-1','amazon',40.,40.),
        ('2026-11-01','A','missing','amazon',900.,1.),
        ('2026-11-01','C','pid-1','amazon',900.,1.),
        ('2026-11-01','','pid-1','amazon',900.,1.),
        ('2026-11-01','na','invalid','amazon',900.,1.),
        ('2026-11-01','0','invalid','amazon',900.,1.),
        ('2026-10-01','A','pid-1','amazon',75.,1.)
    ]) AS f)`;
const skuFixture = `SELECT f.1 AS rb_sku_platform_id, f.2 AS sap_Code, f.3 AS web_pid,
    f.4 AS sku_title, '' AS image_url, 'sub-brand' AS sub_brand
    FROM (SELECT arrayJoin([
        (10,'A','pid-1','Later title'),
        (1,'A','pid-2','First title'),
        (11,'A','pid-1','Duplicate mapping'),
        (12,'A','pid-3','Another listing title'),
        (2,'B','pid-1','First title'),
        (3,'na','invalid','Invalid placeholder'),
        (4,'0','invalid','Invalid placeholder'),
        (5,'D','no-pdp-listing','Not in PDP')
    ]) AS f)`;

test('SQL counts facts once and aggregates every matched listing using only the two tables', { skip: !integration }, async () => {
    await dbStorage.run({ dbName: 'marico', querySettings: { readonly: 1, max_execution_time: 20, max_threads: 2 } }, async () => {
        const run = async (filters = {}, optionsOnly = false) => {
            const { query, params } = build(filters, { optionsOnly });
            const fixtureQuery = query.replaceAll('FROM rb_pdp_olap p', `FROM (${pdpFixture}) p`).replaceAll('FROM rb_sku_platform s', `FROM (${skuFixture}) s`);
            return queryClickHouse(fixtureQuery, params, { readonly: 1 });
        };
        const combined = await run();
        assert.equal(combined.length, 2, 'Unmatched SAP/PIDs and placeholders must be excluded');
        const a = combined.find(r => r.sap_code === 'A');
        assert.equal(a.sales, 275, 'Repeated mapping rows must not multiply sales; equal-value sales both count');
        assert.equal(a.sku_title, 'First title', 'Smallest master ID determines the title across platforms');
        assert.equal(a.asp, 35, 'Combined ASP must average facts, not platform averages');
        assert.equal(combined.find(r => r.sap_code === 'B').sales, 40, 'Same PID on a different SAP must not leak into A');
        const split = await run({ breakdown: 'platform' });
        assert.equal(split.filter(r => r.sap_code === 'A').reduce((sum, r) => sum + r.sales, 0), a.sales);
        const amazon = await run({ platform: 'Amazon', sapCode: 'A' });
        assert.equal(amazon[0].sales, 225);
        assert.equal(amazon[0].sku_title, 'First title', 'Title remains stable when selecting one platform');
        assert.equal((await run({ sapCode: 'A', skuCode: 'pid-1' }))[0].sales, 200);
        assert.equal((await run({ skuName: 'First title' })).length, 2);
        assert.equal((await run({ brand: "x' OR 1=1 --" })).length, 0);
        assert.equal((await run({ msl: '0' })).length, 2, 'All SKUs must include top SKUs');
        assert.deepEqual(await run({}, true), [{ sapCode: 'A', name: 'First title' }, { sapCode: 'B', name: 'First title' }]);
    });
});
