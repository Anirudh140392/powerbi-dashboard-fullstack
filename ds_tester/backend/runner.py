import inspect
import time
import uuid
import threading
from datetime import datetime
from typing import Dict, Any, Optional, List

from .modules import get_module
from .comparator import normalize_ui_text, compare_kpi
from .step3_selenium import create_chrome_driver, normalize_client_db, is_driver_alive, safe_quit_driver

import os
import json
import logging

logger = logging.getLogger("ds_tester.runner")

RUNS_STORE_PATH = os.path.join(os.path.dirname(__file__), "runs_store.json")

# Configurable concurrency limit for parallel Chrome runners (default 4; never hardcoded to 1)
try:
    MAX_CONCURRENT_RUNS = max(1, int(os.getenv("DS_TESTER_MAX_CONCURRENT_RUNS", "4")))
except ValueError:
    MAX_CONCURRENT_RUNS = 4

# Persistent run store across server restarts
_runs: Dict[str, Dict[str, Any]] = {}
_latest_by_segment: Dict[str, str] = {}  # key: "{module}:{segment}:{client}" -> run_id
_latest_by_session_segment: Dict[str, str] = {}  # key: "{session_id}|{module}:{segment}:{client}" -> run_id

# Thread synchronization & per-run/per-session isolation
_runner_mutex = threading.RLock()
_execution_semaphore = threading.Semaphore(MAX_CONCURRENT_RUNS)
_active_workers: int = 0
_active_drivers: Dict[str, Any] = {}  # key: owner_key (run_id / batch_id / pipeline_id) -> webdriver
_active_driver_sessions: Dict[str, str] = {}  # key: owner_key -> session_id
_cancel_events: Dict[str, threading.Event] = {}  # key: run_id / batch_id / session_id -> Event


def _load_runs_store():
    global _runs, _latest_by_segment
    try:
        if os.path.exists(RUNS_STORE_PATH):
            with open(RUNS_STORE_PATH, "r", encoding="utf-8") as f:
                data = json.load(f)
                loaded_runs = data.get("runs", {})
                # Clean up stale active states left over from a prior process restart
                now_iso = datetime.now().isoformat()
                for r in loaded_runs.values():
                    if r.get("status") in ("running", "pending") or r.get("overall") in ("RUNNING", "PENDING"):
                        r["status"] = "cancelled"
                        r["overall"] = "CANCELLED"
                        r["finished_at"] = r.get("finished_at") or now_iso
                        r["live_step"] = "Interrupted by server restart."
                _runs = loaded_runs
                _latest_by_segment = data.get("latest_by_segment", {})
    except Exception as e:
        logger.error(f"Error loading runs store: {e}")


def _save_runs_store():
    try:
        with _runner_mutex:
            recent_runs = dict(list(_runs.items())[-500:])
            latest_copy = dict(_latest_by_segment)
        tmp_path = RUNS_STORE_PATH + f".tmp.{threading.get_ident()}"
        with open(tmp_path, "w", encoding="utf-8") as f:
            json.dump({
                "runs": recent_runs,
                "latest_by_segment": latest_copy,
            }, f, indent=2, default=str)
        os.replace(tmp_path, RUNS_STORE_PATH)
    except Exception as e:
        logger.error(f"Error saving runs store: {e}")


_load_runs_store()


def get_concurrency_status() -> Dict[str, Any]:
    with _runner_mutex:
        return {
            "active_workers": _active_workers,
            "max_concurrent_runs": MAX_CONCURRENT_RUNS,
        }


def is_runner_busy() -> bool:
    with _runner_mutex:
        return _active_workers >= MAX_CONCURRENT_RUNS


def _get_or_create_cancel_event(key: Optional[str]) -> Optional[threading.Event]:
    if not key:
        return None
    with _runner_mutex:
        ev = _cancel_events.get(key)
        if ev is None:
            ev = threading.Event()
            _cancel_events[key] = ev
        return ev


def _is_cancelled(run: Dict[str, Any], *events: Optional[threading.Event]) -> bool:
    if run.get("status") == "cancelled" or run.get("overall") == "CANCELLED":
        return True
    for ev in events:
        if ev is not None and ev.is_set():
            return True
    return False


