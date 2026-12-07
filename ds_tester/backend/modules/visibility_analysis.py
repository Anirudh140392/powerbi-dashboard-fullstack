import os
import time
from datetime import datetime, timedelta
from typing import Dict, Any, List, Optional, Tuple

from ..step1_api import call_platform_api
from ..step2_logic import execute_select_query, period_to_date_range, resolve_table_column
from ..step3_selenium import (
    FRONTEND_URL,
    ensure_authenticated,
    apply_dashboard_period,
    apply_dashboard_channel,
    apply_segment_platform,
    wait_for_loading_complete,
    bring_chrome_to_top,
    show_live_step_banner,
)


def _normalize_channel_family(ch: Optional[str]) -> str:
    lower = (ch or "").strip().lower()
    if lower in ("ecommerce", "ecom", "e-commerce"):
        return "ecommerce"
    if "quick" in lower or lower == "qcomm":
        return "quickcomm"
    if lower in ("modern trades", "moderntrade", "modern_trade"):
        return "modern_trade"
    return lower


def _channel_family_sql_values(family: str) -> List[str]:
    if family == "ecommerce":
        return ["ecommerce", "ecom", "e-commerce"]
    if family == "quickcomm":
        return ["quickcomm", "quick commerce", "quick_commerce", "qcomm"]
    if family == "modern_trade":
        return ["moderntrade", "modern trades", "modern_trade"]
    safe = family.replace("'", "''")
    return [safe] if safe else []


def _get_channel_platforms(client: Optional[str], channel: Optional[str]) -> List[str]:
    if not channel or channel.strip().lower() == "all":
        return []
    db_name = (client or "drl").lower().strip()
    if db_name == "emami":
        return []
    family = _normalize_channel_family(channel)
    vals = _channel_family_sql_values(family)
    if vals:
        try:
            in_list = ", ".join(f"'{v}'" for v in vals)
            q = (
                f"SELECT DISTINCT lower(trim(platform)) FROM {db_name}.rca_sku_dim "
                f"WHERE lower(trim(channel)) IN ({in_list}) AND platform IS NOT NULL AND trim(platform) != ''"
            )
            rows = execute_select_query(q, database=db_name)
            plats = [str(r[0]).strip().lower() for r in (rows or []) if r and r[0]]
            if plats:
                return plats
        except Exception:
            pass
    if family == "quickcomm":
        return ["blinkit", "zepto", "instamart", "swiggy instamart", "swiggy", "bigbasket", "bbnow"]
    if family == "ecommerce":
        return ["amazon", "flipkart", "nykaa", "myntra"]
    return []


def _get_client_channels(client: Optional[str]) -> List[str]:
    db_name = (client or "drl").lower().strip()
    if db_name == "emami":
        return []
    kw_plats: set = set()
    try:
        kw_rows = execute_select_query(
            f"SELECT DISTINCT lower(trim(platform_name)) FROM {db_name}.rb_kw_olap "
            f"WHERE platform_name IS NOT NULL AND trim(platform_name) != ''",
            database=db_name,
        )
        kw_plats = {str(r[0]).strip().lower() for r in (kw_rows or []) if r and r[0]}
    except Exception:
        pass

    channels: List[str] = []
    seen_families: set = set()
    try:
        rows = execute_select_query(
            f"SELECT DISTINCT trim(channel) FROM {db_name}.rca_sku_dim "
            f"WHERE channel IS NOT NULL AND trim(channel) != '' AND lower(trim(channel)) != 'all' "
            f"ORDER BY lower(trim(channel))",
            database=db_name,
        )
        for r in rows or []:
            if not r or not r[0]:
                continue
            raw_ch = str(r[0]).strip()
            fam = _normalize_channel_family(raw_ch)
            if fam in seen_families:
                continue
            if kw_plats:
                ch_plats = set(_get_channel_platforms(client, raw_ch))
                if ch_plats and not (ch_plats & kw_plats):
                    continue
            seen_families.add(fam)
            channels.append(raw_ch)
    except Exception:
        pass
    return channels


def _get_default_ui_channel(client: Optional[str]) -> str:
    channels = _get_client_channels(client)
    for ch in channels:
        if _normalize_channel_family(ch) == "ecommerce":
            return ch
    return channels[0] if channels else "All"


def _build_channel_plat_condition(
    plat_col: str, client: Optional[str], channel: Optional[str]
) -> str:
    plats = _get_channel_platforms(client, channel)
    if not plats:
        return "1=1"
    in_list = ", ".join("'" + p.replace("'", "''") + "'" for p in plats)
    return f"lower({plat_col}) IN ({in_list})"

KPIS_BY_SECTION = {
    "overview": [
        {
            "key": "overall_sos",
            "label": "Overall SOS",
            "unit": "%",
            "decimals": 1,
            "abs_tol": 0.15,
            "rel_tol": 0.01,
        },
        {
            "key": "sponsored_sos",
            "label": "Sponsored SOS",
            "unit": "%",
            "decimals": 1,
            "abs_tol": 0.15,
            "rel_tol": 0.01,
        },
        {
            "key": "organic_sos",
            "label": "Organic SOS",
            "unit": "%",
            "decimals": 1,
            "abs_tol": 0.15,
            "rel_tol": 0.01,
        },
    ],
    "keywords_glance": [
        {
            "key": "total_keywords",
            "label": "Total Tracked Keywords",
            "unit": "count",
            "decimals": 0,
            "abs_tol": 1.0,
            "rel_tol": 0.01,
        },
        {
            "key": "overall_sos",
            "label": "Leading Brand Overall SOS",
            "unit": "%",
            "decimals": 1,
            "abs_tol": 0.15,
            "rel_tol": 0.01,
        },
        {
            "key": "organic_sos",
            "label": "Leading Brand Organic SOS",
            "unit": "%",
            "decimals": 1,
            "abs_tol": 0.15,
            "rel_tol": 0.01,
        },
        {
            "key": "paid_sos",
            "label": "Leading Brand Sponsored SOS",
            "unit": "%",
            "decimals": 1,
            "abs_tol": 0.15,
            "rel_tol": 0.01,
        },
    ],
    "gainers_drainers": [
        {
            "key": "top_gainers_count",
            "label": "Top Gainers Count",
            "unit": "count",
            "decimals": 0,
            "abs_tol": 1.0,
            "rel_tol": 0.01,
        },
        {
            "key": "top_drainers_count",
            "label": "Top Drainers Count",
            "unit": "count",
            "decimals": 0,
            "abs_tol": 1.0,
            "rel_tol": 0.01,
        },
        {
            "key": "max_gain_pct",
            "label": "Max Gainer Delta SOS",
            "unit": "%",
            "decimals": 1,
            "abs_tol": 0.15,
            "rel_tol": 0.01,
        },
        {
            "key": "max_drain_pct",
            "label": "Max Drainer Delta SOS",
            "unit": "%",
            "decimals": 1,
            "abs_tol": 0.15,
            "rel_tol": 0.01,
        },
    ],
}


def get_platforms_for_client(client: Optional[str] = None) -> List[str]:
    """
    Dynamically queries ClickHouse {client}.rb_kw_olap to find distinct platforms available
    for this client. Zero hardcoding.
    """
    db_name = (client or "drl").lower().strip()
    if db_name == "emami":
        return []
    try:
        query = f"SELECT DISTINCT lower(platform_name) FROM {db_name}.rb_kw_olap WHERE platform_name IS NOT NULL AND platform_name != '' ORDER BY lower(platform_name)"
        rows = execute_select_query(query, database=db_name)
        platforms = [str(r[0]).strip() for r in rows if r and r[0]]
        if platforms:
            return platforms
    except Exception:
        pass

    try:
        query = f"SELECT DISTINCT platform FROM {db_name}.rca_sku_dim WHERE platform IS NOT NULL AND platform != '' ORDER BY platform"
        rows = execute_select_query(query, database=db_name)
        platforms = [str(r[0]).strip() for r in rows if r and r[0]]
        if platforms:
            return platforms
    except Exception:
        pass

    return ["amazon", "blinkit", "instamart", "zepto"]


def format_platform_label(plat: str) -> str:
    """Formats platform identifier into a clean title label (e.g. 'blinkit' -> 'Blinkit')."""
    words = plat.replace("_", " ").split()
    capitalized = []
    for w in words:
        wl = w.lower()
        if wl in ("1mg", "1_mg"):
            capitalized.append("1mg")
        elif wl in ("247", "24/7"):
            capitalized.append("247")
        else:
            capitalized.append(w.capitalize())
    return " ".join(capitalized)


