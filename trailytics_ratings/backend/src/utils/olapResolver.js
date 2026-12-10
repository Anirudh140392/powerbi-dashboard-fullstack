import clickhouse from '../config/clickhouse.js';

let _olapEnabledDbs = null;
let _lastFetchTime = 0;
const CACHE_TTL_MS = 60 * 1000; // 60s cache TTL
let _fetchPromise = null;
const _tableCache = new Map();
const _paretoColCache = new Map(); // key: `${normDb}.${tableName}` -> { value: boolean, fetchedAt: number }
const _paretoFetchPromises = new Map();
const _tableColumnsCache = new Map(); // key: `${normDb}.${tableName}` -> { value: Set<string>, fetchedAt: number }
const _tableColumnsPromises = new Map();

/**
 * Refreshes the set of enabled databases from admin_master.tb_database
 * and checks existing OLAP tables (rb_reviews_olap vs rb_review_olap).
 */
export async function refreshOlapEnabledDbs() {
    if (_fetchPromise) return _fetchPromise;

    _fetchPromise = (async () => {
        try {
            const res = await clickhouse.query({
                query: 'SELECT db_name FROM admin_master.tb_database',
                format: 'JSONEachRow'
            });
            const rows = await res.json();
            const dbs = new Set(
                rows
                    .map((r) => (r.db_name || '').trim().toLowerCase())
                    .filter(Boolean)
            );
            if (dbs.size > 0) {
                _olapEnabledDbs = dbs;
                _lastFetchTime = Date.now();
            }

            // Discover whether each DB has rb_reviews_olap or rb_review_olap
            try {
                const tblRes = await clickhouse.query({
                    query: "SELECT database, name FROM system.tables WHERE name IN ('rb_reviews_olap', 'rb_review_olap')",
                    format: 'JSONEachRow'
                });
                const tblRows = await tblRes.json();
                for (const row of tblRows) {
                    const db = (row.database || '').trim().toLowerCase();
                    if (db) {
                        if (!_tableCache.has(db) || row.name === 'rb_reviews_olap') {
                            _tableCache.set(db, row.name);
                        }
                    }
                }
                const paretoRes = await clickhouse.query({
                    query: "SELECT lower(database) AS db, table FROM system.columns WHERE table IN ('rb_reviews_olap', 'rb_review_olap') AND name = 'pareto_status'",
                    format: 'JSONEachRow'
                });
                const paretoRows = await paretoRes.json();
                const paretoSet = new Set(paretoRows.map((r) => `${(r.db || '').trim().toLowerCase()}.${r.table}`));
                const fetchedAt = Date.now();
                for (const row of tblRows) {
                    const db = (row.database || '').trim().toLowerCase();
                    if (db && row.name) {
                        const key = `${db}.${row.name}`;
                        _paretoColCache.set(key, { value: paretoSet.has(key), fetchedAt });
                    }
                }
            } catch (_) {}
        } catch (err) {
            console.error('[olapResolver] Error fetching db_names from admin_master.tb_database:', err?.message || err);
            if (!_olapEnabledDbs) {
                _olapEnabledDbs = new Set(
                    (process.env.OLAP_ENABLED_DBS || '')
                        .split(',')
                        .map((s) => s.trim().toLowerCase())
                        .filter(Boolean)
                );
            }
        } finally {
            _fetchPromise = null;
        }
        return _olapEnabledDbs;
    })();

    return _fetchPromise;
}

/**
 * Returns the set of enabled OLAP databases.
 * Dynamically populated from admin_master.tb_database.
 */
function getOlapEnabledDbs() {
    const now = Date.now();
    if (_olapEnabledDbs === null || now - _lastFetchTime > CACHE_TTL_MS) {
        refreshOlapEnabledDbs().catch(() => {});
    }

    if (_olapEnabledDbs === null) {
        return new Set(
            (process.env.OLAP_ENABLED_DBS || '')
                .split(',')
                .map((s) => s.trim().toLowerCase())
                .filter(Boolean)
        );
    }
    return _olapEnabledDbs;
}

/**
 * Returns true if the given db name should use the OLAP single-table mode.
 * @param {string} dbName - The database name from the auth context.
 */
export function useOlapTable(dbName) {
    if (!dbName) return false;
    const norm = dbName.trim().toLowerCase();
    if (norm === 'prestige' || norm.includes('prestige')) return true;
    if (norm === 'marico_4700bc' || norm === 'marico_true_element' || norm.includes('marico')) {
        return true;
    }
    return getOlapEnabledDbs().has(norm);
}

/**
 * Returns the exact OLAP table name for a given database.
 * Databases like 'prestige', 'marico_4700bc' and 'marico_true_element' use 'rb_reviews_olap'.
 * Others like 'drl', 'danone' use 'rb_review_olap'.
 * @param {string} dbName
 */
