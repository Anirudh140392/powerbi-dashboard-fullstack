import dayjs from 'dayjs';
import { queryClickHouse } from '../config/clickhouse.js';
import { getTableColumns } from '../utils/schemaHelper.js';

const values = value => (Array.isArray(value) ? value : String(value ?? '').split(','))
    .map(v => String(v).trim()).filter(v => v && !['all', 'all platforms'].includes(v.toLowerCase()));
const text = column => `trim(ifNull(toString(${column}), ''))`;
const validSap = column => `lower(${column}) NOT IN ('', '0', 'na', 'n/a', 'null', 'none', '-')`;
const number = column => `ifNull(toFloat64OrNull(toString(${column})), 0)`;

// Resolve exact column names only: never substitute a different code or table.
function column(columns, name, alias) {
    const actual = columns.get(name.toLowerCase());
    if (!actual) throw new Error(`Marico SKU overview requires ${alias === 'p' ? 'rb_pdp_olap' : 'rb_sku_platform'}.${name}`);
    return `${alias}.\`${actual.replaceAll('`', '``')}\``;
}

export function buildMaricoSkuQuery({ pdpColumns, skuColumns, filters, startDate, endDate, optionsOnly = false }) {
    const p = name => column(pdpColumns, name, 'p');
    const s = name => column(skuColumns, name, 's');
    const params = { startDate, endDate };
    const conditions = [`toDate(${p('date')}) BETWEEN {startDate:Date} AND {endDate:Date}`, `${p('comp_flag')} = 0`];
    const addFilter = (name, expr, input, lower = true) => {
        const list = values(input);
        if (!list.length) return;
        params[name] = lower ? list.map(v => v.toLowerCase()) : list;
        conditions.push(`${lower ? `lower(${expr})` : expr} IN {${name}:Array(String)}`);
    };
    const platform = text(p('platform'));
    addFilter('platforms', platform, filters.skuOverviewPlatform || filters['platform[]'] || filters.platform);
    addFilter('brands', text(p('brand')), filters['brand[]'] || filters.brand);
    addFilter('categories', text(p('category')), filters['category[]'] || filters.category);
    // The overview's Top SKU control uses 0 (or 0 + 1) for all SKUs.
    const msl = values(filters.msl);
    if (msl.length === 1 && msl[0] === '1') addFilter('msls', text(p('msl')), msl);
    addFilter('sapCodes', 'm.sap', filters['sapCode[]'] || filters.sapCode || filters.sap_code, false);
    addFilter('webPids', text(p('web_pid')), filters['skuCode[]'] || filters.skuCode, false);
    addFilter('subBrands', 'm.sub_brand', filters['subBrand[]'] || filters.subBrand || filters.sub_brand);
    const channels = values(filters['channel[]'] || filters.channel).map(v => {
        const value = v.toLowerCase();
        if (value.includes('quick') || value === 'qcomm') return 'quickcomm';
        return ['ecommerce', 'e-commerce', 'ecom'].includes(value) ? 'ecommerce' : value;
    });
    addFilter('channels', text(p('channel')), channels);
    const locations = values(filters['location[]'] || filters.location).filter(v => v.toLowerCase() !== 'all india');
    if (locations.length) {
        params.locations = [...new Set(locations.flatMap(v => {
            const name = v.toLowerCase();
            if (['bengaluru', 'bangalore'].includes(name)) return ['bengaluru', 'bangalore'];
            if (['gurugram', 'gurgaon'].includes(name)) return ['gurugram', 'gurgaon'];
            return [name];
        }))];
        conditions.push(`if(lower(${platform}) IN ('amazon', 'flipkart'), lower(${text(p('location'))}) IN ('nation', 'national'), lower(${text(p('location'))}) IN {locations:Array(String)})`);
    }
    const names = values(filters.skuName || filters['skuName[]']);
    if (names.length) {
        params.skuNames = names;
        conditions.push(`arrayExists(term -> positionCaseInsensitiveUTF8(t.sku_title, term) > 0, {skuNames:Array(String)})`);
    }
    const sap = text(s('sap_code'));
    const pid = text(s('web_pid'));
    const pdpSap = text(p('sap_code'));
    const pdpPid = text(p('web_pid'));
    const order = `tuple(${s('rb_sku_platform_id')}, ifNull(${s('sku_title')}, ''))`;
    const sum = name => `sum(${number(p(name))})`;
    const neno = number(p('neno_osa'));
    const deno = number(p('deno_osa'));
    const price = number(p('selling_price'));
    const mrp = number(p('mrp'));
    const sales = number(p('sales'));
    const delivery = `dateDiff('day', ${p('date')}, coalesce(parseDateTimeBestEffortOrNull(toString(${p('delivery_date')})), parseDateTimeBestEffortOrNull(concat(toString(${p('delivery_date')}), ' ', toString(toYear(${p('date')}))))))`;

    return {
        params,
        query: `WITH
            listing_map AS (
                SELECT ${sap} AS sap, ${pid} AS pid,
                    argMin(ifNull(${s('sub_brand')}, ''), ${order}) AS sub_brand
                FROM rb_sku_platform s
                WHERE ${validSap(sap)} AND ${pid} != ''
                GROUP BY sap, pid
            ),
            titles AS (
                SELECT ${sap} AS sap,
                    argMin(ifNull(${s('sku_title')}, ''), ${order}) AS sku_title,
                    argMin(ifNull(${s('image_url')}, ''), ${order}) AS image_url
                FROM rb_sku_platform s
                WHERE ${validSap(sap)} AND ${pid} != ''
                GROUP BY sap
            )
            ${optionsOnly ? 'SELECT DISTINCT m.sap AS sapCode, t.sku_title AS name' : `SELECT
                concat('sap:', m.sap) AS entity_key,
                m.sap AS sap_code,
                any(ifNull(t.sku_title, '')) AS sku_title,
                any(ifNull(t.image_url, '')) AS image_url,
                ${filters.breakdown === 'platform' ? `lower(${platform})` : "''"} AS platform,
                ${sum('sales')} AS sales, ${sum('qty_sold')} AS units,
                ${sum('ad_spend')} AS spend, ${sum('ad_sales')} AS ad_sales,
                ${sum('ad_clicks')} AS clicks, ${sum('ad_impressions')} AS impressions,
                ${sum('ad_quantity_sold')} AS orders,
                ${sum('neno_osa')} AS neno, ${sum('deno_osa')} AS deno,
                ${sum('buy_box_neno_osa')} AS buy_box_neno,
                avgOrNullIf(${price}, ${price} > 0 AND ${neno} > 0) AS asp,
                avgOrNull(if(${number(p('listing_percent'))} > 0, ${number(p('listing_percent'))}, ${neno} / nullIf(${deno}, 0) * 100)) AS listing_percent,
                sum(${mrp} * ${number(p('qty_sold'))}) AS mrp_value,
                sum((${mrp} - ${price}) / nullIf(${mrp}, 0) * ${sales}) AS discount_value,
                avgOrNullIf(greatest(${delivery}, 0), ${delivery} <= 30 AND ${text(p('delivery_date'))} NOT IN ('', '0')) AS delivery_days`}
            FROM rb_pdp_olap p
            INNER JOIN listing_map m ON ${pdpSap} = m.sap AND ${pdpPid} = m.pid
            INNER JOIN titles t ON m.sap = t.sap
            WHERE ${conditions.join(' AND ')}
            ${optionsOnly ? 'ORDER BY name, sapCode' : 'GROUP BY entity_key, sap_code, platform ORDER BY sales DESC, entity_key, platform'}`
    };
}