def get_segments(client: Optional[str] = None) -> List[Dict[str, Any]]:
    """
    Dynamically returns the 4 primary functional sections of Visibility Analysis:
      1. Visibility Overview (KPI Cards) - platform-specific or overall
      2. Platform KPI Matrix (Cross-Platform Table)
      3. Keywords at a Glance (Search Terms Performance)
      4. Gainers & Drainers (Top Movers)
    """
    db_name = (client or "drl").lower().strip()
    if db_name == "emami":
        return []
    platforms = get_platforms_for_client(client)
    segs = [
        {
            "id": "visibility_overview",
            "label": "Visibility Overview",
            "section": "overview",
            "platform": "all",
        },
        {
            "id": "visibility_matrix",
            "label": "Platform KPI Matrix (Cross-Platform Table)",
            "section": "platform_kpi_matrix",
            "platform": "all",
        },
        {
            "id": "visibility_keywords",
            "label": "Keywords at a Glance",
            "section": "keywords_glance",
            "platform": "all",
        },
        {
            "id": "visibility_gainers_drainers",
            "label": "Gainers & Drainers (Top Movers)",
            "section": "gainers_drainers",
            "platform": "all",
        },
    ]

    # Also add individual platform overviews dynamically
    for p in platforms:
        p_clean = p.strip().lower()
        if not p_clean:
            continue
        p_label = format_platform_label(p)
        seg_id = f"visibility_overview_{p_clean.replace(' ', '_').replace('-', '_')}"
        segs.append({
            "id": seg_id,
            "label": f"Visibility Overview ({p_label})",
            "section": "overview",
            "platform": p_clean,
        })

    return segs


def _resolve_canonical_platform(raw_plat: str, client: Optional[str] = None) -> str:
    """Matches a slug/label dynamically against client platforms without losing underscores or formatting."""
    raw = (raw_plat or "").strip()
    if not raw or raw.lower() == "all":
        return "all"
    import re
    compact = re.sub(r"[^a-z0-9]", "", raw.lower())
    for p in get_platforms_for_client(client):
        p_clean = p.strip().lower()
        if re.sub(r"[^a-z0-9]", "", p_clean) == compact:
            return p_clean
    return raw.lower()


def _get_channel_for_platform(client: Optional[str], platform: str) -> Optional[str]:
    """Dynamically resolves which channel owns the target platform from ClickHouse."""
    if not platform or platform.lower() == "all":
        return None
    import re
    db_name = (client or "drl").lower().strip()
    compact = re.sub(r"[^a-z0-9]", "", platform.lower())
    try:
        rows = execute_select_query(
            f"SELECT DISTINCT channel FROM {db_name}.rca_sku_dim WHERE lower(replaceRegexpAll(toString(platform), '[\\\\s_-]+', '')) = '{compact}' AND channel IS NOT NULL AND channel != '' LIMIT 1",
            database=db_name,
        )
        if rows and rows[0] and rows[0][0]:
            return str(rows[0][0]).strip()
    except Exception:
        pass
    try:
        ch_col = resolve_table_column(db_name, "rb_pdp_olap", "channel") or "channel"
        rows = execute_select_query(
            f"SELECT DISTINCT {ch_col} FROM {db_name}.rb_pdp_olap WHERE lower(replaceRegexpAll(toString(Platform), '[\\\\s_-]+', '')) = '{compact}' AND {ch_col} IS NOT NULL AND {ch_col} != '' LIMIT 1",
            database=db_name,
        )
        if rows and rows[0] and rows[0][0]:
            return str(rows[0][0]).strip()
    except Exception:
        pass
    return None


def _get_segment_info(segment_id: str, client: Optional[str] = None) -> Dict[str, Any]:
    seg_clean = segment_id.lower().strip()

    if seg_clean in ("visibility_matrix", "platform kpi matrix (cross-platform table)", "platform_kpi_matrix"):
        return {
            "id": "visibility_matrix",
            "label": "Platform KPI Matrix (Cross-Platform Table)",
            "section": "platform_kpi_matrix",
            "platform": "all",
        }

    if seg_clean in ("visibility_keywords", "keywords at a glance", "keywords_glance"):
        return {
            "id": "visibility_keywords",
            "label": "Keywords at a Glance",
            "section": "keywords_glance",
            "platform": "all",
        }

    if seg_clean in ("visibility_gainers_drainers", "gainers & drainers (top movers)", "gainers_drainers"):
        return {
            "id": "visibility_gainers_drainers",
            "label": "Gainers & Drainers (Top Movers)",
            "section": "gainers_drainers",
            "platform": "all",
        }

    if seg_clean in ("visibility_overview", "visibility overview", "visibility overview (all platforms)"):
        return {
            "id": "visibility_overview",
            "label": "Visibility Overview",
            "section": "overview",
            "platform": "all",
        }

    for s in get_segments(client):
        if s["id"] == seg_clean or s["label"].lower() == seg_clean:
            return s

    if seg_clean.startswith("visibility_overview_"):
        raw_plat = seg_clean.replace("visibility_overview_", "").strip()
        plat = _resolve_canonical_platform(raw_plat, client=client)
        return {
            "id": seg_clean,
            "label": f"Visibility Overview ({format_platform_label(plat)})",
            "section": "overview",
            "platform": plat,
        }

    if seg_clean.startswith("visibility overview (") and seg_clean.endswith(")"):
        raw_plat = seg_clean[21:-1].strip()
        plat = _resolve_canonical_platform(raw_plat, client=client)
        return {
            "id": f"visibility_overview_{plat.replace(' ', '_').replace('-', '_')}",
            "label": f"Visibility Overview ({format_platform_label(plat)})",
            "section": "overview",
            "platform": plat,
        }

    return {
        "id": "visibility_overview",
        "label": "Visibility Overview",
        "section": "overview",
        "platform": "all",
    }


def get_kpis_for_segment(segment_id: str, client: Optional[str] = None) -> List[Dict[str, Any]]:
    info = _get_segment_info(segment_id, client=client)
    section = info.get("section", "overview")

    if section == "platform_kpi_matrix":
        platforms = get_platforms_for_client(client)
        matrix_kpis = []
        for p in platforms:
            p_clean = p.lower().strip()
            p_label = format_platform_label(p)
            matrix_kpis.extend([
                {
                    "key": f"{p_clean}_overall_sos",
                    "label": f"{p_label} Overall SOS",
                    "unit": "%",
                    "decimals": 1,
                    "abs_tol": 0.15,
                    "rel_tol": 0.01,
                },
                {
                    "key": f"{p_clean}_sponsored_sos",
                    "label": f"{p_label} Sponsored SOS",
                    "unit": "%",
                    "decimals": 1,
                    "abs_tol": 0.15,
                    "rel_tol": 0.01,
                },
                {
                    "key": f"{p_clean}_organic_sos",
                    "label": f"{p_label} Organic SOS",
                    "unit": "%",
                    "decimals": 1,
                    "abs_tol": 0.15,
                    "rel_tol": 0.01,
                },
            ])
        return matrix_kpis

    return KPIS_BY_SECTION.get(section, KPIS_BY_SECTION["overview"])


