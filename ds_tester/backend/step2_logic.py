import os
import re
import threading
from typing import Dict, Any, Optional, List, Tuple
import clickhouse_connect
from dotenv import load_dotenv

# Load backend environment configuration
BASE_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
load_dotenv(os.path.join(BASE_DIR, "backend", ".env"))

MARICO_CLICKHOUSE_HOST_MARKER = "13.232.194.195"
CLICKHOUSE_HOST = os.getenv("CLICKHOUSE_HOST") or os.getenv("CLICKHOUSE_URL", "http://13.200.55.131:8123")
CLICKHOUSE_USER = os.getenv("CLICKHOUSE_USER", "kenil_user")
CLICKHOUSE_PASSWORD = os.getenv("CLICKHOUSE_PASSWORD", "Kenil@Kavar0604")
DEFAULT_DB = os.getenv("CLICKHOUSE_DB", "drl")

_thread_local = threading.local()


def _is_marico_db(db_name: Optional[str]) -> bool:
    return bool(db_name and "marico" in str(db_name).lower())


def _resolve_clickhouse_connection(database: Optional[str] = None) -> Tuple[str, int, str, str, str, bool]:
    """
    Mirrors backend/src/config/clickhouse.js and adminClickhouse.js routing so
    Marico DBs, non-Marico analytics DBs (CLICKHOUSE_DEV_URL), and admin_master
    each connect to their intended ClickHouse host.
    """
    db_name = (database or DEFAULT_DB or "drl").strip()
    db_lower = db_name.lower()
    admin_db = (os.getenv("ADMIN_DB") or os.getenv("CLICKHOUSE_ADMIN_DB") or "admin_master").strip().lower()

    if db_lower in (admin_db, "admin_master", "system", "information_schema"):
        url = (
            os.getenv("ADMIN_CLICKHOUSE_URL")
            or os.getenv("CLICKHOUSE_ADMIN_URL")
            or os.getenv("CLICKHOUSE_URL")
            or os.getenv("CLICKHOUSE_HOST")
            or os.getenv("CLICKHOUSE_DEV_URL")
            or "http://13.200.55.131:8123"
        )
        username = (
            os.getenv("ADMIN_CLICKHOUSE_USER")
            or os.getenv("CLICKHOUSE_ADMIN_USER")
            or os.getenv("CLICKHOUSE_USER")
            or "main_user"
        )
        password = (
            os.getenv("ADMIN_CLICKHOUSE_PASSWORD")
            or os.getenv("CLICKHOUSE_ADMIN_PASSWORD")
            or os.getenv("CLICKHOUSE_PASSWORD")
            or "prod_dev@1215"
        )
    elif _is_marico_db(db_name):
        url = (
            os.getenv("MARICO_CLICKHOUSE_HOST")
            or os.getenv("MARICO_CLICKHOUSE_URL")
            or os.getenv("CLICKHOUSE_URL")
            or os.getenv("CLICKHOUSE_HOST")
            or "http://13.232.194.195:8123"
        )
        username = os.getenv("MARICO_CLICKHOUSE_USER") or os.getenv("CLICKHOUSE_USER") or "main_user"
        password = os.getenv("MARICO_CLICKHOUSE_PASSWORD") or os.getenv("CLICKHOUSE_PASSWORD") or "prod_dev@1215"
    else:
        non_marico_url = os.getenv("CLICKHOUSE_HOST") or os.getenv("CLICKHOUSE_URL")
        if non_marico_url and MARICO_CLICKHOUSE_HOST_MARKER in non_marico_url:
            # 13.232.194.195 only hosts Marico databases; route non-Marico clients to CLICKHOUSE_DEV_URL
            non_marico_url = os.getenv("CLICKHOUSE_DEV_URL") or "http://13.200.55.131:8123"
        url = non_marico_url or "http://13.200.55.131:8123"
        username = os.getenv("CLICKHOUSE_USER") or "kenil_user"
        password = os.getenv("CLICKHOUSE_PASSWORD") or "Kenil@Kavar0604"

    raw_url = str(url).strip()
    secure = raw_url.lower().startswith("https://")
    clean_host = raw_url.replace("http://", "").replace("https://", "").split("/")[0].strip()
    port = 8443 if secure else 8123
    if ":" in clean_host:
        host_part, port_part = clean_host.split(":", 1)
        clean_host = host_part
        try:
            port = int(port_part)
        except ValueError:
            port = 8443 if secure else 8123

    return clean_host, port, username, password, db_name, secure


def _infer_database_from_query(query: str) -> Optional[str]:
    m = re.search(r"\b(?:FROM|JOIN)\s+`?([A-Za-z_][A-Za-z0-9_]*)`?\.", query, flags=re.IGNORECASE)
    return m.group(1) if m else None


def get_clickhouse_client(database: Optional[str] = None):
    """
    Creates a read-only clickhouse-connect client using existing credentials from backend/.env.
    """
    clean_host, port, username, password, db_name, secure = _resolve_clickhouse_connection(database)
    client = clickhouse_connect.get_client(
        host=clean_host,
        port=port,
        username=username,
        password=password,
        database=db_name,
        secure=secure,
        connect_timeout=30,
        send_receive_timeout=120,
    )
    return client


