import React, { useState, useEffect, useCallback, useContext, useMemo } from "react";
import {
  Box,
  Card,
  CardContent,
  Typography,
  Skeleton,
  ToggleButton,
  ToggleButtonGroup,
  Chip,
  Button,
} from "@mui/material";
import {
  ResponsiveContainer,
  AreaChart,
  Area,
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip as ChartTooltip,
} from "recharts";

// Import API service
import {
  fetchSecondarySalesTimeline,
  fetchSecondaryPlatformTrend,
} from "../../../api/secondarySalesService";
import { FilterContext } from "../../../utils/FilterContext";

const PLATFORM_PALETTE = [
  "#1e293b", "#0d9488", "#800020", "#d946ef",
  "#eab308", "#0284c7", "#f97316", "#6d28d9",
  "#16a34a", "#0369a1", "#581c87", "#ec4899",
  "#06b6d4", "#14b8a6", "#38bdf8", "#64748b",
  "#dc2626", "#4f46e5", "#059669", "#9333ea",
];

const formatCompactMetric = (val, isCurrency = true) => {
  const num = Number(val) || 0;
  const abs = Math.abs(num);
  const prefix = isCurrency ? "₹" : "";
  if (abs >= 1e7) return `${prefix}${(num / 1e7).toFixed(2)}CR`;
  if (abs >= 1e5) return `${prefix}${(num / 1e5).toFixed(2)}L`;
  if (abs >= 1e3) return `${prefix}${(num / 1e3).toFixed(1)}K`;
  return `${prefix}${num.toFixed(0)}`;
};

const formatAxisTick = (val, isCurrency = true, scaleMode = "auto") => {
  const num = Number(val) || 0;
  if (scaleMode === "indexed") return `${Math.round(num)}`;
  const abs = Math.abs(num);
  const prefix = isCurrency ? "₹" : "";
  if (abs >= 1e7) return `${prefix}${(num / 1e7).toFixed(1)}Cr`;
  if (abs >= 1e5) return `${prefix}${(num / 1e5).toFixed(1)}L`;
  if (abs >= 1e3) return `${prefix}${(num / 1e3).toFixed(0)}K`;
  return `${prefix}${num.toFixed(0)}`;
};

const hasPeriodFilter = (filters = {}) =>
  (Array.isArray(filters.fiscalYear) && filters.fiscalYear.length > 0) ||
  (Array.isArray(filters.quarter) && filters.quarter.length > 0);