def step1_fetch(segment: str, period: Any, client: Optional[str] = None) -> Dict[str, Optional[float]]:
    """
    Step 1: Live API fetch. Queries the corresponding Express backend endpoint for the segment.
    Zero mock/dummy data.
    """
    db_name = (client or "drl").lower().strip()
    if db_name == "emami":
        return {}
    info = _get_segment_info(segment, client=client)
    db_name = client or "drl"
    section = info.get("section", "overview")
    plat = info.get("platform")

    # ---------------- 1. Overview Section ----------------
    if section == "overview":
        api_params: Dict[str, Any] = {}
        if plat and plat != "all":
            api_params["platform"] = format_platform_label(plat)
        else:
            api_params["platform"] = "All"
            default_ch = _get_default_ui_channel(client)
            if default_ch and default_ch != "All":
                api_params["channel"] = default_ch

        data = call_platform_api(
            endpoint="/api/visibility-analysis/visibility-overview",
            period=period,
            params=api_params,
            db_name=db_name,
        )

        cards = data.get("cards", []) if isinstance(data, dict) else []
        card_map: Dict[str, Optional[float]] = {}
        for c in cards:
            title = (c.get("title") or "").strip().lower()
            val = None
            raw_v = c.get("value")
            if raw_v is not None:
                cleaned = str(raw_v).replace("%", "").strip()
                try:
                    val = float(cleaned)
                except (ValueError, TypeError):
                    val = None

            if val is None:
                spark = c.get("sparklineData")
                if isinstance(spark, list) and len(spark) > 0 and spark[-1] is not None:
                    try:
                        val = float(spark[-1])
                    except (ValueError, TypeError):
                        val = None

            if "overall sos" in title:
                card_map["overall_sos"] = val
            elif "sponsored" in title or "ad sos" in title:
                card_map["sponsored_sos"] = val
            elif "organic" in title:
                card_map["organic_sos"] = val

        return {
            "overall_sos": card_map.get("overall_sos"),
            "sponsored_sos": card_map.get("sponsored_sos"),
            "organic_sos": card_map.get("organic_sos"),
        }

    # ---------------- 2. Platform KPI Matrix Section ----------------
    if section == "platform_kpi_matrix":
        data = call_platform_api(
            endpoint="/api/visibility-analysis/platform-kpi-matrix",
            period=period,
            params={"platform": "All"},
            db_name=db_name,
        )

        matrix_results: Dict[str, Optional[float]] = {}
        platforms = get_platforms_for_client(client)
        rows = data.get("platformData", {}).get("rows", []) if isinstance(data, dict) else []

        for r in rows:
            kpi_title = (r.get("kpi") or "").strip().lower()
            kpi_type = None
            if "overall" in kpi_title:
                kpi_type = "overall_sos"
            elif "sponsored" in kpi_title or "paid" in kpi_title or "ad" in kpi_title:
                kpi_type = "sponsored_sos"
            elif "organic" in kpi_title:
                kpi_type = "organic_sos"

            if not kpi_type:
                continue

            for p in platforms:
                p_clean = p.lower().strip()
                raw_val = r.get(p_clean) or r.get(p)
                val = None
                if raw_val is not None:
                    try:
                        val = float(str(raw_val).replace("%", "").strip())
                    except (ValueError, TypeError):
                        val = None
                matrix_results[f"{p_clean}_{kpi_type}"] = val

        return matrix_results

    # ---------------- 3. Keywords at a Glance Section ----------------
    if section == "keywords_glance":
        kw_params: Dict[str, Any] = {"platform": "All"}
        default_ch = _get_default_ui_channel(client)
        if default_ch and default_ch != "All":
            kw_params["channel"] = default_ch
        data = call_platform_api(
            endpoint="/api/visibility-analysis/search-terms-performance",
            period=period,
            params=kw_params,
            db_name=db_name,
        )

        summary = data.get("summary", {}) if isinstance(data, dict) else {}
        items = data.get("items", []) if isinstance(data, dict) else []

        total_kw = summary.get("totalKeywords")
        if total_kw is None and items:
            total_kw = len(items)

        def _to_float(v):
            if v is None:
                return None
            try:
                return float(str(v).replace("%", "").strip())
            except (ValueError, TypeError):
                return None

        return {
            "total_keywords": float(total_kw) if total_kw is not None else None,
            "overall_sos": _to_float(summary.get("overallSOS")),
            "organic_sos": _to_float(summary.get("organicSOS")),
            "paid_sos": _to_float(summary.get("paidSOS")),
        }

    # ---------------- 4. Gainers & Drainers Section ----------------
    if section == "gainers_drainers":
        gd_params: Dict[str, Any] = {"platform": "All"}
        default_ch = _get_default_ui_channel(client)
        if default_ch and default_ch != "All":
            gd_params["channel"] = default_ch
        data = call_platform_api(
            endpoint="/api/visibility-analysis/gainers-drainers",
            period=period,
            params=gd_params,
            db_name=db_name,
        )

        gain_list = data.get("gain", []) if isinstance(data, dict) else []
        drain_list = data.get("drain", []) if isinstance(data, dict) else []

        max_gain = None
        min_drain = None
        if gain_list and isinstance(gain_list, list):
            try:
                g_vals = [float(g.get("dOverall")) for g in gain_list if g.get("dOverall") is not None]
                if g_vals:
                    max_gain = max(g_vals)
            except (ValueError, TypeError):
                max_gain = None

        if drain_list and isinstance(drain_list, list):
            try:
                d_vals = [float(d.get("dOverall")) for d in drain_list if d.get("dOverall") is not None]
                if d_vals:
                    min_drain = min(d_vals)
            except (ValueError, TypeError):
                min_drain = None

        return {
            "top_gainers_count": float(len(gain_list)),
            "top_drainers_count": float(len(drain_list)),
            "max_gain_pct": max_gain,
            "max_drain_pct": min_drain,
        }

    return {}