const ratio = (a, b, scale = 1) => b > 0 ? a / b * scale : null;
function metrics(row) {
    if (!row) return {};
    const availability = ratio(row.neno, row.deno, 100);
    return {
        offtake: row.sales, offtakeUnits: row.units, spend: row.spend, inorgSales: row.ad_sales,
        inorgUnits: row.orders, availability, listingPercent: row.listing_percent,
        wtOsa: availability === null || row.listing_percent === null ? null : availability * row.listing_percent / 100,
        roas: ratio(row.ad_sales, row.spend), conversion: ratio(row.orders, row.clicks, 100),
        cpm: ratio(row.spend, row.impressions, 1000), cpc: ratio(row.spend, row.clicks),
        asp: row.asp, aov: ratio(row.ad_sales, row.orders),
        promoMyBrand: ratio(row.mrp_value - row.sales, row.mrp_value, 100),
        wtDiscount: ratio(row.discount_value, row.sales, 100),
        buyBoxPct: ratio(row.buy_box_neno, row.deno, 100), deliveryTime: row.delivery_days,
        // These metrics cannot be attributed by SAP from the two approved tables.
        sos: null, marketShare: null, categorySize: null, adSov: null, organicSov: null, promoCompete: null
    };
}

export function assembleMaricoSkuRows(current, previous, generateKpiColumns, breakdown) {
    const previousByKey = new Map(previous.map(row => [JSON.stringify([row.entity_key, row.platform]), row]));
    const entities = new Map();
    for (const row of current) {
        const previousMetrics = metrics(previousByKey.get(JSON.stringify([row.entity_key, row.platform])));
        const prev = Object.fromEntries(Object.entries(previousMetrics).map(([key, value]) => [`prev${key[0].toUpperCase()}${key.slice(1)}`, value]));
        if (!entities.has(row.entity_key)) {
            entities.set(row.entity_key, {
                key: row.entity_key, label: row.sku_title || 'Untitled SKU',
                sapCode: row.sap_code, type: 'SKU', logo: row.image_url || null,
                totalSales: 0, columns: []
            });
        }
        const entity = entities.get(row.entity_key);
        entity.totalSales += Number(row.sales) || 0;
        entity.columns.push(...generateKpiColumns({ ...metrics(row), ...prev }).map(col => ({
            ...col,
            // A matched listing with zero sales is different from missing data.
            ...(col.title === 'Offtakes' && Number(row.sales) === 0 ? { value: '₹0', rawVal: 0 } : {}),
            ...(breakdown ? { platform: row.platform } : {})
        })));
    }
    return [...entities.values()].sort((a, b) => b.totalSales - a.totalSales || a.key.localeCompare(b.key));
}