export function getOlapTableName(dbName) {
    if (!dbName) return process.env.OLAP_TABLE_NAME || 'rb_review_olap';
    const norm = dbName.trim().toLowerCase();
    if (_tableCache.has(norm)) {
        return _tableCache.get(norm);
    }
    if (norm === 'prestige' || norm.includes('prestige') || norm === 'marico_4700bc' || norm === 'marico_true_element' || norm.includes('marico')) {
        return 'rb_reviews_olap';
    }
    return process.env.OLAP_TABLE_NAME || 'rb_review_olap';
}

// Initial async fetch after event loop tick so circular clickhouse client import is initialized
setImmediate(() => {
    refreshOlapEnabledDbs().catch(() => {});
});

/**
 * Checks whether the target ClickHouse OLAP table has the `pareto_status` column,
 * cached per (database, table) with CACHE_TTL_MS so queries work safely across
 * DBs whose OLAP schemas differ (e.g., prestige has `pareto_status`, drl/danone do not).
 * @param {string} dbName
 * @param {string} [tableName]
 * @returns {Promise<boolean>}
 */
export async function hasParetoStatusColumn(dbName, tableName) {
    if (!dbName) return false;
    const normDb = dbName.trim().toLowerCase();
    let tbl = (tableName || getOlapTableName(normDb) || '').trim();
    if (tbl.includes('.')) {
        tbl = tbl.split('.').pop();
    }
    if (!normDb || !tbl) return false;

    const cacheKey = `${normDb}.${tbl}`;
    const cached = _paretoColCache.get(cacheKey);
    if (cached && Date.now() - cached.fetchedAt <= CACHE_TTL_MS) {
        return cached.value;
    }

    if (_fetchPromise) {
        try {
            await _fetchPromise;
        } catch (_) {}
        const refreshed = _paretoColCache.get(cacheKey);
        if (refreshed && Date.now() - refreshed.fetchedAt <= CACHE_TTL_MS) {
            return refreshed.value;
        }
    }

    if (!_paretoFetchPromises.has(cacheKey)) {
        const lookupPromise = (async () => {
            try {
                const res = await clickhouse.query({
                    query: `
                        SELECT count() AS cnt
                        FROM system.columns
                        WHERE lower(database) = {dbName:String}
                          AND table = {tableName:String}
                          AND name = 'pareto_status'
                    `,
                    query_params: { dbName: normDb, tableName: tbl },
                    format: 'JSONEachRow'
                });
                const rows = await res.json();
                const hasCol = Number(rows[0]?.cnt || 0) > 0;
                _paretoColCache.set(cacheKey, { value: hasCol, fetchedAt: Date.now() });
                return hasCol;
            } catch (err) {
                console.error('[olapResolver] Error checking pareto_status column:', err?.message || err);
                return _paretoColCache.get(cacheKey)?.value ?? false;
            } finally {
                _paretoFetchPromises.delete(cacheKey);
            }
        })();
        _paretoFetchPromises.set(cacheKey, lookupPromise);
    }

    return _paretoFetchPromises.get(cacheKey);
}

/**
 * Returns the lowercase Set of column names for a ClickHouse table (60s TTL).
 * @param {string} dbName
 * @param {string} [tableName]
 * @returns {Promise<Set<string>>}
 */
export async function getOlapColumns(dbName, tableName) {
    if (!dbName) return new Set();
    const normDb = dbName.trim().toLowerCase();
    let tbl = (tableName || getOlapTableName(normDb) || '').trim();
    if (tbl.includes('.')) {
        tbl = tbl.split('.').pop();
    }
    if (!normDb || !tbl) return new Set();

    const cacheKey = `${normDb}.${tbl}`;
    const cached = _tableColumnsCache.get(cacheKey);
    if (cached && Date.now() - cached.fetchedAt <= CACHE_TTL_MS) {
        return cached.value;
    }

    if (!_tableColumnsPromises.has(cacheKey)) {
        const lookupPromise = (async () => {
            try {
                const res = await clickhouse.query({
                    query: `
                        SELECT lower(name) AS col_name
                        FROM system.columns
                        WHERE lower(database) = {dbName:String}
                          AND table = {tableName:String}
                    `,
                    query_params: { dbName: normDb, tableName: tbl },
                    format: 'JSONEachRow'
                });
                const rows = await res.json();
                const colSet = new Set(rows.map((r) => r.col_name).filter(Boolean));
                _tableColumnsCache.set(cacheKey, { value: colSet, fetchedAt: Date.now() });
                return colSet;
            } catch (err) {
                console.error('[olapResolver] Error fetching OLAP table columns:', err?.message || err);
                return _tableColumnsCache.get(cacheKey)?.value ?? new Set();
            } finally {
                _tableColumnsPromises.delete(cacheKey);
            }
        })();
        _tableColumnsPromises.set(cacheKey, lookupPromise);
    }

    return _tableColumnsPromises.get(cacheKey);
}