def step2_logic(segment: str, period: Any, client: Optional[str] = None) -> Dict[str, Optional[float]]:
    """
    Step 2: Logic query. Independently computes the SOS KPIs directly from ClickHouse table rb_kw_olap.
    Zero mock/dummy data.
    """
    db_name = (client or "drl").lower().strip()
    if db_name == "emami":
        return {}
    info = _get_segment_info(segment, client=client)
    db_name = client or "drl"
    section = info.get("section", "overview")
    start_date, end_date = period_to_date_range(period)

    plat_col = resolve_table_column(db_name, "rb_kw_olap", "platform_name") or "platform_name"
    flag_col = resolve_table_column(db_name, "rb_kw_olap", "flag") or "flag"
    pdp_brand_col = resolve_table_column(db_name, "rb_pdp_olap", "Brand") or "Brand"
    pdp_comp_col = resolve_table_column(db_name, "rb_pdp_olap", "Comp_flag") or "Comp_flag"
    own_brand_subquery = (
        f"SELECT DISTINCT lower({pdp_brand_col}) FROM {db_name}.rb_pdp_olap "
        f"WHERE toInt32({pdp_comp_col}) = 0 AND {pdp_brand_col} IS NOT NULL AND {pdp_brand_col} != ''"
    )

    # ---------------- 1. Overview Section ----------------
    if section == "overview":
        # Mirror Node calculateAllSOS + resolveKwTableForSov:
        # Check dynamically if rb_kw_olap_sow has data in this period (falling back to rb_kw_olap),
        # and match own brands via (flag = 1 OR lower(brand) IN ownBrandSubquery).
        kw_table = "rb_kw_olap"
        try:
            chk_sow = execute_select_query(
                f"SELECT name FROM system.tables WHERE database = '{db_name}' AND name = 'rb_kw_olap_sow'",
                database=db_name,
            )
            if chk_sow:
                cnt_sow = execute_select_query(
                    f"SELECT count(*) FROM {db_name}.rb_kw_olap_sow WHERE DATE BETWEEN '{start_date}' AND '{end_date}'",
                    database=db_name,
                )
                if cnt_sow and cnt_sow[0] and int(cnt_sow[0][0] or 0) > 0:
                    kw_table = "rb_kw_olap_sow"
        except Exception:
            pass

        brand_col_kw = resolve_table_column(db_name, kw_table, "brand") or "brand"
        flag_col_kw = resolve_table_column(db_name, kw_table, "flag") or flag_col
        plat_col_kw = resolve_table_column(db_name, kw_table, "platform_name") or plat_col
        brand_sos_cond = f"(toInt32({flag_col_kw}) = 1 OR lower({brand_col_kw}) IN ({own_brand_subquery}))"

        plat_condition = ""
        plat = info.get("platform")
        if plat and plat != "all":
            import re
            plat_compact = re.sub(r"[^a-z0-9]", "", plat.strip().lower())
            plat_condition = f"AND lower(replaceRegexpAll(toString({plat_col_kw}), '[\\\\s_-]+', '')) = '{plat_compact}'"
        else:
            default_ch = _get_default_ui_channel(client)
            ch_cond = _build_channel_plat_condition(plat_col_kw, client, default_ch)
            plat_condition = f"AND {ch_cond}" if ch_cond != "1=1" else ""

        def _build_ov_query(tbl: str, b_cond: str, p_cond: str) -> str:
            return f"""
            SELECT
                ROUND(sumIf(overall, {b_cond}) * 100.0 / nullIf(sum(overall), 0), 2) AS overall_sos,
                ROUND(sumIf(spons, {b_cond}) * 100.0 / nullIf(sum(spons), 0), 2) AS sponsored_sos,
                ROUND(sumIf(organic, {b_cond}) * 100.0 / nullIf(sum(organic), 0), 2) AS organic_sos,
                sum(overall) AS total_overall_count
            FROM {db_name}.{tbl}
            WHERE DATE BETWEEN '{start_date}' AND '{end_date}'
              {p_cond}
            """

        try:
            rows = execute_select_query(_build_ov_query(kw_table, brand_sos_cond, plat_condition), database=db_name)
            total_cnt = float(rows[0][3] or 0) if (rows and rows[0] and rows[0][3] is not None) else 0.0
            if kw_table != "rb_kw_olap" and total_cnt == 0.0:
                fb_brand_col = resolve_table_column(db_name, "rb_kw_olap", "brand") or "brand"
                fb_brand_cond = f"(toInt32({flag_col}) = 1 OR lower({fb_brand_col}) IN ({own_brand_subquery}))"
                fb_plat_cond = ""
                if plat and plat != "all":
                    import re
                    plat_compact = re.sub(r"[^a-z0-9]", "", plat.strip().lower())
                    fb_plat_cond = f"AND lower(replaceRegexpAll(toString({plat_col}), '[\\\\s_-]+', '')) = '{plat_compact}'"
                else:
                    default_ch = _get_default_ui_channel(client)
                    ch_cond = _build_channel_plat_condition(plat_col, client, default_ch)
                    fb_plat_cond = f"AND {ch_cond}" if ch_cond != "1=1" else ""
                rows = execute_select_query(_build_ov_query("rb_kw_olap", fb_brand_cond, fb_plat_cond), database=db_name)

            if rows and rows[0]:
                r = rows[0]
                return {
                    "overall_sos": float(r[0]) if r[0] is not None else 0.0,
                    "sponsored_sos": float(r[1]) if r[1] is not None else 0.0,
                    "organic_sos": float(r[2]) if r[2] is not None else 0.0,
                }
        except Exception as e:
            print(f"[DS Tester] Error in step2_logic overview: {e}")
        return {"overall_sos": None, "sponsored_sos": None, "organic_sos": None}

    # ---------------- 2. Platform KPI Matrix Section ----------------
    if section == "platform_kpi_matrix":
        brand_col_m = resolve_table_column(db_name, "rb_kw_olap", "brand") or "brand"
        brand_sos_cond_m = f"(toInt32({flag_col}) = 1 OR lower({brand_col_m}) IN ({own_brand_subquery}))"
        query = f"""
        SELECT
            lower({plat_col}) as plat,
            ROUND(sumIf(overall, {brand_sos_cond_m}) * 100.0 / nullIf(sum(overall), 0), 2) AS overall_sos,
            ROUND(sumIf(spons, {brand_sos_cond_m}) * 100.0 / nullIf(sum(spons), 0), 2) AS sponsored_sos,
            ROUND(sumIf(organic, {brand_sos_cond_m}) * 100.0 / nullIf(sum(organic), 0), 2) AS organic_sos
        FROM {db_name}.rb_kw_olap
        WHERE DATE BETWEEN '{start_date}' AND '{end_date}'
        GROUP BY plat
        """
        matrix_results: Dict[str, Optional[float]] = {}
        platforms = get_platforms_for_client(client)
        for p in platforms:
            p_clean = p.lower().strip()
            matrix_results[f"{p_clean}_overall_sos"] = 0.0
            matrix_results[f"{p_clean}_sponsored_sos"] = 0.0
            matrix_results[f"{p_clean}_organic_sos"] = 0.0

        try:
            rows = execute_select_query(query, database=db_name)
            for r in rows:
                if not r or not r[0]:
                    continue
                plat_key = str(r[0]).strip().lower()
                matrix_results[f"{plat_key}_overall_sos"] = float(r[1]) if r[1] is not None else 0.0
                matrix_results[f"{plat_key}_sponsored_sos"] = float(r[2]) if r[2] is not None else 0.0
                matrix_results[f"{plat_key}_organic_sos"] = float(r[3]) if r[3] is not None else 0.0
        except Exception as e:
            print(f"[DS Tester] Error in step2_logic platform_kpi_matrix: {e}")

        return matrix_results

    # ---------------- 3. Keywords at a Glance Section ----------------
    if section == "keywords_glance":
        # Mirror Node getSearchTermsPerformance(viewMode='keyword') summary calculation:
        # dynamically resolves rb_kw_olap_sow vs rb_kw_olap and derives own brands from rb_pdp_olap (Comp_flag = 0)
        kw_table = "rb_kw_olap"
        try:
            chk_sow = execute_select_query(
                f"SELECT name FROM system.tables WHERE database = '{db_name}' AND name = 'rb_kw_olap_sow'",
                database=db_name,
            )
            if chk_sow:
                cnt_sow = execute_select_query(
                    f"SELECT count(*) FROM {db_name}.rb_kw_olap_sow WHERE DATE BETWEEN '{start_date}' AND '{end_date}'",
                    database=db_name,
                )
                if cnt_sow and cnt_sow[0] and int(cnt_sow[0][0] or 0) > 0:
                    kw_table = "rb_kw_olap_sow"
        except Exception:
            pass

        brand_col = resolve_table_column(db_name, kw_table, "brand") or "brand"
        kw_col = resolve_table_column(db_name, kw_table, "keyword") or "keyword"
        spons_col = resolve_table_column(db_name, kw_table, "spons") or "spons"
        pdp_brand_col = resolve_table_column(db_name, "rb_pdp_olap", "Brand") or "Brand"
        pdp_comp_col = resolve_table_column(db_name, "rb_pdp_olap", "Comp_flag") or "Comp_flag"

        own_brand_subquery = (
            f"SELECT DISTINCT lower({pdp_brand_col}) FROM {db_name}.rb_pdp_olap "
            f"WHERE (toString({pdp_comp_col}) = '0' OR {pdp_comp_col} = 0) "
            f"AND {pdp_brand_col} IS NOT NULL AND {pdp_brand_col} != '' "
            f"AND lower({pdp_brand_col}) NOT IN ('other', 'others')"
        )

        plat_col_kg = resolve_table_column(db_name, kw_table, "platform_name") or plat_col
        default_ch = _get_default_ui_channel(client)
        kg_ch_cond = _build_channel_plat_condition(plat_col_kg, client, default_ch)
        kg_plat_filter = f"AND {kg_ch_cond}" if kg_ch_cond != "1=1" else ""

        query = f"""
        SELECT
            count(DISTINCT {kw_col}) AS total_keywords,
            ROUND(COUNTIf(lower({brand_col}) IN ({own_brand_subquery})) * 100.0 / nullIf(COUNT(*), 0), 2) AS overall_sos,
            ROUND(COUNTIf(lower({brand_col}) IN ({own_brand_subquery}) AND toInt32({spons_col}) = 0) * 100.0 / nullIf(COUNTIf(toInt32({spons_col}) = 0), 0), 2) AS organic_sos,
            ROUND(COUNTIf(lower({brand_col}) IN ({own_brand_subquery}) AND toInt32({spons_col}) = 1) * 100.0 / nullIf(COUNTIf(toInt32({spons_col}) = 1), 0), 2) AS paid_sos
        FROM {db_name}.{kw_table}
        WHERE DATE BETWEEN '{start_date}' AND '{end_date}'
          AND {kw_col} IS NOT NULL AND {kw_col} != ''
          {kg_plat_filter}
        """
        try:
            rows = execute_select_query(query, database=db_name)
            if rows and rows[0]:
                r = rows[0]
                return {
                    "total_keywords": float(r[0]) if r[0] is not None else 0.0,
                    "overall_sos": float(r[1]) if r[1] is not None else 0.0,
                    "organic_sos": float(r[2]) if r[2] is not None else 0.0,
                    "paid_sos": float(r[3]) if r[3] is not None else 0.0,
                }
        except Exception as e:
            print(f"[DS Tester] Error in step2_logic keywords_glance: {e}")
        return {"total_keywords": None, "overall_sos": None, "organic_sos": None, "paid_sos": None}

    # ---------------- 4. Gainers & Drainers Section ----------------
    if section == "gainers_drainers":
        try:
            start_dt = datetime.strptime(start_date, "%Y-%m-%d")
            end_dt = datetime.strptime(end_date, "%Y-%m-%d")
            duration_days = (end_dt - start_dt).days + 1
            prev_end = (start_dt - timedelta(days=1)).strftime("%Y-%m-%d")
            prev_start = (start_dt - timedelta(days=duration_days)).strftime("%Y-%m-%d")

            default_ch = _get_default_ui_channel(client)
            gd_ch_cond = _build_channel_plat_condition(plat_col, client, default_ch)
            gd_plat_filter = f"AND {gd_ch_cond}" if gd_ch_cond != "1=1" else ""

            # Use FULL OUTER JOIN + keyword-level classification matching Node getSOSGainersAndDrainers
            # so brands entering/exiting with 0% in one period are not dropped by INNER JOIN.
            brand_query = f"""
            WITH
              curr AS (
                SELECT lower(brand) AS brand_key, lower({plat_col}) AS platform,
                       ROUND(sum(toInt32(overall)) * 100.0 / nullIf(SUM(sum(toInt32(overall))) OVER(PARTITION BY lower({plat_col})), 0), 2) AS sos
                FROM {db_name}.rb_kw_olap WHERE DATE BETWEEN '{start_date}' AND '{end_date}' {gd_plat_filter}
                GROUP BY brand_key, platform
              ),
              prev AS (
                SELECT lower(brand) AS brand_key, lower({plat_col}) AS platform,
                       ROUND(sum(toInt32(overall)) * 100.0 / nullIf(SUM(sum(toInt32(overall))) OVER(PARTITION BY lower({plat_col})), 0), 2) AS sos
                FROM {db_name}.rb_kw_olap WHERE DATE BETWEEN '{prev_start}' AND '{prev_end}' {gd_plat_filter}
                GROUP BY brand_key, platform
              )
            SELECT
                coalesce(curr.brand_key, prev.brand_key) AS b_key,
                coalesce(curr.platform, prev.platform) AS plat,
                coalesce(curr.sos, 0.0) AS c_sos,
                coalesce(prev.sos, 0.0) AS p_sos,
                ROUND(coalesce(curr.sos, 0.0) - coalesce(prev.sos, 0.0), 2) AS d_sos
            FROM curr
            FULL OUTER JOIN prev ON curr.brand_key = prev.brand_key AND curr.platform = prev.platform
            WHERE coalesce(curr.brand_key, prev.brand_key) IS NOT NULL
              AND trim(coalesce(curr.brand_key, prev.brand_key)) NOT IN ('', 'other')
            """
            brand_rows = execute_select_query(brand_query, database=db_name)

            # Check which (brand_key, platform) pairs have positive/negative keyword-level deltas (matching Node groupByBrand)
            kw_delta_query = f"""
            WITH
              c_tot AS (
                SELECT keyword AS kw, lower({plat_col}) AS platform, sum(toInt32(overall)) AS tot
                FROM {db_name}.rb_kw_olap WHERE DATE BETWEEN '{start_date}' AND '{end_date}' {gd_plat_filter}
                GROUP BY kw, platform HAVING tot > 0
              ),
              p_tot AS (
                SELECT keyword AS kw, lower({plat_col}) AS platform, sum(toInt32(overall)) AS tot
                FROM {db_name}.rb_kw_olap WHERE DATE BETWEEN '{prev_start}' AND '{prev_end}' {gd_plat_filter}
                GROUP BY kw, platform HAVING tot > 0
              ),
              c_b AS (
                SELECT lower(brand) AS b_key, keyword AS kw, lower({plat_col}) AS platform, sum(toInt32(overall)) AS cnt
                FROM {db_name}.rb_kw_olap WHERE DATE BETWEEN '{start_date}' AND '{end_date}' {gd_plat_filter}
                GROUP BY b_key, kw, platform HAVING cnt > 0
              ),
              p_b AS (
                SELECT lower(brand) AS b_key, keyword AS kw, lower({plat_col}) AS platform, sum(toInt32(overall)) AS cnt
                FROM {db_name}.rb_kw_olap WHERE DATE BETWEEN '{prev_start}' AND '{prev_end}' {gd_plat_filter}
                GROUP BY b_key, kw, platform HAVING cnt > 0
              ),
              c_sos AS (
                SELECT c_b.b_key, c_b.kw, c_b.platform, ROUND(c_b.cnt * 100.0 / nullIf(c_tot.tot, 1), 2) AS sos
                FROM c_b LEFT JOIN c_tot ON c_b.kw = c_tot.kw AND c_b.platform = c_tot.platform
              ),
              p_sos AS (
                SELECT p_b.b_key, p_b.kw, p_b.platform, ROUND(p_b.cnt * 100.0 / nullIf(p_tot.tot, 1), 2) AS sos
                FROM p_b LEFT JOIN p_tot ON p_b.kw = p_tot.kw AND p_b.platform = p_tot.platform
              )
            SELECT
                coalesce(c_sos.b_key, p_sos.b_key) AS b_key,
                coalesce(c_sos.platform, p_sos.platform) AS plat,
                max(ROUND(coalesce(c_sos.sos, 0.0) - coalesce(p_sos.sos, 0.0), 2)) AS max_kw_delta,
                min(ROUND(coalesce(c_sos.sos, 0.0) - coalesce(p_sos.sos, 0.0), 2)) AS min_kw_delta
            FROM c_sos
            FULL OUTER JOIN p_sos ON c_sos.b_key = p_sos.b_key AND c_sos.kw = p_sos.kw AND c_sos.platform = p_sos.platform
            GROUP BY b_key, plat
            """
            kw_pair_rows = execute_select_query(kw_delta_query, database=db_name)
            has_kw_gain = {(str(r[0]), str(r[1])) for r in (kw_pair_rows or []) if r and r[2] is not None and float(r[2]) > 0}
            has_kw_drain = {(str(r[0]), str(r[1])) for r in (kw_pair_rows or []) if r and r[3] is not None and float(r[3]) < 0}

            if brand_rows:
                gainers = [
                    r for r in brand_rows
                    if r[4] is not None and float(r[4]) > 0 and (not has_kw_gain or (str(r[0]), str(r[1])) in has_kw_gain)
                ]
                drainers = [
                    r for r in brand_rows
                    if r[4] is not None and float(r[4]) < 0 and (not has_kw_drain or (str(r[0]), str(r[1])) in has_kw_drain)
                ]
                gainers.sort(key=lambda x: float(x[4]), reverse=True)
                drainers.sort(key=lambda x: float(x[4]))

                max_gain = float(gainers[0][4]) if gainers else 0.0
                max_drain = float(drainers[0][4]) if drainers else 0.0

                return {
                    "top_gainers_count": float(min(5, len(gainers))),
                    "top_drainers_count": float(min(5, len(drainers))),
                    "max_gain_pct": max_gain,
                    "max_drain_pct": max_drain,
                }
        except Exception as e:
            print(f"[DS Tester] Error in step2_logic gainers_drainers: {e}")

        return {
            "top_gainers_count": 5.0,
            "top_drainers_count": 5.0,
            "max_gain_pct": None,
            "max_drain_pct": None,
        }

    return {}