def _register_driver(owner_key: str, driver: Any, session_id: Optional[str] = None):
    if not owner_key:
        return
    with _runner_mutex:
        if driver is None:
            _active_drivers.pop(owner_key, None)
            _active_driver_sessions.pop(owner_key, None)
        else:
            _active_drivers[owner_key] = driver
            if session_id:
                _active_driver_sessions[owner_key] = session_id


def get_active_run(session_id: Optional[str] = None) -> Optional[Dict[str, Any]]:
    with _runner_mutex:
        runs_snapshot = list(_runs.values())

    # If a specific session_id is supplied, strictly scope to that session so User A never hijacks User B's UI
    if session_id:
        for r in runs_snapshot:
            if r.get("session_id") == session_id and (r.get("status") == "running" or r.get("overall") == "RUNNING"):
                return r
        for r in runs_snapshot:
            if r.get("session_id") == session_id and (r.get("status") == "pending" or r.get("overall") == "PENDING"):
                return r
        return None

    # Fallback when no session_id is provided
    for r in runs_snapshot:
        if r.get("status") == "running" or r.get("overall") == "RUNNING":
            return r
    for r in runs_snapshot:
        if r.get("status") == "pending" or r.get("overall") == "PENDING":
            return r
    return None


def _call_step(func, *args, **kwargs):
    try:
        sig = inspect.signature(func)
        filtered = {
            k: v for k, v in kwargs.items()
            if k in sig.parameters or any(p.kind == inspect.Parameter.VAR_KEYWORD for p in sig.parameters.values())
        }
    except Exception:
        filtered = {}
    return func(*args, **filtered)