export default function SecondaryDailyTracking({ timeStart, timeEnd, filters = {} }) {
  const filterCtx = useContext(FilterContext) || {};
  const { activeGranularity, minDate } = filterCtx;

  const [dailyMrpData, setDailyMrpData] = useState([]);
  const [loadingDaily, setLoadingDaily] = useState(false);

  // Card 2 (Platform Trend) independent controls
  const [platformGranularity, setPlatformGranularity] = useState(activeGranularity || "monthly");
  const [platformMetric, setPlatformMetric] = useState("MRP");
  const [scaleMode, setScaleMode] = useState("auto"); // "auto" | "zero" | "indexed"
  const [platformsMeta, setPlatformsMeta] = useState([]); // [{ name, total, label }]
  const [platformTimeline, setPlatformTimeline] = useState([]);
  const [selectedPlatforms, setSelectedPlatforms] = useState([]);
  const [loadingPlatform, setLoadingPlatform] = useState(false);

  // Keep Card 2 granularity synced when user changes top VIEW BY selector
  useEffect(() => {
    if (activeGranularity) {
      setPlatformGranularity(activeGranularity);
    }
  }, [activeGranularity]);

  // Calculate adaptive tick intervals based on data range
  const calculateTickInterval = useCallback((dataLength) => {
    if (!dataLength || dataLength <= 8) return 0;
    return Math.max(0, Math.floor(dataLength / 10));
  }, []);

  // Build shared overview filter params
  const buildOverviewFilterParams = useCallback(() => ({
    seller: filters.seller,
    platformName: filters.platformName,
    brand: filters.brand,
    subBrand: filters.subBrand,
    sku: filters.sku,
    sapCode: filters.sapCode,
    fiscalYear: filters.fiscalYear,
    quarter: filters.quarter,
  }), [filters]);

  // Card 1: Fetch overall MRP timeline
  useEffect(() => {
    let cancelled = false;
    setLoadingDaily(true);

    const params = {
      ...buildOverviewFilterParams(),
      metricType: "MRP",
      granularity: activeGranularity || "monthly",
      startDate: timeStart ? timeStart.format("YYYY-MM-DD") : undefined,
      endDate: timeEnd ? timeEnd.format("YYYY-MM-DD") : undefined,
    };

    fetchSecondarySalesTimeline(params)
      .then((response) => {
        if (cancelled) return;
        if (response?.success && Array.isArray(response.data) && response.data.length > 0) {
          setDailyMrpData(
            response.data.map((item) => {
              const value = parseFloat(item.value) || 0;
              return {
                day: item.month || item.date || item.label,
                val: value,
                label: formatCompactMetric(value, true),
              };
            })
          );
        } else {
          setDailyMrpData([]);
        }
      })
      .catch(() => {
        if (!cancelled) setDailyMrpData([]);
      })
      .finally(() => {
        if (!cancelled) setLoadingDaily(false);
      });

    return () => { cancelled = true; };
  }, [buildOverviewFilterParams, timeStart, timeEnd, activeGranularity]);

  // Effective date window for Card 2:
  // If Monthly view is chosen while timeStart..timeEnd covers only a single calendar month
  // (e.g. default 01-12-2026 - 08-12-2026) and no FY/Quarter filter restricts it,
  // expand back 6 months so monthly multi-platform trend lines always have a real curve.
  const effectivePlatformRange = useMemo(() => {
    if (!timeStart || !timeEnd) return { start: timeStart, end: timeEnd, expanded: false };
    if (
      platformGranularity === "monthly" &&
      timeStart.isSame(timeEnd, "month") &&
      !hasPeriodFilter(filters)
    ) {
      let expandedStart = timeEnd.subtract(5, "month").startOf("month");
      if (minDate && expandedStart.isBefore(minDate)) expandedStart = minDate;
      return { start: expandedStart, end: timeEnd, expanded: true };
    }
    return { start: timeStart, end: timeEnd, expanded: false };
  }, [timeStart, timeEnd, minDate, platformGranularity, filters]);

  // Card 2: Fetch real per-platform sales trend from ClickHouse
  useEffect(() => {
    let cancelled = false;
    setLoadingPlatform(true);

    const params = {
      ...buildOverviewFilterParams(),
      metricType: platformMetric,
      granularity: platformGranularity || "monthly",
      startDate: effectivePlatformRange.start ? effectivePlatformRange.start.format("YYYY-MM-DD") : undefined,
      endDate: effectivePlatformRange.end ? effectivePlatformRange.end.format("YYYY-MM-DD") : undefined,
    };

    fetchSecondaryPlatformTrend(params)
      .then((response) => {
        if (cancelled) return;
        const platforms = response?.data?.platforms || [];
        const timeline = response?.data?.timeline || [];
        setPlatformsMeta(platforms);
        setPlatformTimeline(timeline);

        // Preserve still-valid selections; default to top 5 platforms
        setSelectedPlatforms((prev) => {
          const availableNames = platforms.map((p) => p.name);
          if (availableNames.length === 0) return [];
          const kept = prev.filter((name) => availableNames.includes(name));
          if (kept.length > 0) return kept;
          return availableNames.slice(0, Math.min(5, availableNames.length));
        });
      })
      .catch(() => {
        if (!cancelled) {
          setPlatformsMeta([]);
          setPlatformTimeline([]);
          setSelectedPlatforms([]);
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingPlatform(false);
      });

    return () => { cancelled = true; };
  }, [buildOverviewFilterParams, effectivePlatformRange, platformMetric, platformGranularity]);

  // Stable platform color mapping based on sorted rank
  const platformColorMap = useMemo(() => {
    const map = {};
    platformsMeta.forEach((p, idx) => {
      map[p.name] = PLATFORM_PALETTE[idx % PLATFORM_PALETTE.length];
    });
    return map;
  }, [platformsMeta]);

  const visiblePlatforms = useMemo(
    () => platformsMeta.filter((p) => selectedPlatforms.includes(p.name)).map((p) => p.name),
    [platformsMeta, selectedPlatforms]
  );

  // Transform chart data for Indexed mode when selected, keeping raw values in `__raw` for tooltip
  const chartData = useMemo(() => {
    if (platformTimeline.length === 0) return [];
    if (scaleMode !== "indexed") return platformTimeline;

    const baseByPlatform = {};
    for (const pf of visiblePlatforms) {
      const firstPositive = platformTimeline.find((row) => (Number(row[pf]) || 0) > 0);
      baseByPlatform[pf] = firstPositive ? Number(firstPositive[pf]) : null;
    }

    return platformTimeline.map((row) => {
      const next = { month: row.month, __raw: row };
      for (const pf of visiblePlatforms) {
        const rawVal = Number(row[pf]) || 0;
        const base = baseByPlatform[pf];
        next[pf] = base && base > 0 ? Number(((rawVal / base) * 100).toFixed(1)) : 0;
      }
      return next;
    });
  }, [platformTimeline, visiblePlatforms, scaleMode]);

  // Dynamic Y-axis domain computed strictly from currently visible platforms
  const yDomain = useMemo(() => {
    if (chartData.length === 0 || visiblePlatforms.length === 0) return [0, "auto"];

    let minVal = Infinity;
    let maxVal = -Infinity;
    for (const row of chartData) {
      for (const pf of visiblePlatforms) {
        const v = Number(row[pf]);
        if (!Number.isFinite(v)) continue;
        if (v < minVal) minVal = v;
        if (v > maxVal) maxVal = v;
      }
    }

    if (!Number.isFinite(minVal) || !Number.isFinite(maxVal)) return [0, "auto"];
    if (scaleMode === "zero") {
      return [0, maxVal > 0 ? Math.ceil(maxVal * 1.08) : "auto"];
    }
    if (maxVal === minVal) {
      const low = Math.max(0, minVal * 0.85);
      const high = maxVal > 0 ? maxVal * 1.15 : 10;
      return [low, high];
    }
    const span = maxVal - minVal;
    const pad = span * 0.12;
    const lower = scaleMode === "indexed" ? Math.max(0, Math.floor(minVal - pad)) : Math.max(0, minVal - pad);
    const upper = scaleMode === "indexed" ? Math.ceil(maxVal + pad) : maxVal + pad;
    return [lower, upper];
  }, [chartData, visiblePlatforms, scaleMode]);

  const togglePlatform = (name) => {
    setSelectedPlatforms((prev) =>
      prev.includes(name) ? prev.filter((p) => p !== name) : [...prev, name]
    );
  };

  const selectPreset = (mode) => {
    const names = platformsMeta.map((p) => p.name);
    if (mode === "top5") setSelectedPlatforms(names.slice(0, 5));
    else if (mode === "excl1") setSelectedPlatforms(names.slice(1, Math.min(8, names.length)));
    else if (mode === "all") setSelectedPlatforms(names);
  };

  const card2Title =
    platformGranularity === "daily"
      ? "DAILY PLATFORM SALES TREND"
      : platformGranularity === "weekly"
      ? "WEEKLY PLATFORM SALES TREND"
      : "MONTHLY SALES TREND";

  return (
    <Box sx={{ width: "100%", mt: 4 }}>
      {/* SECTION HEADER */}
      <Box
        sx={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          borderBottom: "1px solid #e2e8f0",
          pb: 1.5,
          mb: 3,
        }}
      >
        <Box sx={{ display: "flex", alignItems: "center", gap: 1.5 }}>
          <Box
            sx={{
              width: 5,
              height: 24,
              backgroundColor: "#7c3aed",
              borderRadius: 1,
            }}
          />
          <Typography
            variant="h6"
            sx={{
              fontWeight: 800,
              color: "#1e293b",
              letterSpacing: "0.05em",
              fontFamily: "Roboto, sans-serif",
            }}
          >
            {activeGranularity === "daily"
              ? "SECONDARY DAILY TRACKING"
              : activeGranularity === "weekly"
              ? "SECONDARY WEEKLY TRACKING"
              : "SECONDARY MONTHLY TRACKING"}
          </Typography>
        </Box>
      </Box>

      {/* CARD 1: MRP SALES (DAILY / WEEKLY / MONTHLY HIGH-RESOLUTION AREA CHART) */}
      <Card
        sx={{
          borderRadius: 3,
          boxShadow: "0 1px 3px rgba(0,0,0,0.05)",
          border: "1px solid #f1f5f9",
          backgroundColor: "#fff",
          mb: 3,
        }}
      >
        <CardContent sx={{ p: 3 }}>
          <Typography sx={{ fontSize: "0.85rem", fontWeight: 800, color: "#1e293b", letterSpacing: "0.03em", mb: 2 }}>
            {activeGranularity === "daily"
              ? "MRP SALES (DAILY TREND)"
              : activeGranularity === "weekly"
              ? "MRP SALES (WEEKLY TREND)"
              : "MRP SALES (MONTHLY TREND)"}
          </Typography>

          {loadingDaily ? (
            <Skeleton variant="rounded" width="100%" height={300} sx={{ borderRadius: 2 }} />
          ) : dailyMrpData.length > 0 ? (
            <Box sx={{ width: "100%", height: 300 }}>
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={dailyMrpData} margin={{ top: 25, right: 15, left: 5, bottom: 40 }}>
                  <defs>
                    <linearGradient id="mrpDailyGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#7c3aed" stopOpacity={0.35} />
                      <stop offset="95%" stopColor="#7c3aed" stopOpacity={0.03} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#f1f5f9" />
                  <XAxis
                    dataKey="day"
                    tick={{ fontSize: 10, fill: "#475569", fontWeight: 700 }}
                    interval={calculateTickInterval(dailyMrpData.length)}
                    axisLine={{ stroke: "#e2e8f0" }}
                    tickLine={false}
                    angle={dailyMrpData.length > 10 ? -45 : 0}
                    textAnchor={dailyMrpData.length > 10 ? "end" : "middle"}
                    height={45}
                  />
                  <YAxis
                    tickFormatter={(val) => formatAxisTick(val, true, "zero")}
                    tick={{ fontSize: 9.5, fill: "#64748b" }}
                    axisLine={false}
                    tickLine={false}
                    width={54}
                    domain={[0, "auto"]}
                  />
                  <ChartTooltip
                    content={({ active, payload, label }) => {
                      if (active && payload && payload.length) {
                        const data = payload[0].payload;
                        return (
                          <Box sx={{ backgroundColor: "#fff", p: 1.5, border: "1px solid #e2e8f0", borderRadius: 2, boxShadow: "0 4px 12px rgba(0,0,0,0.1)" }}>
                            <Typography sx={{ fontSize: "0.75rem", fontWeight: 800, color: "#1e293b" }}>
                              {label}
                            </Typography>
                            <Typography sx={{ fontSize: "0.72rem", fontWeight: 700, color: "#7c3aed" }}>
                              MRP Sales: {data.label}
                            </Typography>
                          </Box>
                        );
                      }
                      return null;
                    }}
                  />
                  <Area
                    type="monotone"
                    dataKey="val"
                    stroke="#6d28d9"
                    strokeWidth={2.5}
                    fillOpacity={1}
                    fill="url(#mrpDailyGrad)"
                    dot={dailyMrpData.length <= 35 ? { r: 2.5, fill: "#6d28d9" } : false}
                    activeDot={{ r: 5 }}
                  />
                </AreaChart>
              </ResponsiveContainer>
            </Box>
          ) : (
            <Box sx={{ display: "flex", alignItems: "center", justifyContent: "center", height: 300 }}>
              <Typography sx={{ fontSize: "0.85rem", color: "#94a3b8" }}>No data available</Typography>
            </Box>
          )}
        </CardContent>
      </Card>

      {/* CARD 2: FLEXIBLE PLATFORM SALES TREND (REAL DATA, INTERACTIVE PLATFORMS & SCALE) */}
      <Card
        sx={{
          borderRadius: 3,
          boxShadow: "0 1px 3px rgba(0,0,0,0.05)",
          border: "1px solid #f1f5f9",
          backgroundColor: "#fff",
        }}
      >
        <CardContent sx={{ p: 3 }}>
          {/* Header with flexible controls */}
          <Box sx={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 1.5, mb: 1.8 }}>
            <Box sx={{ display: "flex", alignItems: "center", gap: 1, flexWrap: "wrap" }}>
              <Typography sx={{ fontSize: "0.85rem", fontWeight: 800, color: "#1e293b", letterSpacing: "0.03em" }}>
                {card2Title}
              </Typography>
              {effectivePlatformRange.expanded && effectivePlatformRange.start && effectivePlatformRange.end && (
                <Chip
                  size="small"
                  label={`${effectivePlatformRange.start.format("MMM YY")} – ${effectivePlatformRange.end.format("MMM YY")} (6M)`}
                  sx={{ height: 20, fontSize: "0.65rem", fontWeight: 700, bgcolor: "#f1f5f9", color: "#475569" }}
                />
              )}
            </Box>

            <Box sx={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 1 }}>
              {/* Granularity Toggle */}
              <ToggleButtonGroup
                value={platformGranularity}
                exclusive
                onChange={(_, v) => v && setPlatformGranularity(v)}
                size="small"
                sx={{
                  background: "#f8fafc",
                  borderRadius: 1.5,
                  p: "2px",
                  border: "1px solid rgba(0,0,0,0.06)",
                  "& .MuiToggleButtonGroup-grouped": {
                    border: "none !important",
                    borderRadius: "5px !important",
                    px: 1.2,
                    py: 0.35,
                    textTransform: "none",
                    fontWeight: 700,
                    fontSize: "0.68rem",
                    color: "#64748b",
                    "&.Mui-selected": {
                      background: "#1e293b",
                      color: "#fff",
                    },
                  },
                }}
              >
                <ToggleButton value="daily">Daily</ToggleButton>
                <ToggleButton value="weekly">Weekly</ToggleButton>
                <ToggleButton value="monthly">Monthly</ToggleButton>
              </ToggleButtonGroup>

              {/* Y-Axis Scale Mode Toggle */}
              <ToggleButtonGroup
                value={scaleMode}
                exclusive
                onChange={(_, v) => v && setScaleMode(v)}
                size="small"
                sx={{
                  background: "#f8fafc",
                  borderRadius: 1.5,
                  p: "2px",
                  border: "1px solid rgba(0,0,0,0.06)",
                  "& .MuiToggleButtonGroup-grouped": {
                    border: "none !important",
                    borderRadius: "5px !important",
                    px: 1.2,
                    py: 0.35,
                    textTransform: "none",
                    fontWeight: 700,
                    fontSize: "0.68rem",
                    color: "#64748b",
                    "&.Mui-selected": {
                      background: "#6366f1",
                      color: "#fff",
                    },
                  },
                }}
              >
                <ToggleButton value="auto">Auto Fit</ToggleButton>
                <ToggleButton value="zero">Zero Base</ToggleButton>
                <ToggleButton value="indexed">Indexed (100)</ToggleButton>
              </ToggleButtonGroup>

              {/* Metric Toggle */}
              <ToggleButtonGroup
                value={platformMetric}
                exclusive
                onChange={(_, v) => v && setPlatformMetric(v)}
                size="small"
                sx={{
                  background: "#f8fafc",
                  borderRadius: 1.5,
                  p: "2px",
                  border: "1px solid rgba(0,0,0,0.06)",
                  "& .MuiToggleButtonGroup-grouped": {
                    border: "none !important",
                    borderRadius: "5px !important",
                    px: 1.2,
                    py: 0.35,
                    textTransform: "none",
                    fontWeight: 700,
                    fontSize: "0.68rem",
                    color: "#64748b",
                    "&.Mui-selected": {
                      background: "#1e293b",
                      color: "#fff",
                    },
                  },
                }}
              >
                <ToggleButton value="MRP">MRP Sales</ToggleButton>
                <ToggleButton value="Units">Units</ToggleButton>
              </ToggleButtonGroup>
            </Box>
          </Box>

          {/* Interactive Clickable Platform Pills + Quick Presets */}
          {platformsMeta.length > 0 && (
            <Box sx={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 0.8, mb: 2 }}>
              <Box sx={{ display: "flex", alignItems: "center", gap: 0.5, mr: 0.8 }}>
                <Button
                  size="small"
                  onClick={() => selectPreset("top5")}
                  sx={{ minWidth: 0, px: 1, py: 0.2, fontSize: "0.65rem", fontWeight: 700, textTransform: "none", bgcolor: "#f1f5f9", color: "#334155", borderRadius: 1 }}
                >
                  Top 5
                </Button>
                {platformsMeta.length > 1 && (
                  <Button
                    size="small"
                    onClick={() => selectPreset("excl1")}
                    sx={{ minWidth: 0, px: 1, py: 0.2, fontSize: "0.65rem", fontWeight: 700, textTransform: "none", bgcolor: "#eef2ff", color: "#4f46e5", borderRadius: 1 }}
                  >
                    Excl. {platformsMeta[0].name}
                  </Button>
                )}
                <Button
                  size="small"
                  onClick={() => selectPreset("all")}
                  sx={{ minWidth: 0, px: 1, py: 0.2, fontSize: "0.65rem", fontWeight: 700, textTransform: "none", bgcolor: "#f1f5f9", color: "#334155", borderRadius: 1 }}
                >
                  All
                </Button>
              </Box>

              {platformsMeta.map((p) => {
                const active = selectedPlatforms.includes(p.name);
                const color = platformColorMap[p.name] || "#64748b";
                return (
                  <Box
                    key={p.name}
                    onClick={() => togglePlatform(p.name)}
                    onDoubleClick={() => setSelectedPlatforms([p.name])}
                    title="Click to toggle, double-click to isolate"
                    sx={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 0.6,
                      px: 1,
                      py: 0.35,
                      borderRadius: "999px",
                      cursor: "pointer",
                      userSelect: "none",
                      border: active ? `1px solid ${color}` : "1px solid #e2e8f0",
                      backgroundColor: active ? "#f8fafc" : "#fff",
                      opacity: active ? 1 : 0.45,
                      transition: "all 0.15s ease",
                      "&:hover": { opacity: 1, borderColor: color },
                    }}
                  >
                    <Box sx={{ width: 7, height: 7, borderRadius: "50%", backgroundColor: color, flexShrink: 0 }} />
                    <Typography sx={{ fontSize: "0.68rem", fontWeight: active ? 700 : 500, color: active ? "#1e293b" : "#64748b" }}>
                      {p.name}
                    </Typography>
                  </Box>
                );
              })}
            </Box>
          )}

          <Box sx={{ width: "100%", height: 340 }}>
            {loadingPlatform ? (
              <Skeleton variant="rounded" width="100%" height={340} sx={{ borderRadius: 2 }} />
            ) : chartData.length > 0 && visiblePlatforms.length > 0 ? (
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={chartData} margin={{ top: 20, right: 18, left: 5, bottom: 25 }}>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#f1f5f9" />
                  <XAxis
                    dataKey="month"
                    tick={{ fontSize: 9.5, fill: "#475569", fontWeight: 600 }}
                    interval={calculateTickInterval(chartData.length)}
                    angle={chartData.length > 12 ? -35 : 0}
                    textAnchor={chartData.length > 12 ? "end" : "middle"}
                    height={chartData.length > 12 ? 48 : 30}
                    axisLine={{ stroke: "#e2e8f0" }}
                    tickLine={false}
                  />
                  <YAxis
                    tickFormatter={(val) => formatAxisTick(val, platformMetric === "MRP", scaleMode)}
                    tick={{ fontSize: 9.5, fill: "#64748b" }}
                    axisLine={false}
                    tickLine={false}
                    width={54}
                    domain={yDomain}
                  />
                  <ChartTooltip
                    content={({ active, payload, label }) => {
                      if (!active || !payload || !payload.length) return null;
                      const rawRow = payload[0]?.payload?.__raw || payload[0]?.payload || {};
                      const sorted = [...payload].sort((a, b) => (parseFloat(b.value) || 0) - (parseFloat(a.value) || 0));
                      return (
                        <Box sx={{ backgroundColor: "#fff", p: 1.5, border: "1px solid #e2e8f0", borderRadius: 2, boxShadow: "0 4px 12px rgba(0,0,0,0.12)", maxHeight: 260, overflowY: "auto" }}>
                          <Typography sx={{ fontSize: "0.75rem", fontWeight: 800, color: "#1e293b", mb: 0.6 }}>
                            {label}
                          </Typography>
                          {sorted.map((entry) => {
                            const rawVal = parseFloat(rawRow[entry.dataKey]) || 0;
                            const formatted = formatCompactMetric(rawVal, platformMetric === "MRP");
                            const idxVal = scaleMode === "indexed" ? ` (${entry.value})` : "";
                            return (
                              <Typography key={entry.dataKey} sx={{ fontSize: "0.7rem", fontWeight: 700, color: entry.color, lineHeight: 1.45 }}>
                                {entry.dataKey}: {formatted}{idxVal}
                              </Typography>
                            );
                          })}
                        </Box>
                      );
                    }}
                  />
                  {visiblePlatforms.map((pfName, idx) => {
                    const color = platformColorMap[pfName] || "#64748b";
                    return (
                      <Line
                        key={pfName}
                        type="monotone"
                        dataKey={pfName}
                        stroke={color}
                        strokeWidth={idx === 0 ? 2.5 : 2}
                        dot={chartData.length <= 24 ? { r: 3, fill: color } : false}
                        activeDot={{ r: 5 }}
                        connectNulls
                      />
                    );
                  })}
                </LineChart>
              </ResponsiveContainer>
            ) : (
              <Box sx={{ display: "flex", alignItems: "center", justifyContent: "center", height: "100%" }}>
                <Typography sx={{ fontSize: "0.85rem", color: "#94a3b8" }}>
                  {platformsMeta.length > 0 && visiblePlatforms.length === 0
                    ? "Select at least one platform above to display its trend"
                    : "No platform trend data available for the selected filters"}
                </Typography>
              </Box>
            )}
          </Box>
        </CardContent>
      </Card>
    </Box>
  );
}