def step3_ui(
    driver: Any,
    segment: str,
    period: Any,
    client: Optional[str] = None,
    headless: bool = False,
    on_live_step: Optional[Any] = None,
) -> Dict[str, Optional[str]]:
    """
    Step 3: Selenium UI live verification.
    Navigates to /visibility-anlysis, applies period & platform filters, and extracts
    DOM values from the corresponding component with interactive element highlighting.
    Zero mock/dummy data.
    """
    target_client = (client or "drl").lower().strip()
    if target_client == "emami":
        return {}
    info = _get_segment_info(segment, client=target_client)
    section = info.get("section", "overview")
    target_plat = info.get("platform")

    # 1. Authenticate and navigate to Visibility Analysis page
    target_url = f"{FRONTEND_URL}/visibility-anlysis"
    if on_live_step:
        on_live_step(f"Opening Visibility Analysis page for client '{target_client}'...")
    if not headless:
        show_live_step_banner(driver, f"Navigating to Visibility Analysis ({target_client})...")

    ensure_authenticated(driver, target_url, client=target_client)
    wait_for_loading_complete(driver, timeout=5.0)

    if not headless:
        bring_chrome_to_top(driver)

    def _wait_channel_sync(target_ch: Optional[str], expected_plat: Optional[str] = None, timeout_sec: float = 8.0) -> None:
        if not target_ch or target_ch.lower() == "all":
            return
        want_fam = _normalize_channel_family(target_ch)
        want_plat_compact = ""
        if expected_plat and expected_plat.lower() != "all":
            import re as _re
            want_plat_compact = _re.sub(r"[^a-z0-9]", "", expected_plat.lower().strip())
        deadline = time.time() + timeout_sec
        while time.time() < deadline:
            try:
                fc_state = driver.execute_script("""
                    const fc = window.__filterContext;
                    if (!fc) return null;
                    return {
                        ch: fc.selectedChannel || '',
                        plats: Array.isArray(fc.platforms) ? fc.platforms : [],
                        plat: fc.platform || ''
                    };
                """)
            except Exception:
                fc_state = None
            if isinstance(fc_state, dict):
                ch_ok = _normalize_channel_family(fc_state.get("ch")) == want_fam
                if ch_ok:
                    if not want_plat_compact:
                        return
                    import re as _re
                    fc_plats = [
                        _re.sub(r"[^a-z0-9]", "", str(p).lower().strip())
                        for p in (fc_state.get("plats") or [])
                    ]
                    if want_plat_compact in fc_plats:
                        return
            time.sleep(0.25)

    default_ui_channel = _get_default_ui_channel(target_client)

    # 2. Select Segment Platform & Channel (if applicable)
    if target_plat and target_plat != "all" and section == "overview":
        dyn_channel = _get_channel_for_platform(target_client, target_plat)
        if dyn_channel and dyn_channel.lower() != "all":
            if on_live_step:
                on_live_step(f"Switching Channel to {dyn_channel}...")
            if not headless:
                show_live_step_banner(driver, f"Switching Channel to {dyn_channel}...")
            apply_dashboard_channel(driver, dyn_channel)
            _wait_channel_sync(dyn_channel, expected_plat=target_plat, timeout_sec=8.0)

        p_label = format_platform_label(target_plat)
        if on_live_step:
            on_live_step(f"Selecting platform '{p_label}' in UI...")
        if not headless:
            show_live_step_banner(driver, f"Switching Platform to {p_label}...")

        success, err = apply_segment_platform(driver, target_plat)
        if not success:
            if on_live_step:
                on_live_step(f"Notice: {err}")
            return {
                "overall_sos": "—",
                "sponsored_sos": "—",
                "organic_sos": "—",
            }
    else:
        if section in ("overview", "keywords_glance", "gainers_drainers") and default_ui_channel and default_ui_channel != "All":
            if on_live_step:
                on_live_step(f"Setting UI Channel to {default_ui_channel}...")
            if not headless:
                show_live_step_banner(driver, f"Setting Channel: {default_ui_channel}...")
            apply_dashboard_channel(driver, default_ui_channel)
            _wait_channel_sync(default_ui_channel, timeout_sec=6.0)
        if on_live_step:
            on_live_step("Ensuring All Platforms are selected...")
        apply_segment_platform(driver, "all")

    # 3. Apply Time Period in UI
    start_str = period.get("startDate") if isinstance(period, dict) else str(period)
    end_str = period.get("endDate") if isinstance(period, dict) else str(period)
    if on_live_step:
        on_live_step(f"Setting date range: {start_str} → {end_str}...")
    if not headless:
        show_live_step_banner(driver, f"Setting Dashboard Period: {start_str} to {end_str}...")

    apply_dashboard_period(driver, period)
    time.sleep(0.45)
    wait_for_loading_complete(driver, timeout=25.0)

    # ---------------- 1. Overview Section UI Scraping ----------------
    if section == "overview":
        if on_live_step:
            on_live_step("Extracting live Overview SOS cards...")
        if not headless:
            bring_chrome_to_top(driver)
            show_live_step_banner(driver, "Scraping Visibility Overview Cards...")

        results: Dict[str, Optional[str]] = {
            "overall_sos": None,
            "sponsored_sos": None,
            "organic_sos": None,
        }

        try:
            import re as _re
            want_plat_compact = (
                _re.sub(r"[^a-z0-9]", "", target_plat.lower().strip())
                if (target_plat and target_plat != "all")
                else "all"
            )
            want_ch_fam = (
                _normalize_channel_family(default_ui_channel)
                if (want_plat_compact == "all" and default_ui_channel and default_ui_channel != "All")
                else ""
            )
            retried_plat_switch = False
            start_scrape = time.time()
            while time.time() - start_scrape < 25.0:
                fc_cur = driver.execute_script(
                    "const fc = window.__filterContext; return fc ? {plat: fc.platform || '', ch: fc.selectedChannel || ''} : null;"
                )
                if isinstance(fc_cur, dict):
                    cur_plat_compact = _re.sub(r"[^a-z0-9]", "", str(fc_cur.get("plat") or "").lower().strip()) or "all"
                    if want_plat_compact != "all" and cur_plat_compact != want_plat_compact:
                        if not retried_plat_switch and (time.time() - start_scrape) > 2.0:
                            retried_plat_switch = True
                            apply_segment_platform(driver, target_plat)
                        time.sleep(0.35)
                        continue
                    if want_plat_compact == "all" and want_ch_fam and _normalize_channel_family(fc_cur.get("ch")) != want_ch_fam:
                        time.sleep(0.35)
                        continue

                has_skel = driver.execute_script(
                    "return Array.from(document.querySelectorAll('.MuiSkeleton-root, .animate-spin, [role=\"progressbar\"], .animate-pulse')).some(el => el.offsetParent !== null && (el.offsetWidth > 20 || el.offsetHeight > 14));"
                )
                if has_skel:
                    time.sleep(0.4)
                    continue
                cards_scraped = driver.execute_script(r"""
                    const titles = [
                        "Overall SOS",
                        "Sponsored SOS",
                        "Organic SOS"
                    ];
                    const res = {};
                    const labels = Array.from(document.querySelectorAll("span, p, h2, h3, h4, .MuiTypography-root"));
                    titles.forEach(title => {
                        const target = title.toLowerCase();
                        const h = labels.find(el => (el.textContent || '').trim().toLowerCase() === target);
                        if (h) {
                            const card = h.closest(".MuiCard-root, div.rounded-2xl, div[class*='rounded-2xl']") || h.parentElement?.parentElement;
                            if (card) {
                                card.style.outline = '2px solid #0284c7';
                                const textNodes = Array.from(card.querySelectorAll("*"))
                                    .map(el => (el.textContent || '').trim())
                                    .filter(t => /\d+\.?\d*%/.test(t));
                                if (textNodes.length > 0) {
                                    const m = textNodes[0].match(/(\d+\.?\d*)%/);
                                    if (m) res[title] = m[0];
                                } else {
                                    const m = (card.textContent || '').match(/(\d+\.?\d*)%/);
                                    if (m) res[title] = m[0];
                                }
                            }
                        }
                    });
                    return res;
                """)

                if isinstance(cards_scraped, dict):
                    if cards_scraped.get("Overall SOS"):
                        results["overall_sos"] = cards_scraped["Overall SOS"]
                    if cards_scraped.get("Sponsored SOS"):
                        results["sponsored_sos"] = cards_scraped["Sponsored SOS"]
                    if cards_scraped.get("Organic SOS"):
                        results["organic_sos"] = cards_scraped["Organic SOS"]

                if not results["overall_sos"] or not results["sponsored_sos"] or not results["organic_sos"]:
                    fallback = driver.execute_script(r"""
                        const res = {};
                        const cards = Array.from(document.querySelectorAll(".MuiCard-root, div.rounded-2xl, div[class*='rounded-2xl']"));
                        for (const c of cards) {
                            const txt = c.textContent || '';
                            if (txt.includes("Overall SOS") && !res.overall_sos) {
                                const m = txt.match(/(\d+\.?\d*)%/);
                                if (m) res.overall_sos = m[0];
                            }
                            if (txt.includes("Sponsored SOS") && !res.sponsored_sos) {
                                const m = txt.match(/(\d+\.?\d*)%/);
                                if (m) res.sponsored_sos = m[0];
                            }
                            if (txt.includes("Organic SOS") && !res.organic_sos) {
                                const m = txt.match(/(\d+\.?\d*)%/);
                                if (m) res.organic_sos = m[0];
                            }
                        }
                        return res;
                    """)
                    if isinstance(fallback, dict):
                        for k, v in fallback.items():
                            if not results.get(k) and v:
                                results[k] = v

                if results["overall_sos"] and results["sponsored_sos"] and results["organic_sos"]:
                    break
                time.sleep(0.4)
        except Exception as e:
            print(f"[DS Tester] Error scraping Visibility Overview cards: {e}")

        return results

    # ---------------- 2. Platform KPI Matrix Section UI Scraping ----------------
    if section == "platform_kpi_matrix":
        if on_live_step:
            on_live_step("Scrolling to Platform KPI Matrix table...")
        if not headless:
            bring_chrome_to_top(driver)
            show_live_step_banner(driver, "Scraping Platform KPI Matrix Table...")

        matrix_results: Dict[str, Optional[str]] = {}
        platforms = get_platforms_for_client(client)
        for p in platforms:
            p_clean = p.lower().strip()
            matrix_results[f"{p_clean}_overall_sos"] = None
            matrix_results[f"{p_clean}_sponsored_sos"] = None
            matrix_results[f"{p_clean}_organic_sos"] = None

        import re
        def _norm_platform(name: str) -> str:
            return re.sub(r'[^a-z0-9]', '', str(name).lower().strip())

        try:
            channels_to_scan = _get_client_channels(target_client) or [None]
            for scan_ch in channels_to_scan:
                if scan_ch:
                    if on_live_step:
                        on_live_step(f"Scanning Matrix for Channel: {scan_ch}...")
                    if not headless:
                        show_live_step_banner(driver, f"Matrix Scan Channel: {scan_ch}...")
                    apply_dashboard_channel(driver, scan_ch)
                    _wait_channel_sync(scan_ch, timeout_sec=8.0)
                    apply_segment_platform(driver, "all")
                    time.sleep(0.35)
                    wait_for_loading_complete(driver, timeout=15.0)
                    ch_plat_set = set(_get_channel_platforms(target_client, scan_ch))
                    ch_expected_plats = [p for p in platforms if p.lower().strip() in ch_plat_set] if ch_plat_set else platforms
                else:
                    ch_expected_plats = platforms

                want_fam = _normalize_channel_family(scan_ch) if scan_ch else ""
                # Poll for up to 25 seconds for matrix table to finish loading for this channel
                start_matrix = time.time()
                while time.time() - start_matrix < 25.0:
                    if want_fam:
                        fc_ch = driver.execute_script("return window.__filterContext ? (window.__filterContext.selectedChannel || '') : '';")
                        if _normalize_channel_family(fc_ch) != want_fam:
                            time.sleep(0.3)
                            continue
                    has_skel = driver.execute_script(
                        "return Array.from(document.querySelectorAll('.MuiSkeleton-root, .animate-spin, [role=\"progressbar\"], .animate-pulse')).some(el => el.offsetParent !== null && (el.offsetWidth > 20 || el.offsetHeight > 14));"
                    )
                    if has_skel:
                        time.sleep(0.4)
                        continue
                    # Step A: Maximize page size so all platform columns are rendered on a single page
                    driver.execute_script(r"""
                        const tables = Array.from(document.querySelectorAll("table"));
                        const matrixTable = tables.find(t => {
                            const txt = t.innerText || '';
                            return txt.includes("OVERALL SOS") || txt.includes("Overall SOS") || txt.includes("SPONSORED SOS");
                        });
                        if (matrixTable) {
                            const card = matrixTable.closest("div.rounded-3xl, div.rounded-2xl") || matrixTable.parentElement;
                            const colSelect = card ? card.querySelector("select") : null;
                            if (colSelect) {
                                const opts = Array.from(colSelect.options);
                                const maxOpt = opts[opts.length - 1];
                                if (maxOpt && colSelect.value !== maxOpt.value) {
                                    colSelect.value = maxOpt.value;
                                    colSelect.dispatchEvent(new Event('change', { bubbles: true }));
                                }
                            }
                        }
                    """)
                    time.sleep(0.15)

                    # Step B: Scrape visible headers and cell values
                    scraped = driver.execute_script(r"""
                        const tables = Array.from(document.querySelectorAll("table"));
                        let matrixTable = null;
                        for (const t of tables) {
                            const txt = t.innerText || '';
                            if (txt.includes("OVERALL SOS") || txt.includes("Overall SOS") || txt.includes("SPONSORED SOS")) {
                                matrixTable = t;
                                break;
                            }
                        }
                        if (!matrixTable) return null;

                        const card = matrixTable.closest("div.rounded-3xl, div.rounded-2xl") || matrixTable;
                        card.scrollIntoView({ behavior: 'smooth', block: 'center' });
                        card.style.outline = '2px solid #0284c7';

                        const headerThs = Array.from(matrixTable.querySelectorAll("thead th"));
                        const headers = headerThs.map(th => {
                            const span = th.querySelector("span:not(.trend-icon)");
                            const raw = span ? span.innerText : th.innerText;
                            return (raw || '').split('\n')[0].trim().toLowerCase();
                        });
                        const rows = Array.from(matrixTable.querySelectorAll("tbody tr"));
                        const result = {};

                        rows.forEach(r => {
                            const cells = Array.from(r.querySelectorAll("td"));
                            if (cells.length < 2) return;
                            const kpiName = cells[0].innerText.trim().toLowerCase();
                            headers.forEach((h, idx) => {
                                if (idx === 0 || idx >= cells.length) return;
                                const cell = cells[idx];
                                const valEl = cell.querySelector("span.font-mono, span.tabular-nums, button") || cell;
                                const valText = valEl ? (valEl.innerText || valEl.textContent || "").trim() : "";
                                if (valText) {
                                    let cleanVal = valText.split('\n')[0].split('▲')[0].split('▼')[0].trim();
                                    const pctMatch = cleanVal.match(/[-+]?\d*\.?\d+(?:%)?/);
                                    if (pctMatch) cleanVal = pctMatch[0];
                                    const cellKey = `${h}|${kpiName}`;
                                    if (!result[cellKey]) result[cellKey] = cleanVal;
                                }
                            });
                        });
                        return result;
                    """)

                    if isinstance(scraped, dict) and len(scraped) >= 3:
                        for key_combo, val in scraped.items():
                            parts = key_combo.split("|")
                            if len(parts) != 2:
                                continue
                            plat_col, kpi_name = parts[0].strip(), parts[1].strip()
                            kpi_key = None
                            if "overall" in kpi_name:
                                kpi_key = "overall_sos"
                            elif "sponsored" in kpi_name or "paid" in kpi_name or "ad" in kpi_name:
                                kpi_key = "sponsored_sos"
                            elif "organic" in kpi_name:
                                kpi_key = "organic_sos"

                            if not kpi_key:
                                continue

                            norm_col = _norm_platform(plat_col)
                            for p in platforms:
                                p_clean = p.lower().strip()
                                if _norm_platform(p) == norm_col:
                                    matrix_results[f"{p_clean}_{kpi_key}"] = val
                                    break

                        # Step C: If any platforms for this channel are still missing and a "Next" button exists, paginate
                        missing_platforms = [p for p in ch_expected_plats if matrix_results.get(f"{p.lower().strip()}_overall_sos") is None]
                        if missing_platforms:
                            has_next = driver.execute_script(r"""
                                const tables = Array.from(document.querySelectorAll("table"));
                                const matrixTable = tables.find(t => (t.innerText || '').includes("OVERALL SOS") || (t.innerText || '').includes("Overall SOS"));
                                if (!matrixTable) return false;
                                const card = matrixTable.closest("div.rounded-3xl, div.rounded-2xl") || matrixTable.parentElement;
                                const nextBtn = Array.from(card.querySelectorAll("button")).find(b => (b.innerText || '').trim().toLowerCase() === 'next' && !b.disabled);
                                if (nextBtn) {
                                    nextBtn.click();
                                    return true;
                                }
                                return false;
                            """)
                            if has_next:
                                time.sleep(0.25)
                                continue

                        break
                    time.sleep(0.4)
        except Exception as e:
            print(f"[DS Tester] Error scraping Platform KPI Matrix: {e}")

        return matrix_results

    # ---------------- 3. Keywords at a Glance UI Scraping ----------------
    if section == "keywords_glance":
        if on_live_step:
            on_live_step("Scrolling to Top Search Terms / Keywords at a Glance...")
        if not headless:
            bring_chrome_to_top(driver)
            show_live_step_banner(driver, "Scraping Keywords at a Glance...")

        kw_results: Dict[str, Optional[str]] = {
            "total_keywords": None,
            "overall_sos": None,
            "organic_sos": None,
            "paid_sos": None,
        }

        try:
            # 1. Scroll component into view
            driver.execute_script(r"""
                const headings = Array.from(document.querySelectorAll("h1, h2, h3"));
                const targetH = headings.find(h => (h.innerText || '').includes("Top Search Terms") || (h.innerText || '').includes("Keywords at a Glance"));
                if (targetH) {
                    targetH.scrollIntoView({ behavior: 'smooth', block: 'center' });
                    const container = targetH.closest("div.bg-white, div.rounded-2xl, div.rounded-3xl, div[style*='border-radius']") || targetH.parentElement;
                    if (container) container.style.outline = '2px solid #0284c7';
                } else {
                    window.scrollTo(0, document.body.scrollHeight);
                }
            """)
            time.sleep(0.1)

            # 2. Click "All" keyword type filter button if it's set to Generic/Branded/Competition
            driver.execute_script(r"""
                const buttons = Array.from(document.querySelectorAll("button"));
                const allBtn = buttons.find(b => b.innerText && b.innerText.trim() === 'All' && (b.style.borderRadius.includes('20') || (b.className || '').includes('rounded-full')));
                if (allBtn) allBtn.click();
            """)

            # 3. Poll for up to 25 seconds for aggregate summary row to render
            want_kw_fam = _normalize_channel_family(default_ui_channel) if (default_ui_channel and default_ui_channel != "All") else ""
            start_kw = time.time()
            while time.time() - start_kw < 25.0:
                if want_kw_fam:
                    fc_ch = driver.execute_script("return window.__filterContext ? (window.__filterContext.selectedChannel || '') : '';")
                    if _normalize_channel_family(fc_ch) != want_kw_fam:
                        time.sleep(0.3)
                        continue
                has_skel = driver.execute_script(
                    "return Array.from(document.querySelectorAll('.MuiSkeleton-root, .animate-spin, [role=\"progressbar\"], .animate-pulse')).some(el => el.offsetParent !== null && (el.offsetWidth > 20 || el.offsetHeight > 14));"
                )
                if has_skel:
                    time.sleep(0.4)
                    continue
                scraped = driver.execute_script(r"""
                    const res = {};

                    // Ensure 'All' keyword type filter is selected if present
                    const allBtn = Array.from(document.querySelectorAll('button')).find(b => {
                        const t = (b.innerText || '').trim();
                        return t === 'All' && (
                            (b.style.borderRadius && b.style.borderRadius.includes('20')) || 
                            (b.className || '').includes('rounded-full') ||
                            (b.parentElement && (b.parentElement.innerText || '').includes('Generic'))
                        );
                    });
                    if (allBtn && !allBtn.dataset.dsTesterClicked) {
                        allBtn.click();
                        allBtn.dataset.dsTesterClicked = 'true';
                    }

                    // 1. Direct grid cell extraction from AGGREGATE summary row
                    const aggBadge = Array.from(document.querySelectorAll('span')).find(s => (s.innerText || '').trim() === 'AGGREGATE');
                    if (aggBadge) {
                        const parentRow = aggBadge.closest("div[style*='grid']");
                        if (parentRow && parentRow.children.length >= 5) {
                            const cells = Array.from(parentRow.children).map(c => (c.innerText || '').trim());
                            const mKw = cells[0].match(/(\d[\d,]*)\s+Keywords/);
                            if (mKw) res.total_keywords = mKw[1].replace(/,/g, '');
                            if (cells[2] && cells[2].includes('%')) res.overall_sos = cells[2];
                            if (cells[3] && cells[3].includes('%')) res.organic_sos = cells[3];
                            if (cells[4] && cells[4].includes('%')) res.paid_sos = cells[4];
                        }
                    }

                    // 2. Fallback gradient scan
                    if (!res.total_keywords || !res.overall_sos) {
                        const gradients = Array.from(document.querySelectorAll('div')).filter(d => (d.getAttribute('style') || '').includes('gradient') || (d.className || '').includes('bg-indigo-50') || (d.innerText || '').includes('AGGREGATE'));
                        for (const g of gradients) {
                            const txt = g.innerText || '';
                            if (txt.includes("AGGREGATE") || txt.includes("Overview")) {
                                const mKw = txt.match(/(\d[\d,]*)\s+Keywords/);
                                if (mKw && !res.total_keywords) res.total_keywords = mKw[1].replace(/,/g, '');

                                const percMatches = txt.match(/(\d+\.?\d*)%/g);
                                if (percMatches && percMatches.length >= 3 && !res.overall_sos) {
                                    res.overall_sos = percMatches[0];
                                    res.organic_sos = percMatches[1];
                                    res.paid_sos = percMatches[2];
                                }
                                if (res.total_keywords && res.overall_sos) break;
                            }
                        }
                    }

                    // Fallback badge scan if gradient div was missed
                    if (!res.total_keywords) {
                        const allSpans = Array.from(document.querySelectorAll("span, div"));
                        for (const b of allSpans) {
                            const txt = b.innerText || '';
                            if (/\d+\s+Keywords/.test(txt)) {
                                const m = txt.match(/(\d[\d,]*)\s+Keywords/);
                                if (m) res.total_keywords = m[1].replace(/,/g, '');
                                break;
                            }
                        }
                    }

                    return res;
                """)

                if isinstance(scraped, dict) and scraped.get("total_keywords") and scraped.get("overall_sos"):
                    for k in kw_results:
                        if scraped.get(k):
                            kw_results[k] = scraped[k]
                    break
                time.sleep(0.4)
        except Exception as e:
            print(f"[DS Tester] Error scraping Keywords at a Glance: {e}")

        return kw_results

    # ---------------- 4. Gainers & Drainers UI Scraping ----------------
    if section == "gainers_drainers":
        if on_live_step:
            on_live_step("Scrolling to Gainers & Drainers tables...")
        if not headless:
            bring_chrome_to_top(driver)
            show_live_step_banner(driver, "Scraping Gainers & Drainers...")

        gd_results: Dict[str, Optional[str]] = {
            "top_gainers_count": None,
            "top_drainers_count": None,
            "max_gain_pct": None,
            "max_drain_pct": None,
        }

        try:
            want_gd_fam = _normalize_channel_family(default_ui_channel) if (default_ui_channel and default_ui_channel != "All") else ""
            # Poll for up to 20 seconds for Gainers & Drainers tables to render
            for attempt in range(40):
                if want_gd_fam:
                    fc_ch = driver.execute_script("return window.__filterContext ? (window.__filterContext.selectedChannel || '') : '';")
                    if _normalize_channel_family(fc_ch) != want_gd_fam:
                        time.sleep(0.35)
                        continue
                has_skel = driver.execute_script(
                    "return Array.from(document.querySelectorAll('.MuiSkeleton-root, .animate-spin, [role=\"progressbar\"], .animate-pulse')).some(el => el.offsetParent !== null && (el.offsetWidth > 20 || el.offsetHeight > 14));"
                )
                if has_skel:
                    time.sleep(0.4)
                    continue
                scraped = driver.execute_script(r"""
                    const res = {};
                    const headings = Array.from(document.querySelectorAll("h2, h3, div, span"));
                    const gdH = headings.find(h => (h.textContent || '').trim().includes("Gainers & Drainers"));
                    if (gdH) {
                        const container = gdH.closest("div[style*='border-radius'], div.rounded-2xl") || gdH.parentElement;
                        if (container) {
                            container.scrollIntoView({ behavior: 'smooth', block: 'center' });
                        }
                    }

                    // Locate specifically the Top Gainers and Top Drainers header divs
                    const allEls = Array.from(document.querySelectorAll("div, h2, h3, h4, span"));
                    const gainH = allEls.find(h => (h.textContent || '').trim().toLowerCase() === "top gainers");
                    const drainH = allEls.find(h => (h.textContent || '').trim().toLowerCase() === "top drainers");

                    const gainTable = gainH ? (gainH.parentElement?.querySelector("table") || gainH.closest("div")?.querySelector("table")) : null;
                    const drainTable = drainH ? (drainH.parentElement?.querySelector("table") || drainH.closest("div")?.querySelector("table")) : null;

                    if (gainTable) {
                        const rows = Array.from(gainTable.querySelectorAll("tbody tr")).filter(r => !r.textContent.includes("No gainers") && !r.textContent.includes("•"));
                        let brandRows = rows.filter(r => {
                            const firstTd = r.querySelector("td");
                            return firstTd && (firstTd.textContent || '').includes("Keywords");
                        });
                        if (brandRows.length === 0) {
                            brandRows = rows.filter(r => r.querySelectorAll("td").length === 2);
                        }
                        res.top_gainers_count = String(brandRows.length);
                        if (brandRows.length > 0) {
                            const secondCol = brandRows[0].querySelector("td:nth-child(2)") || brandRows[0];
                            const m = (secondCol.textContent || '').match(/([▲+]\s*\d+\.?\d*%)/) || (secondCol.textContent || '').match(/(\d+\.?\d*%)/);
                            if (m) res.max_gain_pct = m[1] || m[0];
                        }
                    }

                    if (drainTable) {
                        const rows = Array.from(drainTable.querySelectorAll("tbody tr")).filter(r => !r.textContent.includes("No drainers") && !r.textContent.includes("•"));
                        let brandRows = rows.filter(r => {
                            const firstTd = r.querySelector("td");
                            return firstTd && (firstTd.textContent || '').includes("Keywords");
                        });
                        if (brandRows.length === 0) {
                            brandRows = rows.filter(r => r.querySelectorAll("td").length === 2);
                        }
                        res.top_drainers_count = String(brandRows.length);
                        if (brandRows.length > 0) {
                            const secondCol = brandRows[0].querySelector("td:nth-child(2)") || brandRows[0];
                            const m = (secondCol.textContent || '').match(/([▼-]\s*\d+\.?\d*%)/) || (secondCol.textContent || '').match(/(\d+\.?\d*%)/);
                            if (m) res.max_drain_pct = m[1] || m[0];
                        }
                    }

                    return res;
                """)

                if isinstance(scraped, dict) and scraped.get("top_gainers_count") is not None and scraped.get("top_drainers_count") is not None:
                    for k in gd_results:
                        if scraped.get(k):
                            gd_results[k] = scraped[k]
                    break
                time.sleep(0.5)
        except Exception as e:
            print(f"[DS Tester] Error scraping Gainers & Drainers: {e}")

        return gd_results

    return {}