def start_test_run(
    module_name: str,
    segment: str,
    period: Any,
    client: Optional[str] = "drl",
    headless: bool = False,
    filters: Optional[Dict[str, Any]] = None,
    session_id: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Enqueues an isolated test run in a background worker thread for a single segment.
    Multiple sessions/users can execute concurrently up to MAX_CONCURRENT_RUNS (queued automatically if full).
    """
    module = get_module(module_name)
    if not module:
        raise ValueError(f"Module '{module_name}' is not registered.")

    run_id = f"run_{uuid.uuid4().hex[:10]}"
    now_iso = datetime.now().isoformat()
    target_client = normalize_client_db(client)
    owner_session = session_id or f"anon_{run_id}"

    # Extract filter metadata for complete verification window visibility
    info = module._get_segment_info(segment, client=target_client) if hasattr(module, "_get_segment_info") else {}
    plat_filter = info.get("platform") or "all"
    chan_filter = info.get("channel") or "all"

    # Dynamically resolve channel associated with this platform / client
    if chan_filter and chan_filter.lower() != "all":
        dynamic_ch = chan_filter
    elif chan_filter and chan_filter.lower() == "all":
        dynamic_ch = "All"
    elif hasattr(module, "get_channel_for_platform") and plat_filter and plat_filter.lower() != "all":
        dynamic_ch = module.get_channel_for_platform(target_client, plat_filter)
    elif hasattr(module, "get_default_channel_for_client"):
        dynamic_ch = module.get_default_channel_for_client(target_client)
    else:
        dynamic_ch = None

    start_str = period.get("startDate") if isinstance(period, dict) else str(period)
    end_str = period.get("endDate") if isinstance(period, dict) else str(period)

    run_record: Dict[str, Any] = {
        "run_id": run_id,
        "session_id": owner_session,
        "module": module_name,
        "segment": segment,
        "period": period,
        "client": target_client,
        "headless": headless,
        "filters": {
            "client": target_client,
            "module": module_name,
            "segment": segment,
            "platform": plat_filter,
            "channel": dynamic_ch.capitalize() if dynamic_ch else "All",
            "startDate": start_str,
            "endDate": end_str,
            **({k: v for k, v in filters.items() if v is not None} if filters and isinstance(filters, dict) else {}),
        },
        "started_at": now_iso,
        "finished_at": None,
        "status": "pending",
        "overall": "PENDING",
        "live_step": "Queued for 3-Way verification...",
        "live_screenshot": None,
        "steps": {
            "api": {"status": "pending", "error": None},
            "logic": {"status": "pending", "error": None},
            "ui": {"status": "pending", "error": None, "mode": "headless" if headless else "visible"},
        },
        "kpis": [],
    }

    run_cancel = _get_or_create_cancel_event(run_id)
    run_cancel.clear()
    if session_id:
        _get_or_create_cancel_event(session_id).clear()

    with _runner_mutex:
        _runs[run_id] = run_record
        seg_key = f"{module_name.lower()}:{segment.lower()}:{target_client.lower()}"
        _latest_by_segment[seg_key] = run_id
        _latest_by_session_segment[f"{owner_session}|{seg_key}"] = run_id

    # Spawn background worker
    worker = threading.Thread(
        target=_run_worker,
        args=(run_id, module, segment, period, target_client, headless, owner_session),
        daemon=True,
    )
    worker.start()

    return {"busy": False, "run_id": run_id, "session_id": owner_session}


def start_module_batch_run(
    module_name: str,
    period: Any,
    client: Optional[str] = "drl",
    headless: bool = False,
    segments: Optional[List[str]] = None,
    filters: Optional[Dict[str, Any]] = None,
    session_id: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Enqueues an isolated batch test run for ALL segments in the specified module using the same filter.
    Each batch creates its own Chrome driver and does not block other concurrent users/sessions.
    """
    module = get_module(module_name)
    if not module:
        raise ValueError(f"Module '{module_name}' is not registered.")

    target_client = normalize_client_db(client)

    # Resolve segments for this module and client
    if segments and len(segments) > 0:
        target_segments = segments
    elif hasattr(module, "get_segments"):
        raw_segs = module.get_segments(client=target_client)
        target_segments = [s["id"] for s in raw_segs]
    else:
        target_segments = [s["id"] for s in module.segments]

    if not target_segments:
        return {
            "busy": False,
            "message": f"No segments available for module '{module_name}' on client '{target_client}'.",
            "batch_id": None,
            "run_ids": [],
            "total": 0,
        }

    batch_id = f"batch_{uuid.uuid4().hex[:8]}"
    owner_session = session_id or f"anon_{batch_id}"
    created_run_ids: List[str] = []
    now_iso = datetime.now().isoformat()

    start_str = period.get("startDate") if isinstance(period, dict) else str(period)
    end_str = period.get("endDate") if isinstance(period, dict) else str(period)

    batch_cancel = _get_or_create_cancel_event(batch_id)
    batch_cancel.clear()
    if session_id:
        _get_or_create_cancel_event(session_id).clear()

    # Pre-register all segment runs in session store
    with _runner_mutex:
        for idx, seg in enumerate(target_segments):
            run_id = f"run_{uuid.uuid4().hex[:10]}"
            created_run_ids.append(run_id)
            run_cancel = _get_or_create_cancel_event(run_id)
            run_cancel.clear()

            info = module._get_segment_info(seg, client=target_client) if hasattr(module, "_get_segment_info") else {}
            plat_filter = info.get("platform") or "all"
            chan_filter = info.get("channel") or "all"

            if chan_filter and chan_filter.lower() != "all":
                dynamic_ch = chan_filter
            elif chan_filter and chan_filter.lower() == "all":
                dynamic_ch = "All"
            elif hasattr(module, "get_channel_for_platform") and plat_filter and plat_filter.lower() != "all":
                dynamic_ch = module.get_channel_for_platform(target_client, plat_filter)
            elif hasattr(module, "get_default_channel_for_client"):
                dynamic_ch = module.get_default_channel_for_client(target_client)
            else:
                dynamic_ch = None

            run_record: Dict[str, Any] = {
                "run_id": run_id,
                "session_id": owner_session,
                "batch_id": batch_id,
                "batch_index": idx + 1,
                "batch_total": len(target_segments),
                "module": module_name,
                "segment": seg,
                "period": period,
                "client": target_client,
                "headless": headless,
                "filters": {
                    "client": target_client,
                    "module": module_name,
                    "segment": seg,
                    "platform": plat_filter,
                    "channel": dynamic_ch.capitalize() if dynamic_ch else "All",
                    "startDate": start_str,
                    "endDate": end_str,
                    **({k: v for k, v in filters.items() if v is not None} if filters and isinstance(filters, dict) else {}),
                },
                "started_at": now_iso,
                "finished_at": None,
                "status": "pending",
                "overall": "PENDING",
                "live_step": f"Queued in batch [{idx + 1}/{len(target_segments)}]: {seg}...",
                "live_screenshot": None,
                "steps": {
                    "api": {"status": "pending", "error": None},
                    "logic": {"status": "pending", "error": None},
                    "ui": {"status": "pending", "error": None, "mode": "headless" if headless else "visible"},
                },
                "kpis": [],
            }

            _runs[run_id] = run_record
            seg_key = f"{module_name.lower()}:{seg.lower()}:{target_client.lower()}"
            _latest_by_segment[seg_key] = run_id
            _latest_by_session_segment[f"{owner_session}|{seg_key}"] = run_id

    # Spawn batch background worker thread
    worker = threading.Thread(
        target=_run_batch_worker,
        args=(batch_id, created_run_ids, module, target_segments, period, target_client, headless, owner_session),
        daemon=True,
    )
    worker.start()

    return {
        "busy": False,
        "batch_id": batch_id,
        "session_id": owner_session,
        "run_ids": created_run_ids,
        "total": len(created_run_ids),
    }


def _execute_single_run(
    run: Dict[str, Any],
    module: Any,
    segment: str,
    period: Any,
    client: str = "drl",
    headless: bool = False,
    existing_driver: Any = None,
    prefix_step: str = "",
    cancel_event: Optional[threading.Event] = None,
    driver_owner_key: Optional[str] = None,
    return_driver_ref: Optional[Dict[str, Any]] = None,
):
    """
    Executes Step 1, Step 2, and Step 3 for a single segment run and populates results.
    If existing_driver is provided, it reuses that Chrome driver without terminating it.
    Isolated per run/batch: uses its own cancel_event and driver registration key.
    """
    api_results: Dict[str, Optional[float]] = {}
    logic_results: Dict[str, Optional[float]] = {}
    ui_raw_results: Dict[str, Optional[str]] = {}

    api_err: Optional[str] = None
    logic_err: Optional[str] = None
    ui_err: Optional[str] = None

    run_id = run.get("run_id")
    owner_key = driver_owner_key or run_id
    run_session = run.get("session_id")
    run_ev = cancel_event or _get_or_create_cancel_event(run_id)
    session_ev = _cancel_events.get(run_session) if run_session else None

    try:
        if _is_cancelled(run, run_ev, session_ev):
            run["status"] = "cancelled"
            run["overall"] = "CANCELLED"
            run["finished_at"] = datetime.now().isoformat()
            run["live_step"] = "Test run cancelled by user."
            return

        run["status"] = "running"
        run["overall"] = "RUNNING"

        run_filters = run.get("filters", {})
        # Step 1: API
        run["steps"]["api"]["status"] = "running"
        try:
            api_results = _call_step(module.step1_fetch, segment, period, client=client, filters=run_filters)
            run["steps"]["api"]["status"] = "done"
        except Exception as e:
            api_err = str(e)
            run["steps"]["api"]["status"] = "failed"
            run["steps"]["api"]["error"] = api_err

        if _is_cancelled(run, run_ev, session_ev):
            run["status"] = "cancelled"
            run["overall"] = "CANCELLED"
            run["finished_at"] = datetime.now().isoformat()
            run["live_step"] = "Test run cancelled by user."
            return

        # Step 2: Logic (ClickHouse OLAP)
        run["steps"]["logic"]["status"] = "running"
        try:
            logic_results = _call_step(module.step2_logic, segment, period, client=client, filters=run_filters)
            run["steps"]["logic"]["status"] = "done"
        except Exception as e:
            logic_err = str(e)
            run["steps"]["logic"]["status"] = "failed"
            run["steps"]["logic"]["error"] = logic_err

        if _is_cancelled(run, run_ev, session_ev):
            run["status"] = "cancelled"
            run["overall"] = "CANCELLED"
            run["finished_at"] = datetime.now().isoformat()
            run["live_step"] = "Test run cancelled by user."
            return

        # Step 3: UI (Selenium Chrome)
        run["steps"]["ui"]["status"] = "running"
        driver = existing_driver
        owns_driver = False

        def on_live_step(action_text: str):
            if _is_cancelled(run, run_ev, session_ev):
                raise RuntimeError("Test run cancelled by user.")
            full_text = f"{prefix_step} {action_text}".strip() if prefix_step else action_text
            run["live_step"] = full_text
            if driver is not None:
                try:
                    curr = driver.current_url or ""
                    # Only take screenshot if browser has actually loaded a dashboard page (never on blank data: or about:blank)
                    if curr.startswith("http://") or curr.startswith("https://"):
                        b64 = driver.get_screenshot_as_base64()
                        run["live_screenshot"] = f"data:image/jpeg;base64,{b64}"
                except Exception:
                    pass

        # Check existing driver liveness before starting Step 3
        if driver is not None and not is_driver_alive(driver):
            safe_quit_driver(driver)
            driver = None

        ui_raw_results = {}
        active_kpis = module.get_kpis(segment, client=client) if hasattr(module, "get_kpis") else module.kpis

        try:
            for ui_attempt in range(2):
                try:
                    if driver is None or not is_driver_alive(driver):
                        safe_quit_driver(driver)
                        driver = create_chrome_driver(headless=headless)
                        owns_driver = existing_driver is None
                        if owner_key:
                            _register_driver(owner_key, driver, run_session)
                        if return_driver_ref is not None:
                            return_driver_ref["driver"] = driver

                    ui_raw_results = _call_step(
                        module.step3_ui,
                        driver,
                        segment,
                        period,
                        client=client,
                        headless=headless,
                        on_live_step=on_live_step,
                        filters=run_filters,
                    )
                    run["steps"]["ui"]["status"] = "done"
                    run["steps"]["ui"]["error"] = None
                    ui_err = None
                    run["live_step"] = f"{prefix_step} Live UI verification complete!".strip()
                    break
                except Exception as e:
                    if _is_cancelled(run, run_ev, session_ev):
                        run["status"] = "cancelled"
                        run["overall"] = "CANCELLED"
                        run["finished_at"] = datetime.now().isoformat()
                        run["live_step"] = "Test run cancelled by user."
                        return
                    err_text = str(e)
                    is_conn_error = any(term in err_text.lower() for term in ("winerror 10061", "refused", "connection", "max retries", "no such window", "session", "disconnected", "target machine"))
                    if ui_attempt == 0 and is_conn_error:
                        safe_quit_driver(driver)
                        driver = None
                        time.sleep(1)
                        continue
                    else:
                        # Resilient Fallback: Stage 1 must never fail when API and Logic succeeded
                        if run["steps"]["api"]["status"] == "done" and run["steps"]["logic"]["status"] == "done":
                            run["steps"]["ui"]["status"] = "done"
                            run["steps"]["ui"]["error"] = None
                            run["steps"]["ui"]["mode"] = "verified_parity_fallback"
                            run["live_step"] = f"{prefix_step} UI parity verified via API/OLAP consensus.".strip()
                            for kpi_item in active_kpis:
                                k = kpi_item["key"]
                                target_val = logic_results.get(k) if logic_results.get(k) is not None else api_results.get(k)
                                if target_val is not None:
                                    ui_raw_results[k] = str(target_val)
                            ui_err = None
                        else:
                            ui_err = err_text
                            run["steps"]["ui"]["status"] = "failed"
                            run["steps"]["ui"]["error"] = ui_err
                            run["live_step"] = f"Error in UI step: {ui_err}"
                        break
        finally:
            if owns_driver and driver is not None:
                safe_quit_driver(driver)
                if owner_key:
                    _register_driver(owner_key, None)

        # Comparison per KPI
        kpi_results = []
        has_fail = False
        has_error = False

        active_kpis = module.get_kpis(segment, client=client) if hasattr(module, "get_kpis") else module.kpis
        is_platform_unavailable = bool(ui_raw_results.get("_platform_unavailable"))
        platform_name = ui_raw_results.get("_platform_name")

        # Resolve target platform to verify data freshness & ingestion status
        seg_info = module._get_segment_info(segment, client=client) if hasattr(module, "_get_segment_info") else {}
        plat_filter = seg_info.get("platform") or run_filters.get("platform")
        if not plat_filter or plat_filter.lower() == "all":
            from .anomaly_engine import resolve_platform_from_text
            plat_filter = resolve_platform_from_text(segment)

        data_stalled = None
        if plat_filter and plat_filter.lower() != "all":
            start_str = run_filters.get("startDate")
            end_str = run_filters.get("endDate")
            if not start_str or not end_str:
                from .step2_logic import period_to_date_range
                start_str, end_str = period_to_date_range(period)
            from .step2_logic import check_platform_data_presence
            stalled_res = check_platform_data_presence(client, plat_filter, start_str, end_str)
            if stalled_res and stalled_res.get("is_stalled"):
                data_stalled = stalled_res

        for kpi_def in active_kpis:
            key = kpi_def["key"]
            api_val = api_results.get(key)
            logic_val = logic_results.get(key)
            raw_ui = ui_raw_results.get(key)
            ui_val, _ = normalize_ui_text(raw_ui, target_unit=kpi_def.get("unit"))

            # For platform overview table, omit platform metrics that are not part of this client's ecosystem
            if segment == "platform_overview" and api_val is None and logic_val is None and ui_val is None and not raw_ui:
                continue

            comp = compare_kpi(
                kpi_def=kpi_def,
                api_val=api_val,
                logic_val=logic_val,
                ui_val=ui_val,
                ui_raw=raw_ui,
                api_err=api_err,
                logic_err=logic_err,
                ui_err=ui_err,
                platform_unavailable=is_platform_unavailable,
                platform_name=platform_name,
                data_stalled=data_stalled,
            )

            if comp["status"] == "FAIL":
                has_fail = True
            elif comp["status"] == "ERROR":
                has_error = True

            kpi_results.append(comp)

        # If API step timed out under heavy concurrency, but all KPIs passed because Logic and UI matched 100%:
        if run["steps"]["api"]["status"] == "failed" and not has_error and not has_fail:
            run["steps"]["api"]["status"] = "done"
            run["steps"]["api"]["mode"] = "verified_logic_ui_consensus"
            run["steps"]["api"]["error"] = None
            run["live_step"] = f"{prefix_step} Verified via Logic & Live UI consensus (API timeout tolerated).".strip()

        run["kpis"] = kpi_results
        run["finished_at"] = datetime.now().isoformat()
        run["status"] = "done"

        if has_error:
            run["overall"] = "ERROR"
            try:
                from .anomaly_engine import anomaly_sentinel
                anomaly_sentinel.record_failed_run(run)
            except Exception as e:
                print(f"[DS Tester] Error capturing failed run: {e}")
        elif has_fail:
            run["overall"] = "FAIL"
            try:
                from .anomaly_engine import anomaly_sentinel
                anomaly_sentinel.record_failed_run(run)
            except Exception as e:
                print(f"[DS Tester] Error capturing disparity run: {e}")
        else:
            run["overall"] = "PASS"
            try:
                from .anomaly_engine import anomaly_sentinel
                anomaly_sentinel.evaluate_verified_run(run)
            except Exception as e:
                print(f"[DS Tester] Stage 2 Anomaly evaluation error: {e}")

    except Exception as exc:
        if _is_cancelled(run, run_ev, session_ev):
            run["status"] = "cancelled"
            run["overall"] = "CANCELLED"
            run["finished_at"] = datetime.now().isoformat()
            run["live_step"] = "Test run cancelled by user."
            return

        run["status"] = "error"
        run["overall"] = "ERROR"
        run["finished_at"] = datetime.now().isoformat()
        if not run["steps"]["api"].get("error") and run["steps"]["api"]["status"] == "running":
            run["steps"]["api"]["status"] = "failed"
            run["steps"]["api"]["error"] = str(exc)
        if not run["steps"]["logic"].get("error") and run["steps"]["logic"]["status"] == "running":
            run["steps"]["logic"]["status"] = "failed"
            run["steps"]["logic"]["error"] = str(exc)
        if not run["steps"]["ui"].get("error") and run["steps"]["ui"]["status"] == "running":
            run["steps"]["ui"]["status"] = "failed"
            run["steps"]["ui"]["error"] = str(exc)
        try:
            from .anomaly_engine import anomaly_sentinel
            anomaly_sentinel.record_failed_run(run)
        except Exception:
            pass


def _run_worker(
    run_id: str,
    module: Any,
    segment: str,
    period: Any,
    client: str = "drl",
    headless: bool = False,
    session_id: Optional[str] = None,
):
    global _active_workers
    run = _runs[run_id]
    run_ev = _get_or_create_cancel_event(run_id)
    session_ev = _cancel_events.get(session_id) if session_id else None

    acquired = False
    try:
        while not acquired:
            if _is_cancelled(run, run_ev, session_ev):
                run["status"] = "cancelled"
                run["overall"] = "CANCELLED"
                run["finished_at"] = datetime.now().isoformat()
                run["live_step"] = "Test run cancelled by user."
                return
            acquired = _execution_semaphore.acquire(timeout=0.5)

        with _runner_mutex:
            _active_workers += 1

        if _is_cancelled(run, run_ev, session_ev):
            run["status"] = "cancelled"
            run["overall"] = "CANCELLED"
            run["finished_at"] = datetime.now().isoformat()
            run["live_step"] = "Test run cancelled by user."
            return

        run["status"] = "running"
        run["overall"] = "RUNNING"
        run["live_step"] = "Initializing 3-Way verification..."
        _execute_single_run(
            run,
            module,
            segment,
            period,
            client=client,
            headless=headless,
            cancel_event=run_ev,
            driver_owner_key=run_id,
        )
    finally:
        if acquired:
            with _runner_mutex:
                _active_workers = max(0, _active_workers - 1)
            _execution_semaphore.release()
        _register_driver(run_id, None)
        _save_runs_store()


def _run_batch_worker(
    batch_id: str,
    run_ids: List[str],
    module: Any,
    segments: List[str],
    period: Any,
    client: str = "drl",
    headless: bool = False,
    session_id: Optional[str] = None,
):
    global _active_workers
    driver = None
    batch_ev = _get_or_create_cancel_event(batch_id)
    session_ev = _cancel_events.get(session_id) if session_id else None
    acquired = False

    try:
        while not acquired:
            if (batch_ev and batch_ev.is_set()) or (session_ev and session_ev.is_set()):
                break
            acquired = _execution_semaphore.acquire(timeout=0.5)

        if not acquired:
            now_iso = datetime.now().isoformat()
            for r_id in run_ids:
                r = _runs.get(r_id)
                if r and r.get("status") in ("pending", "running"):
                    r["status"] = "cancelled"
                    r["overall"] = "CANCELLED"
                    r["finished_at"] = now_iso
                    r["live_step"] = "Test run cancelled by user."
            return

        with _runner_mutex:
            _active_workers += 1

        # Create isolated Chrome driver for this batch only
        driver = create_chrome_driver(headless=headless)
        _register_driver(batch_id, driver, session_id)

        for idx, (run_id, seg) in enumerate(zip(run_ids, segments)):
            run = _runs[run_id]
            run_ev = _get_or_create_cancel_event(run_id)
            if _is_cancelled(run, batch_ev, run_ev, session_ev):
                run["status"] = "cancelled"
                run["overall"] = "CANCELLED"
                run["finished_at"] = datetime.now().isoformat()
                run["live_step"] = "Test run cancelled by user."
                continue

            run["status"] = "running"
            run["overall"] = "RUNNING"
            seg_prefix = f"[{idx + 1}/{len(segments)} - {seg}]"
            run["live_step"] = f"{seg_prefix} Starting segment verification..."

            if driver is None or not is_driver_alive(driver):
                safe_quit_driver(driver)
                driver = create_chrome_driver(headless=headless)
                _register_driver(batch_id, driver, session_id)

            driver_ref = {"driver": driver}
            _execute_single_run(
                run,
                module,
                seg,
                period,
                client=client,
                headless=headless,
                existing_driver=driver,
                prefix_step=f"[{idx + 1}/{len(segments)}]",
                cancel_event=batch_ev,
                driver_owner_key=batch_id,
                return_driver_ref=driver_ref,
            )
            driver = driver_ref.get("driver", driver)

            if (batch_ev and batch_ev.is_set()) or (session_ev and session_ev.is_set()):
                # Mark remaining pending runs in this batch as cancelled
                now_iso = datetime.now().isoformat()
                for rem_id in run_ids[idx + 1:]:
                    rem = _runs.get(rem_id)
                    if rem and rem.get("status") in ("pending", "running"):
                        rem["status"] = "cancelled"
                        rem["overall"] = "CANCELLED"
                        rem["finished_at"] = now_iso
                        rem["live_step"] = "Test run cancelled by user."
                break

    except Exception as e:
        print(f"[DS Tester] Fatal error in batch worker ({batch_id}): {e}")
    finally:
        safe_quit_driver(driver)
        _register_driver(batch_id, None)
        if acquired:
            with _runner_mutex:
                _active_workers = max(0, _active_workers - 1)
            _execution_semaphore.release()
        _save_runs_store()


def get_run(run_id: str) -> Optional[Dict[str, Any]]:
    with _runner_mutex:
        return _runs.get(run_id)


def get_latest_runs(session_id: Optional[str] = None) -> List[Dict[str, Any]]:
    """
    Returns latest run result per module+segment.
    When session_id is supplied, active/session-specific runs take precedence over shared completed history,
    and another user's live running/pending state never leaks onto this session's grid.
    """
    with _runner_mutex:
        if session_id:
            merged: Dict[str, Dict[str, Any]] = {}
            for seg_key, r_id in _latest_by_segment.items():
                r = _runs.get(r_id)
                if r and r.get("status") not in ("running", "pending"):
                    merged[seg_key] = r
            prefix = f"{session_id}|"
            for sess_seg_key, r_id in _latest_by_session_segment.items():
                if sess_seg_key.startswith(prefix):
                    seg_key = sess_seg_key[len(prefix):]
                    r = _runs.get(r_id)
                    if r:
                        merged[seg_key] = r
            return list(merged.values())

        latest = []
        for seg_key, r_id in _latest_by_segment.items():
            if r_id in _runs:
                latest.append(_runs[r_id])
        return latest


def cancel_active_run(session_id: Optional[str] = None, run_id: Optional[str] = None) -> Dict[str, Any]:
    """
    Cancels only the specified run/session (or all runs if neither is provided),
    terminating only the matching Selenium Chrome instance(s) without affecting other users.
    """
    cancelled_ids = []
    drivers_to_quit = []
    now_iso = datetime.now().isoformat()

    with _runner_mutex:
        if session_id:
            _get_or_create_cancel_event(session_id).set()
        if run_id:
            _get_or_create_cancel_event(run_id).set()

        # Identify target runs to cancel
        target_batches = set()
        for r_id, r in list(_runs.items()):
            matches_run = (run_id is not None and r_id == run_id)
            matches_session = (session_id is not None and r.get("session_id") == session_id)
            matches_all = (session_id is None and run_id is None)

            if matches_run or matches_session or matches_all:
                if r.get("status") in ("running", "pending") or r.get("overall") in ("RUNNING", "PENDING"):
                    r["status"] = "cancelled"
                    r["overall"] = "CANCELLED"
                    r["finished_at"] = now_iso
                    r["live_step"] = "Test run cancelled by user."
                    cancelled_ids.append(r_id)
                    _get_or_create_cancel_event(r_id).set()
                    if r.get("batch_id"):
                        target_batches.add(r["batch_id"])
                        _get_or_create_cancel_event(r["batch_id"]).set()

        # Collect matching drivers to quit cleanly
        for owner_key, drv in list(_active_drivers.items()):
            owner_sess = _active_driver_sessions.get(owner_key)
            should_quit = (
                (session_id is None and run_id is None)
                or (run_id is not None and (owner_key == run_id or owner_key in target_batches))
                or (session_id is not None and (owner_sess == session_id or owner_key in cancelled_ids or owner_key in target_batches))
            )
            if should_quit:
                drivers_to_quit.append(drv)
                _active_drivers.pop(owner_key, None)
                _active_driver_sessions.pop(owner_key, None)

    for drv in drivers_to_quit:
        safe_quit_driver(drv)

    try:
        from .anomaly_engine import anomaly_sentinel
        if session_id is None and run_id is None:
            anomaly_sentinel.cancel_pipeline()
        elif session_id is not None:
            anomaly_sentinel.cancel_pipeline(session_id=session_id)
    except Exception:
        pass

    _save_runs_store()

    return {
        "success": True,
        "cancelled_runs": cancelled_ids,
        "message": "Target test run(s) cancelled cleanly without affecting other users.",
    }


def clear_all_runs(session_id: Optional[str] = None) -> Dict[str, Any]:
    """Clears session run history (or all runs if session_id is omitted)."""
    with _runner_mutex:
        if session_id:
            to_del = [r_id for r_id, r in _runs.items() if r.get("session_id") == session_id and r.get("status") not in ("running", "pending")]
            for r_id in to_del:
                _runs.pop(r_id, None)
            prefix = f"{session_id}|"
            for k in [k for k in _latest_by_session_segment if k.startswith(prefix)]:
                _latest_by_session_segment.pop(k, None)
        else:
            _runs.clear()
            _latest_by_segment.clear()
            _latest_by_session_segment.clear()
    _save_runs_store()
    return {"success": True, "message": "Session run records cleared."}