export async function getMaricoSkuOverview(filters, generateKpiColumns, { optionsOnly = false } = {}) {
    const [pdpColumns, skuColumns] = await Promise.all([getTableColumns('rb_pdp_olap'), getTableColumns('rb_sku_platform')]);
    const requestedStart = filters.startDate || filters.timeStart || filters.dateFrom || filters.date_from;
    const requestedEnd = filters.endDate || filters.timeEnd || filters.dateTo || filters.date_to;
    let end = requestedEnd && dayjs(requestedEnd);
    if (!end) {
        const latest = await queryClickHouse('SELECT max(DATE) AS date FROM rb_pdp_olap', {}, { readonly: 1 });
        if (!latest[0]?.date) return [];
        end = dayjs(latest[0].date);
    }
    let start = requestedStart ? dayjs(requestedStart) : end.subtract(parseInt(filters.months, 10) || 1, 'month');
    const limit = filters.maxAllowedDate && dayjs(filters.maxAllowedDate);
    if (limit && end.isAfter(limit)) end = limit;
    if (limit && start.isAfter(limit)) start = limit;
    let prevEnd = filters.compareEndDate ? dayjs(filters.compareEndDate) : start.subtract(1, 'day');
    let prevStart = filters.compareStartDate ? dayjs(filters.compareStartDate) : prevEnd.subtract(end.diff(start, 'day'), 'day');
    if (limit && prevEnd.isAfter(limit)) prevEnd = limit;
    if (limit && prevStart.isAfter(limit)) prevStart = limit;
    if ([start, end, prevStart, prevEnd].some(date => !date.isValid()) || start.isAfter(end) || prevStart.isAfter(prevEnd)) {
        throw new Error('Invalid SKU overview date range');
    }
    const breakdown = filters.breakdown === 'platform';
    const run = async (from, to) => {
        const { query, params } = buildMaricoSkuQuery({ pdpColumns, skuColumns, filters, startDate: from.format('YYYY-MM-DD'), endDate: to.format('YYYY-MM-DD'), optionsOnly });
        // Aggregate before presentation. The mapping has one row per SAP/PID,
        // so each PDP fact contributes once, even if master records repeat.
        return queryClickHouse(query, params, { readonly: 1 });
    };
    if (optionsOnly) return run(start, end);
    const [current, previous] = await Promise.all([run(start, end), run(prevStart, prevEnd)]);
    return assembleMaricoSkuRows(current, previous, generateKpiColumns, breakdown);
}