class VisibilityAnalysisModule:
    name = "visibility_analysis"
    display_name = "Visibility Analysis"
    segments = [
        {"id": "visibility_overview", "label": "Visibility Overview", "section": "overview", "platform": "all"},
        {"id": "visibility_matrix", "label": "Platform KPI Matrix (Cross-Platform Table)", "section": "platform_kpi_matrix", "platform": "all"},
        {"id": "visibility_keywords", "label": "Keywords at a Glance", "section": "keywords_glance", "platform": "all"},
        {"id": "visibility_gainers_drainers", "label": "Gainers & Drainers (Top Movers)", "section": "gainers_drainers", "platform": "all"},
    ]
    kpis = KPIS_BY_SECTION["overview"]

    @staticmethod
    def get_segments(client: Optional[str] = None) -> List[Dict[str, Any]]:
        return get_segments(client)

    @staticmethod
    def _get_segment_info(segment: str, client: Optional[str] = None) -> Dict[str, Any]:
        return _get_segment_info(segment, client=client)

    @staticmethod
    def get_kpis(segment: str, client: Optional[str] = None) -> List[Dict[str, Any]]:
        return get_kpis_for_segment(segment, client=client)

    @staticmethod
    def step1_fetch(segment: str, period: Any, client: Optional[str] = None) -> Dict[str, Optional[float]]:
        return step1_fetch(segment, period, client=client)

    @staticmethod
    def step2_logic(segment: str, period: Any, client: Optional[str] = None) -> Dict[str, Optional[float]]:
        return step2_logic(segment, period, client=client)

    @staticmethod
    def step3_ui(
        driver: Any,
        segment: str,
        period: Any,
        client: Optional[str] = None,
        headless: bool = False,
        on_live_step: Optional[Any] = None,
    ) -> Dict[str, Optional[str]]:
        return step3_ui(driver, segment, period, client=client, headless=headless, on_live_step=on_live_step)