def _get_pooled_clickhouse_client(database: Optional[str] = None):
    """Returns a thread-local cached ClickHouse client so queries reuse persistent HTTP connections."""
    clean_host, port, username, password, db_name, secure = _resolve_clickhouse_connection(database)
    cache = getattr(_thread_local, "clients", None)
    if cache is None:
        cache = {}
        _thread_local.clients = cache

    key = (clean_host, port, username, db_name, secure)
    client = cache.get(key)
    if client is None:
        client = clickhouse_connect.get_client(
            host=clean_host,
            port=port,
            username=username,
            password=password,
            database=db_name,
            secure=secure,
            connect_timeout=30,
            send_receive_timeout=120,
        )
        cache[key] = client
    return client


def period_to_date_range(period: Any) -> Tuple[str, str]:
    """
    Extracts start and end dates from the period dictionary or string.
    Comment on format found:
      The DS platform uses YYYY-MM-DD strings for DATE conditions on rb_pdp_olap.
    """
    if isinstance(period, dict):
        start = period.get("startDate") or period.get("start")
        end = period.get("endDate") or period.get("end")
        if start and end:
            return str(start)[:10], str(end)[:10]

    if isinstance(period, str):
        for sep in (" to ", " - ", " – ", " — "):
            if sep in period:
                parts = period.split(sep)
                if len(parts) == 2:
                    return parts[0].strip()[:10], parts[1].strip()[:10]

    raise ValueError(f"Period does not contain valid start and end dates: {period}")


def execute_select_query(
    query: str,
    parameters: Optional[Dict[str, Any]] = None,
    database: Optional[str] = None,
) -> List[Tuple]:
    """
    Executes a strict read-only query against the OLAP ClickHouse layer.
    Rejects any non-SELECT statements.
    """
    trimmed = query.strip()
    # Ensure read-only: only SELECT or WITH ... SELECT allowed
    first_word = re.split(r"\s+", trimmed.upper())[0] if trimmed else ""
    if first_word not in ("SELECT", "WITH"):
        raise ValueError(f"Security error: Query must be read-only (SELECT). Attempted: {first_word}")

    target_db = database or _infer_database_from_query(trimmed)
    client = _get_pooled_clickhouse_client(database=target_db)
    settings = {"max_threads": 2, "max_memory_usage": 2000000000}
    result = client.query(query, parameters=parameters, settings=settings)
    return result.result_rows


def resolve_table_column(database: Optional[str], table: str, target_name: str) -> str:
    """
    Dynamically discovers the exact column casing in ClickHouse for a table.
    """
    client = _get_pooled_clickhouse_client(database=database)
    cols = [r[0] for r in client.query(f"DESCRIBE TABLE {table}").result_rows]
    match = next((c for c in cols if c.lower() == target_name.lower()), target_name)
    return match



def check_platform_data_presence(client: Optional[str], platform: str, start_date: str, end_date: str) -> Dict[str, Any]:
    """
    Verifies data freshness and ingestion health for a platform in the ClickHouse database.
    If 0 records exist in the tested date range despite the platform being part of the client ecosystem,
    it detects the ingestion stall so it is flagged as an anomaly.
    Works universally across all clients (drl, boat, pidilite, etc.).
    """
    db_name = client or "drl"
    clean_p = platform.strip().lower()
    if not clean_p or clean_p == "all":
        return {"is_stalled": False, "period_rows": 1, "total_rows": 1, "max_date": None, "platform": platform}

    p_clean_sql = clean_p.replace("_", " ").replace("-", " ")
    try:
        # Check in primary OLAP table rb_pdp_olap
        query = f"""
        SELECT 
            countIf(DATE BETWEEN '{start_date}' AND '{end_date}') AS period_rows,
            count() AS total_rows,
            max(DATE) AS max_date
        FROM {db_name}.rb_pdp_olap
        WHERE lower(replaceAll(replaceAll(Platform, '_', ' '), '-', ' ')) = '{p_clean_sql}'
        """
        rows = execute_select_query(query, database=db_name)
        if rows and len(rows) > 0:
            p_rows = int(rows[0][0] or 0)
            t_rows = int(rows[0][1] or 0)
            m_date = str(rows[0][2] or "")[:10] if rows[0][2] else None

            # Case 1: Ingestion stalled - Historical data exists, but zero rows in active period
            if p_rows == 0 and t_rows > 0:
                return {
                    "is_stalled": True,
                    "period_rows": 0,
                    "total_rows": t_rows,
                    "max_date": m_date,
                    "platform": platform,
                    "reason": f"Data Ingestion Stalled: 0 records found for {platform.title()} in selected period ({start_date} to {end_date}). Last recorded sync was {m_date} ({t_rows:,} historical records). Pipeline stopped ingesting."
                }
            # Case 2: Platform registered in ecosystem (e.g. in rca_sku_dim) but 0 records ever ingested
            elif p_rows == 0 and t_rows == 0:
                dim_check = execute_select_query(
                    f"SELECT count() FROM {db_name}.rca_sku_dim WHERE lower(replaceAll(replaceAll(platform, '_', ' '), '-', ' ')) = '{p_clean_sql}'",
                    database=db_name
                )
                dim_count = int(dim_check[0][0] or 0) if dim_check else 0
                if dim_count > 0:
                    return {
                        "is_stalled": True,
                        "period_rows": 0,
                        "total_rows": 0,
                        "max_date": None,
                        "platform": platform,
                        "reason": f"Missing Platform Data: {platform.title()} is registered in client portfolio ({dim_count} SKUs configured), but 0 records exist in database. Data pipeline never synced."
                    }
            return {
                "is_stalled": False,
                "period_rows": p_rows,
                "total_rows": t_rows,
                "max_date": m_date,
                "platform": platform
            }
    except Exception as e:
        pass

    return {"is_stalled": False, "period_rows": 1, "total_rows": 1, "max_date": None, "platform": platform}