/**
 * Normalizes a raw `pareto_status` value into one of the three UI buckets:
 * 'Pareto' | 'NPD' | 'Non-Pareto'. NULL/empty/unrecognized values default to 'Non-Pareto'.
 * @param {string|null|undefined} raw
 * @returns {'Pareto'|'NPD'|'Non-Pareto'}
 */
export function normalizeParetoStatus(raw) {
    const val = String(raw ?? '').trim().toLowerCase();
    if (val === 'pareto') return 'Pareto';
    if (val === 'npd') return 'NPD';
    return 'Non-Pareto';
}

/**
 * Classification priority when deduplicating a SKU across multiple rows/platforms:
 * Pareto (3) > NPD (2) > Non-Pareto (1).
 * @param {string|null|undefined} raw
 * @returns {number}
 */
export function getParetoPriority(raw) {
    const val = String(raw ?? '').trim().toLowerCase();
    if (val === 'pareto') return 3;
    if (val === 'npd') return 2;
    return 1;
}

/**
 * Returns a ClickHouse expression evaluating row-level pareto priority (3=Pareto, 2=NPD, 1=Non-Pareto).
 * @param {string} [tableAlias='o']
 * @param {boolean} [hasPareto=false]
 */
export function olapParetoPriorityExpr(tableAlias = 'o', hasPareto = false) {
    if (!hasPareto) return 'toUInt8(1)';
    const col = tableAlias ? `${tableAlias}.pareto_status` : 'pareto_status';
    return `multiIf(lower(trim(coalesce(toString(${col}), ''))) = 'pareto', toUInt8(3), lower(trim(coalesce(toString(${col}), ''))) = 'npd', toUInt8(2), toUInt8(1))`;
}

/**
 * Maps a numeric pareto priority expression (3/2/1) to the canonical bucket string.
 * @param {string} prioExpr
 */
export function olapParetoBucketFromPrioExpr(prioExpr) {
    return `multiIf(${prioExpr} = 3, 'Pareto', ${prioExpr} = 2, 'NPD', 'Non-Pareto')`;
}

/**
 * Returns a ClickHouse expression normalizing `pareto_status` on the current row (or `'Non-Pareto'` if absent).
 * @param {string} [tableAlias='o']
 * @param {boolean} [hasPareto=false]
 */
export function olapNormalizedParetoExpr(tableAlias = 'o', hasPareto = false) {
    if (!hasPareto) return `'Non-Pareto'`;
    return olapParetoBucketFromPrioExpr(olapParetoPriorityExpr(tableAlias, true));
}

/**
 * Builds a ClickHouse WHERE predicate for `pareto_status` filter query values
 * (supports comma-separated lists, case-insensitivity, and `'Non-Pareto (Unclassified)'`).
 * Returns null when no restriction applies.
 * @param {string|undefined|null} paretoStatus
 * @param {string} [tableAlias='o']
 * @param {Record<string, unknown>} [queryParams={}]
 * @param {boolean} [hasPareto=false]
 * @param {string} [paramPrefix='paretoStatus']
 * @returns {string|null}
 */
export function buildOlapParetoFilter(paretoStatus, tableAlias = 'o', queryParams = {}, hasPareto = false, paramPrefix = 'paretoStatus') {
    if (!paretoStatus) return null;
    const rawTokens = String(paretoStatus)
        .split(',')
        .map((s) => s.trim())
        .filter((s) => s && s.toLowerCase() !== 'all');
    if (rawTokens.length === 0) return null;

    const normalizedTokens = Array.from(new Set(rawTokens.map((t) => {
        const lower = t.toLowerCase();
        if (lower === 'non-pareto (unclassified)' || lower === 'non-pareto' || lower === 'unclassified') {
            return 'non-pareto';
        }
        return lower;
    })));

    if (!hasPareto) {
        return normalizedTokens.includes('non-pareto') ? null : '1 = 0';
    }

    const col = tableAlias ? `${tableAlias}.pareto_status` : 'pareto_status';
    const normExpr = `lower(trim(coalesce(toString(${col}), '')))`;
    const clauses = [];
    let paramIdx = 0;

    for (const token of normalizedTokens) {
        if (token === 'pareto') {
            clauses.push(`${normExpr} = 'pareto'`);
        } else if (token === 'npd') {
            clauses.push(`${normExpr} = 'npd'`);
        } else if (token === 'non-pareto') {
            clauses.push(`${normExpr} NOT IN ('pareto', 'npd')`);
        } else {
            const pName = `${paramPrefix}_${paramIdx++}`;
            queryParams[pName] = token;
            clauses.push(`${normExpr} = {${pName}:String}`);
        }
    }

    if (clauses.length === 0) return null;
    return clauses.length === 1 ? clauses[0] : `(${clauses.join(' OR ')})`;
}

export { buildWebPidCondition, normalizeWebPid } from './webPidHelper.js';


