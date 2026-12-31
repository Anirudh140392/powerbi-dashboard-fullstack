import React from "react";
import { useLocation } from "react-router-dom";
import {
  Box,
  Typography,
  IconButton,
  Button,
  Autocomplete,
  TextField,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  Divider,
  Checkbox,
  Skeleton,
  Tooltip,
} from "@mui/material";

import {
  ArrowBack as ArrowBackIcon,
  Menu as MenuIcon,
} from "@mui/icons-material";

import ArrowForwardIcon from "@mui/icons-material/ArrowForward";

import { DatePicker } from "@mui/x-date-pickers/DatePicker";
import { AppThemeContext } from "../../utils/ThemeContext";
import { FilterContext } from "../../utils/FilterContext";
import DateRangeComparePicker from "./DateRangeComparePicker";

import { ChevronDown, ChevronUp, Search, SlidersHorizontal, X, Layers, Monitor, LayoutGrid, Tag, MapPin, Hash, Type, Info, ListFilter, RotateCcw, Store } from "lucide-react";
import { motion, AnimatePresence } from "framer-motion";
import CustomHeaderDropdown from "./CustomHeaderDropdown";
import axiosInstance from "../../api/axiosInstance";
import { useSocket } from "../../utils/SocketContext";
import dayjs from "dayjs";
import DarkStoreCountModal from "../ControlTower/WatchTower/DarkStoreCountModal";

// Route → ClickHouse table for max date lookup
const ROUTE_TABLE_MAP = {
  "/watch-tower": "rb_pdp_olap",
  "/market-share": "rb_ms_olap",
  "/visibility-anlysis": "rb_kw_olap",
  "/availability-analysis": "rb_pdp_olap",
  "/on-shelf-availability": "rb_pdp_olap",
  "/pricing-analysis": "rb_pdp_olap",
  "/performance-marketing": "rb_pm_olap",
  "/inventory": "rb_pdp_olap",
  "/content-score": "tb_content_score_data",
  "/scheduled-reports": "rb_pdp_olap",
  "/download-report": "rb_pdp",
  "/geo-intelligence": "rb_pdp_olap",
  "/insights": "rb_pdp_olap",
  "/sales": "rb_pdp_olap",
  "/volume-cohort": "rb_pdp_olap",
  "/primary-overview": "rb_pdp_olap",
  "/secondary-overview": "rb_pdp_olap",
  "/review-rating": "rb_review_olap",
};

function getTableForRoute(pathname) {
  if (ROUTE_TABLE_MAP[pathname]) return ROUTE_TABLE_MAP[pathname];
  for (const [route, table] of Object.entries(ROUTE_TABLE_MAP)) {
    if (pathname.startsWith(route)) return table;
  }
  return "rb_pdp_olap";
}

/* ═══════════════════════════════════════════════════════════════════
   WATCH TOWER FILTER MODAL — sidebar tabs + checkbox panel
   ═══════════════════════════════════════════════════════════════════ */
const FILTER_TABS = [
  { key: "channel", label: "Channel", icon: Layers },
  { key: "platform", label: "Platform", icon: Monitor },
  { key: "category", label: "Category", icon: LayoutGrid },
  { key: "brand", label: "Brand", icon: Tag },
  { key: "location", label: "City", icon: MapPin },
  { key: "msl", label: "Top SKU", icon: Hash },
];

const getModalDateParams = (timeStart, timeEnd, datesFetched = true) => {
  const startDate = datesFetched && timeStart ? dayjs(timeStart).format("YYYY-MM-DD") : undefined;
  const endDate = datesFetched && timeEnd ? dayjs(timeEnd).format("YYYY-MM-DD") : undefined;
  return {
    startDate,
    endDate,
    dateParams: startDate && endDate ? { startDate, endDate } : {},
  };
};

function WatchTowerFilterModal({
  open, onClose, hideChannelPlatform = false,
  channels, selectedChannel, setSelectedChannel,
  platforms, platform, setPlatform,
  categories, selectedCategory, setSelectedCategory,
  brands, selectedBrand, setSelectedBrand,
  states = [], selectedState = "All", setSelectedState,
  locations = [], selectedLocation, setSelectedLocation,
  isBusinessOverview = false,
  msls = [], selectedMsl, setSelectedMsl,
  sapCodes = [], selectedSapCode = "All", setSelectedSapCode,
  subBrands = [], selectedSubBrand = "All", setSelectedSubBrand,
  timeStart, timeEnd, datesFetched = true,
}) {
  const isDrlUser = React.useMemo(() => {
    try {
      const u = JSON.parse(sessionStorage.getItem('user') || sessionStorage.getItem('kiryana_user') || '{}');
      return u?.dbName?.toLowerCase() === 'drl';
    } catch (e) {
      return false;
    }
  }, []);

  const hasRestrictedPlatforms = React.useMemo(() => {
    try {
      const storedUser = JSON.parse(sessionStorage.getItem('user') || sessionStorage.getItem('kiryana_user') || '{}');
      const tabPerms = storedUser?.tabPermissions || {};
      return Object.keys(tabPerms).some(
        key => key.startsWith('platform_') && tabPerms[key] === false
      );
    } catch (_) {
      return false;
    }
  }, []);

  const [activeTab, setActiveTab] = React.useState(hideChannelPlatform ? "category" : "channel");
  const [searchTerm, setSearchTerm] = React.useState("");

  // ─── Draft (local) state — never touches FilterContext until Apply ───
  const [draftChannel, setDraftChannel] = React.useState(selectedChannel);
  const [draftPlatform, setDraftPlatform] = React.useState(platform);
  const [draftCategory, setDraftCategory] = React.useState(selectedCategory);
  const [draftBrand, setDraftBrand] = React.useState(selectedBrand);
  const [draftState, setDraftState] = React.useState(selectedState);
  const [draftLocation, setDraftLocation] = React.useState(selectedLocation);
  const [draftMsl, setDraftMsl] = React.useState(selectedMsl);
  const [draftSapCode, setDraftSapCode] = React.useState(selectedSapCode);
  const [draftSubBrand, setDraftSubBrand] = React.useState(selectedSubBrand);

  // ─── Local option lists (cascaded from draft selections) ───
  const [localPlatforms, setLocalPlatforms] = React.useState(platforms);
  const [localCategories, setLocalCategories] = React.useState(categories);
  const [localBrands, setLocalBrands] = React.useState(brands);
  const [localStates, setLocalStates] = React.useState(states);
  const [localLocations, setLocalLocations] = React.useState(locations);
  const [localMsls, setLocalMsls] = React.useState(msls);
  const [localSapCodes, setLocalSapCodes] = React.useState(sapCodes);
  const [localSubBrands, setLocalSubBrands] = React.useState(subBrands);

  React.useEffect(() => {
    if (sapCodes && sapCodes.length > 0) {
      setLocalSapCodes(sapCodes);
    }
  }, [sapCodes]);

  React.useEffect(() => {
    if (subBrands && subBrands.length > 0) {
      setLocalSubBrands(subBrands);
    }
  }, [subBrands]);

  const availableTabs = React.useMemo(() => {
    const tabs = [
      { key: "channel", label: "Channel", icon: Layers },
      { key: "platform", label: "Platform", icon: Monitor },
      { key: "category", label: "Category", icon: LayoutGrid },
      { key: "brand", label: "Brand", icon: Tag },
    ];
    if (localSubBrands && localSubBrands.length > 0) {
      tabs.push({ key: "subBrand", label: "Sub Brand", icon: Tag });
    }
    // tabs.push({ key: "state", label: "State", icon: MapPin }); // Hidden for now as requested
    tabs.push({ key: "location", label: "City", icon: MapPin });
    tabs.push({ key: "msl", label: "Top SKU", icon: Hash });

    if (hideChannelPlatform) {
      return tabs.filter(t => t.key !== "channel" && t.key !== "platform");
    }
    return tabs;
  }, [hideChannelPlatform, localSubBrands]);

  // Sync drafts + local options from context every time the modal opens
  React.useEffect(() => {
    if (open) {
      setDraftChannel(selectedChannel);
      setDraftPlatform(platform);
      setDraftCategory(selectedCategory);
      setDraftBrand(selectedBrand);
      setDraftState(selectedState);
      setDraftLocation(selectedLocation);
      setDraftMsl(selectedMsl);
      setDraftSapCode(selectedSapCode);
      setDraftSubBrand(selectedSubBrand);
      setLocalPlatforms(platforms);
      setLocalCategories(categories);
      setLocalBrands(brands);
      setLocalStates(states);
      setLocalLocations(locations);
      setLocalMsls(msls);
      setLocalSapCodes(sapCodes);
      setLocalSubBrands(subBrands);
      setActiveTab(hideChannelPlatform ? "category" : "channel");
      setSearchTerm("");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, hideChannelPlatform]);

  const { startDate: wtStartStr, endDate: wtEndStr } = getModalDateParams(timeStart, timeEnd, datesFetched);

  // ─── CASCADE: Fetch cascaded filter options when any draft filter or time period changes ───
  React.useEffect(() => {
    if (!open || !datesFetched) return;

    // Convert draft values to comma-separated lowercase params
    const getParam = (val) => {
      if (!val || val === "All") return undefined;
      return Array.isArray(val) ? val.join(",").toLowerCase() : val.toLowerCase();
    };

    const params = {
      channel: getParam(draftChannel),
      platform: getParam(draftPlatform),
      category: getParam(draftCategory),
      brand: getParam(draftBrand),
      state: getParam(draftState),
      location: getParam(draftLocation),
      subBrand: getParam(draftSubBrand),
      ...(wtStartStr && wtEndStr ? { startDate: wtStartStr, endDate: wtEndStr } : {}),
    };

    axiosInstance.get("/watchtower/cascaded-filters", { params })
      .then(res => {
        if (res.data) {
          const { platforms: newPlatforms, categories: newCategories, brands: newBrands, states: newStates, locations: newLocations } = res.data;

          if (newPlatforms && Array.isArray(newPlatforms)) {
            setLocalPlatforms(newPlatforms);
            setDraftPlatform(prev => {
              if (prev === "All") return "All";
              const currList = Array.isArray(prev) ? prev : [prev];
              if (currList.length === 0 || (currList.length === 1 && !currList[0])) return [];
              const valid = currList.filter(p => newPlatforms.some(np => np.toLowerCase() === p.toLowerCase()));
              const newValue = valid.length === 0 ? "All" : (valid.length === newPlatforms.length ? "All" : (valid.length === 1 ? valid[0] : valid));
              return JSON.stringify(prev) === JSON.stringify(newValue) ? prev : newValue;
            });
          }

          if (newCategories && Array.isArray(newCategories)) {
            const cleanCats = newCategories.filter(c => c !== "All" && c !== "Others");
            setLocalCategories(cleanCats);
            setDraftCategory(prev => {
              if (prev === "All") return "All";
              const currList = Array.isArray(prev) ? prev : [prev];
              if (currList.length === 0 || (currList.length === 1 && !currList[0])) return [];
              const valid = currList.filter(c => cleanCats.some(nc => nc.toLowerCase() === c.toLowerCase()));
              const newValue = valid.length === 0 ? "All" : (valid.length === cleanCats.length ? "All" : (valid.length === 1 ? valid[0] : valid));
              return JSON.stringify(prev) === JSON.stringify(newValue) ? prev : newValue;
            });
          }

          if (newBrands && Array.isArray(newBrands)) {
            setLocalBrands(newBrands);
            setDraftBrand(prev => {
              if (prev === "All") return "All";
              const currList = Array.isArray(prev) ? prev : [prev];
              if (currList.length === 0 || (currList.length === 1 && !currList[0])) return [];
              const valid = currList.filter(b => newBrands.some(nb => nb.toLowerCase() === b.toLowerCase()));
              const newValue = valid.length === 0 ? "All" : (valid.length === newBrands.length ? "All" : (valid.length === 1 ? valid[0] : valid));
              return JSON.stringify(prev) === JSON.stringify(newValue) ? prev : newValue;
            });
          }

          if (newStates && Array.isArray(newStates)) {
            setLocalStates(newStates);
            setDraftState(prev => {
              if (prev === "All") return "All";
              const currList = Array.isArray(prev) ? prev : [prev];
              if (currList.length === 0 || (currList.length === 1 && !currList[0])) return [];
              const valid = currList.filter(s => newStates.some(ns => ns.toLowerCase() === s.toLowerCase()));
              const newValue = valid.length === 0 ? "All" : (valid.length === newStates.length ? "All" : (valid.length === 1 ? valid[0] : valid));
              return JSON.stringify(prev) === JSON.stringify(newValue) ? prev : newValue;
            });
          }

          if (newLocations && Array.isArray(newLocations)) {
            setLocalLocations(newLocations);
            setDraftLocation(prev => {
              if (prev === "All") return "All";
              const currList = Array.isArray(prev) ? prev : [prev];
              if (currList.length === 0 || (currList.length === 1 && !currList[0])) return [];
              const valid = currList.filter(l => newLocations.some(nl => nl.toLowerCase() === l.toLowerCase()));
              const newValue = valid.length === 0 ? "All" : (valid.length === newLocations.length ? "All" : (valid.length === 1 ? valid[0] : valid));
              return JSON.stringify(prev) === JSON.stringify(newValue) ? prev : newValue;
            });
          }

          if (res.data.subBrands && Array.isArray(res.data.subBrands)) {
            setLocalSubBrands(res.data.subBrands);
          }
        }
      })
      .catch((err) => {
        console.error("Failed to fetch cascaded filters:", err);
      });
  }, [draftChannel, draftPlatform, draftCategory, draftBrand, draftState, draftLocation, draftSubBrand, open, datesFetched, wtStartStr, wtEndStr]);

  // CASCADE: draftPlatform, draftCategory, draftBrand → sapCodes
  React.useEffect(() => {
    if (!open || !isDrlUser || !datesFetched) return;

    const params = wtStartStr && wtEndStr ? { startDate: wtStartStr, endDate: wtEndStr } : {};
    if (draftPlatform && draftPlatform !== "All") {
      params.platform = Array.isArray(draftPlatform) ? draftPlatform.join(",") : draftPlatform;
    }
    if (draftCategory && draftCategory !== "All") {
      params.category = Array.isArray(draftCategory) ? draftCategory.join(",") : draftCategory;
    }
    if (draftBrand && draftBrand !== "All") {
      params.brand = Array.isArray(draftBrand) ? draftBrand.join(",") : draftBrand;
    }

    axiosInstance.get("/watchtower/products-with-sap", { params })
      .then(res => {
        if (res.data && Array.isArray(res.data) && res.data.length > 0) {
          const codes = [...new Set(res.data.map(p => p.sapCode || p.webPid).filter(Boolean))];
          if (codes.length > 0) {
            setLocalSapCodes(codes);
            setDraftSapCode(prev => {
              if (prev === "All" || (Array.isArray(prev) && prev.includes("All"))) return "All";
              const currList = Array.isArray(prev) ? prev : [prev];
              const valid = currList.filter(s => codes.includes(s));
              if (valid.length === 0) return (Array.isArray(prev) && prev.length === 0) ? [] : "All";
              return valid.length === codes.length ? "All" : (valid.length === 1 ? valid[0] : valid);
            });
          }
        }
      })
      .catch(() => { });
  }, [draftPlatform, draftCategory, draftBrand, open, isDrlUser, datesFetched, wtStartStr, wtEndStr]);

  // Reset search when tab changes
  React.useEffect(() => { setSearchTerm(""); }, [activeTab]);

  // map tab key → { options (local), draftValue, setDraft }
  const tabConfig = {
    channel: { options: channels, value: draftChannel, onChange: setDraftChannel },
    platform: { options: localPlatforms.filter(p => p !== 'All'), value: draftPlatform, onChange: setDraftPlatform },
    category: { options: localCategories, value: draftCategory, onChange: setDraftCategory },
    brand: { options: localBrands, value: draftBrand, onChange: setDraftBrand },
    subBrand: { options: localSubBrands, value: draftSubBrand, onChange: setDraftSubBrand },
    state: { options: localStates, value: draftState, onChange: setDraftState },
    location: { options: localLocations, value: draftLocation, onChange: setDraftLocation },
    msl: { options: localMsls, value: draftMsl, onChange: setDraftMsl },
    sapCode: { options: localSapCodes, value: draftSapCode, onChange: setDraftSapCode },
  };

  const { options, value, onChange } = tabConfig[activeTab] || { options: [], value: "All", onChange: () => {} };

  // normalise value → array (mapping lowercase values to options casing)
  const getSelected = (v, opts) => {
    if (v === "All" || (Array.isArray(v) && v.includes("All"))) return [...opts];
    const rawList = Array.isArray(v) ? v : (v ? [v] : []);
    return rawList.map(val => {
      const match = opts.find(o => typeof o === 'string' && typeof val === 'string' ? o.toLowerCase() === val.toLowerCase() : o === val);
      return match || val;
    });
  };

  const selected = getSelected(value, options);

  const filteredOptions = options.filter(o => o.toLowerCase().includes(searchTerm.toLowerCase()));

  const toggle = (opt) => {
    let next;
    const exists = selected.some(s => typeof s === 'string' && typeof opt === 'string' ? s.toLowerCase() === opt.toLowerCase() : s === opt);
    if (exists) {
      next = selected.filter(s => !(typeof s === 'string' && typeof opt === 'string' ? s.toLowerCase() === opt.toLowerCase() : s === opt) && s !== "All");
    } else {
      next = [...selected.filter(s => s !== "All"), opt];
    }
    if (next.length === options.length && options.length > 0) {
      onChange(hasRestrictedPlatforms && !isBusinessOverview && activeTab === "platform" ? next : "All");
    } else {
      onChange(next);
    }
  };

  const selectAll = () => onChange(hasRestrictedPlatforms && !isBusinessOverview && activeTab === "platform" ? options : "All");
  const clearAll = () => onChange([]);

  const tabMeta = availableTabs.find(t => t.key === activeTab);

  // count selected for a given filter key (draft-based)
  const countFor = (key) => {
    const cfg = tabConfig[key];
    if (!cfg) return 0;
    const v = cfg.value;
    const opts = cfg.options;
    if (v === "All" || (Array.isArray(v) && v.includes("All"))) return 0;
    if (Array.isArray(v) && v.length === opts.length && opts.length > 0) return 0;
    if (Array.isArray(v)) return v.length;
    if (v) return 1;
    return 0;
  };

  // ─── APPLY: commit all drafts to FilterContext (triggers API calls) ───
  const handleApply = () => {
    const normalize = (val) => {
      if (!val || val === "All") return val;
      if (Array.isArray(val)) return val.map(v => typeof v === 'string' ? v.toLowerCase() : v);
      return typeof val === 'string' ? val.toLowerCase() : val;
    };

    if (!hideChannelPlatform) {
      setSelectedChannel(normalize(draftChannel));
      let finalPlatform = draftPlatform;
      if (hasRestrictedPlatforms && !isBusinessOverview && (finalPlatform === "All" || (Array.isArray(finalPlatform) && finalPlatform.includes("All")))) {
        finalPlatform = localPlatforms.filter(p => p !== 'All');
      }
      setPlatform(normalize(finalPlatform));
    }
    setSelectedCategory(normalize(draftCategory));
    setSelectedBrand(normalize(draftBrand));
    if (setSelectedState) setSelectedState(normalize(draftState));
    if (setSelectedLocation) setSelectedLocation(normalize(draftLocation));
    if (setSelectedMsl) setSelectedMsl(normalize(draftMsl));
    if (setSelectedSapCode) setSelectedSapCode(draftSapCode);
    if (setSelectedSubBrand) setSelectedSubBrand(normalize(draftSubBrand));
    onClose();
  };

  // ─── CANCEL: discard drafts ───
  const handleCancel = () => {
    onClose();
  };

  // ─── RESET ALL: set all drafts to "All" (not yet committed) ───
  const handleResetAll = () => {
    if (!hideChannelPlatform) {
      setDraftChannel("All");
      setDraftPlatform(hasRestrictedPlatforms && !isBusinessOverview ? localPlatforms.filter(p => p !== 'All') : "All");
    }
    setDraftCategory("All");
    setDraftBrand("All");
    setDraftState("All");
    setDraftLocation("All");
    setDraftMsl("All");
    setDraftSapCode("All");
    setDraftSubBrand("All");
    setSearchTerm("");
  };

  // total active filter count across all tabs
  const totalActiveCount = availableTabs.reduce((sum, t) => sum + countFor(t.key), 0);

  return (
    <Dialog
      open={open}
      onClose={handleCancel}
      maxWidth="md"
      fullWidth
      PaperProps={{
        sx: {
          borderRadius: "18px",
          boxShadow: "0 30px 60px -15px rgba(0,0,0,0.22), 0 0 0 1px rgba(0,0,0,0.04)",
          overflow: "hidden",
          height: "540px",
          display: "flex",
          flexDirection: "column",
          background: "#fff",
        }
      }}
    >
      {/* ── BODY: sidebar + content ── */}
      <Box sx={{ display: "flex", flex: 1, minHeight: 0 }}>

        {/* LEFT SIDEBAR */}
        <Box
          sx={{
            width: 230,
            flexShrink: 0,
            background: "linear-gradient(180deg, #f8fafc 0%, #f1f5f9 100%)",
            borderRight: "1px solid #e2e8f0",
            display: "flex",
            flexDirection: "column",
          }}
        >
          {/* Sidebar header */}
          <Box
            sx={{
              px: 2.5, pt: 2.5, pb: 2,
              background: "linear-gradient(135deg, #1e3a5f 0%, #2563eb 100%)",
              display: "flex",
              alignItems: "center",
              gap: 1.2,
            }}
          >
            <Box
              sx={{
                width: 32, height: 32,
                borderRadius: "10px",
                background: "rgba(255,255,255,0.18)",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                backdropFilter: "blur(8px)",
              }}
            >
              <SlidersHorizontal size={16} color="white" />
            </Box>
            <Box>
              <Typography
                sx={{
                  fontSize: "0.95rem", fontWeight: 700,
                  color: "white",
                  fontFamily: "'Inter', 'Roboto', sans-serif",
                  lineHeight: 1.2,
                }}
              >
                Filters
              </Typography>
              <Typography
                sx={{
                  fontSize: "0.65rem", fontWeight: 500,
                  color: "rgba(255,255,255,0.7)",
                  fontFamily: "'Inter', 'Roboto', sans-serif",
                }}
              >
                {totalActiveCount > 0 ? `${totalActiveCount} active` : "None active"}
              </Typography>
            </Box>
          </Box>

          {/* Tabs */}
          <Box sx={{ pt: 1.5, pb: 1, flex: 1, overflowY: "auto" }}>
            {availableTabs.map(tab => {
              const isActive = activeTab === tab.key;
              const cnt = countFor(tab.key);
              const TabIcon = tab.icon;
              return (
                <Box
                  key={tab.key}
                  onClick={() => setActiveTab(tab.key)}
                  sx={{
                    mx: 1, mb: 0.5, px: 1.8, py: 1.3,
                    cursor: "pointer",
                    display: "flex",
                    alignItems: "center",
                    gap: 1.2,
                    borderRadius: "10px",
                    bgcolor: isActive ? "white" : "transparent",
                    color: isActive ? "#1e3a5f" : "#64748b",
                    fontWeight: isActive ? 700 : 500,
                    fontSize: "0.85rem",
                    fontFamily: "'Inter', 'Roboto', sans-serif",
                    transition: "all 0.2s cubic-bezier(0.4, 0, 0.2, 1)",
                    boxShadow: isActive ? "0 2px 8px rgba(37,99,235,0.10)" : "none",
                    border: isActive ? "1px solid rgba(37,99,235,0.12)" : "1px solid transparent",
                    "&:hover": {
                      bgcolor: isActive ? "white" : "rgba(255,255,255,0.65)",
                      transform: "translateX(2px)",
                    },
                  }}
                >
                  <Box
                    sx={{
                      width: 28, height: 28,
                      borderRadius: "8px",
                      background: isActive ? "linear-gradient(135deg, #2563eb, #3b82f6)" : "#e2e8f0",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      transition: "all 0.2s ease",
                    }}
                  >
                    <TabIcon size={14} color={isActive ? "white" : "#94a3b8"} />
                  </Box>
                  <span style={{ flex: 1 }}>{tab.label}</span>
                  {cnt > 0 && (
                    <Box
                      component="span"
                      sx={{
                        background: isActive ? "linear-gradient(135deg, #2563eb, #3b82f6)" : "#94a3b8",
                        color: "white",
                        borderRadius: "6px",
                        px: 0.7, py: 0.15,
                        fontSize: "0.6rem",
                        fontWeight: 700,
                        minWidth: 18,
                        textAlign: "center",
                        lineHeight: "16px",
                      }}
                    >
                      {cnt}
                    </Box>
                  )}
                </Box>
              );
            })}
          </Box>
        </Box>

        {/* RIGHT CONTENT PANEL */}
        <Box sx={{ flex: 1, display: "flex", flexDirection: "column", minHeight: 0 }}>

          {/* Header row */}
          <Box sx={{ px: 3, pt: 2.5, pb: 1.5, position: "relative" }}>
            {/* Close button */}
            <IconButton
              onClick={handleCancel}
              sx={{
                position: "absolute", top: 12, right: 12,
                width: 32, height: 32,
                bgcolor: "#f1f5f9",
                "&:hover": { bgcolor: "#e2e8f0" },
                transition: "all 0.15s ease",
              }}
            >
              <X size={16} color="#64748b" />
            </IconButton>

            <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", pr: 5 }}>
              <Box>
                <Typography sx={{ fontWeight: 700, fontSize: "1.1rem", fontFamily: "'Inter', 'Roboto', sans-serif", color: "#0f172a", letterSpacing: "-0.01em" }}>
                  {tabMeta?.label}
                </Typography>
                <Typography sx={{ fontSize: "0.76rem", color: "#94a3b8", mt: 0.2, fontFamily: "'Inter', 'Roboto', sans-serif" }}>
                  Select {tabMeta?.label.toLowerCase()}s to filter your dashboard
                </Typography>
              </Box>
              <Box
                sx={{
                  background: selected.length === options.length ? "linear-gradient(135deg, #2563eb, #3b82f6)" : "#f1f5f9",
                  color: selected.length === options.length ? "white" : "#475569",
                  borderRadius: "20px",
                  px: 1.5, py: 0.4,
                  fontSize: "0.72rem",
                  fontWeight: 600,
                  whiteSpace: "nowrap",
                  fontFamily: "'Inter', 'Roboto', sans-serif",
                  transition: "all 0.2s ease",
                }}
              >
                {selected.length === options.length ? "All" : selected.length} selected
              </Box>
            </Box>

            {/* Select all / Clear + Search */}
            <Box sx={{ display: "flex", alignItems: "center", gap: 0.8, mt: 1.5 }}>
              <Button
                size="small"
                variant="outlined"
                onClick={selectAll}
                sx={{
                  textTransform: "none", borderRadius: "8px", fontSize: "0.72rem", fontWeight: 600,
                  borderColor: "#e2e8f0", color: "#334155", px: 1.5, py: 0.3,
                  fontFamily: "'Inter', 'Roboto', sans-serif",
                  "&:hover": { borderColor: "#2563eb", color: "#2563eb", bgcolor: "#eff6ff" },
                  transition: "all 0.15s ease",
                }}
              >
                Select all
              </Button>
              <Button
                size="small"
                variant="outlined"
                onClick={clearAll}
                sx={{
                  textTransform: "none", borderRadius: "8px", fontSize: "0.72rem", fontWeight: 600,
                  borderColor: "#e2e8f0", color: "#334155", px: 1.5, py: 0.3,
                  fontFamily: "'Inter', 'Roboto', sans-serif",
                  "&:hover": { borderColor: "#ef4444", color: "#ef4444", bgcolor: "#fef2f2" },
                  transition: "all 0.15s ease",
                }}
              >
                Clear
              </Button>
              <TextField
                size="small"
                placeholder="Search..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                InputProps={{
                  startAdornment: <Search size={14} style={{ marginRight: 6, color: "#94a3b8" }} />,
                  sx: {
                    borderRadius: "10px", bgcolor: "#f8fafc", height: "32px",
                    fontSize: "0.78rem",
                    fontFamily: "'Inter', 'Roboto', sans-serif",
                    "& fieldset": { borderColor: "#e2e8f0" },
                    "&:hover fieldset": { borderColor: "#cbd5e1 !important" },
                    "&.Mui-focused fieldset": { borderColor: "#2563eb !important", borderWidth: "1.5px !important" },
                  },
                }}
                sx={{ ml: "auto", width: 190 }}
              />
            </Box>
          </Box>

          <Divider sx={{ borderColor: "#f1f5f9" }} />

          {/* Checkbox list */}
          <Box
            sx={{
              flex: 1, overflowY: "auto", px: 1.5, py: 0.5,
              "&::-webkit-scrollbar": { width: "5px" },
              "&::-webkit-scrollbar-track": { bgcolor: "transparent" },
              "&::-webkit-scrollbar-thumb": { bgcolor: "#d1d5db", borderRadius: "10px" },
              "&::-webkit-scrollbar-thumb:hover": { bgcolor: "#9ca3af" },
            }}
          >
            {filteredOptions.length === 0 ? (
              <Box sx={{ textAlign: "center", py: 6 }}>
                <Search size={32} color="#cbd5e1" style={{ marginBottom: 8 }} />
                <Typography sx={{ color: "#94a3b8", fontSize: "0.85rem", fontFamily: "'Inter', 'Roboto', sans-serif" }}>
                  No results found
                </Typography>
              </Box>
            ) : (
              filteredOptions.map((opt) => {
                const isChecked = selected.includes(opt);
                return (
                  <Box
                    key={opt}
                    onClick={() => toggle(opt)}
                    sx={{
                      display: "flex", alignItems: "center", gap: 1.5,
                      px: 1.5, py: 1,
                      mx: 0.5, my: 0.3,
                      cursor: "pointer",
                      borderRadius: "10px",
                      bgcolor: isChecked ? "#eff6ff" : "transparent",
                      border: isChecked ? "1px solid #bfdbfe" : "1px solid transparent",
                      transition: "all 0.15s cubic-bezier(0.4, 0, 0.2, 1)",
                      "&:hover": {
                        bgcolor: isChecked ? "#dbeafe" : "#f8fafc",
                        transform: "translateX(2px)",
                      },
                    }}
                  >
                    <Checkbox
                      size="small"
                      checked={isChecked}
                      sx={{
                        p: 0.3,
                        color: "#cbd5e1",
                        "&.Mui-checked": { color: "#2563eb" },
                        transition: "all 0.15s ease",
                      }}
                    />
                    <Typography
                      sx={{
                        fontSize: "0.84rem",
                        fontWeight: isChecked ? 600 : 450,
                        color: isChecked ? "#1e40af" : "#475569",
                        fontFamily: "'Inter', 'Roboto', sans-serif",
                        transition: "all 0.15s ease",
                        textTransform: activeTab === "msl" ? 'none' : 'capitalize',
                      }}
                    >
                      {activeTab === "msl" ? (opt === "1" ? "Top SKUs" : (opt === "0" ? "All SKUs" : opt)) : opt}
                    </Typography>
                  </Box>
                );
              })
            )}
          </Box>
        </Box>
      </Box>

      {/* ── FOOTER ── */}
      <Box
        sx={{
          display: "flex", alignItems: "center", justifyContent: "space-between",
          borderTop: "1px solid #e2e8f0",
          px: 3, py: 1.8,
          background: "linear-gradient(180deg, #ffffff 0%, #fafbfc 100%)",
        }}
      >
        <Button
          variant="text"
          onClick={handleResetAll}
          startIcon={<X size={14} />}
          sx={{
            textTransform: "none", borderRadius: "10px", fontWeight: 600, fontSize: "0.78rem",
            color: "#ef4444", px: 1.5,
            fontFamily: "'Inter', 'Roboto', sans-serif",
            "&:hover": { bgcolor: "#fef2f2" },
            transition: "all 0.15s ease",
          }}
        >
          Reset All
        </Button>

        <Box sx={{ display: "flex", gap: 1.2 }}>
          <Button
            variant="outlined"
            onClick={handleCancel}
            sx={{
              textTransform: "none", borderRadius: "10px", fontWeight: 600, fontSize: "0.78rem",
              borderColor: "#e2e8f0", color: "#64748b", px: 2.5,
              fontFamily: "'Inter', 'Roboto', sans-serif",
              "&:hover": { borderColor: "#cbd5e1", bgcolor: "#f8fafc" },
              transition: "all 0.15s ease",
            }}
          >
            Cancel
          </Button>
          <Button
            variant="contained"
            onClick={handleApply}
            sx={{
              textTransform: "none", borderRadius: "10px", fontWeight: 700, fontSize: "0.8rem",
              background: "linear-gradient(135deg, #2563eb 0%, #1d4ed8 100%)",
              color: "white",
              px: 3.5, py: 0.8,
              fontFamily: "'Inter', 'Roboto', sans-serif",
              boxShadow: "0 4px 14px rgba(37,99,235,0.35)",
              "&:hover": {
                background: "linear-gradient(135deg, #1d4ed8 0%, #1e40af 100%)",
                boxShadow: "0 6px 20px rgba(37,99,235,0.45)",
                transform: "translateY(-1px)",
              },
              transition: "all 0.2s cubic-bezier(0.4, 0, 0.2, 1)",
            }}
          >
            Apply Filters
          </Button>
        </Box>
      </Box>
    </Dialog>
  );
}

/* ═══════════════════════════════════════════════════════════════════
   MARKET SHARE FILTER MODAL — Channel, Platform, Category
   ═══════════════════════════════════════════════════════════════════ */
const MS_FILTER_TABS = [
  { key: "channel", label: "Channel", icon: Layers },
  { key: "brand", label: "Brand", icon: Tag },
  { key: "category", label: "Category", icon: LayoutGrid },
];

const DEFAULT_EMPTY_ARRAY = [];

function MarketShareFilterModal({
  open, onClose,
  channels, selectedChannel, setSelectedChannel,
  platforms, platform, setPlatform,
  categories, selectedCategory, setSelectedCategory,
  osaBrands = DEFAULT_EMPTY_ARRAY, selectedOsaBrand, setSelectedOsaBrand,
  subCategories = DEFAULT_EMPTY_ARRAY, selectedSubCategory = "All", setSelectedSubCategory,
  subBrands = DEFAULT_EMPTY_ARRAY, selectedSubBrand = "All", setSelectedSubBrand,
  hideChannel = false,
  isMarketShare = false,
  timeStart, timeEnd, datesFetched = true,
}) {
  const isMamaearth = React.useMemo(() => {
    try {
      const u = JSON.parse(sessionStorage.getItem('user'));
      const db = u?.dbName?.toLowerCase();
      return db === "mamaearth" || db === "kelloggs";
    } catch {
      return false;
    }
  }, []);

  const MS_FILTER_TABS_DYNAMIC = React.useMemo(() => {
    const tabs = [
      { key: "channel", label: "Channel", icon: Layers },
      { key: "brand", label: "Brand", icon: Tag },
      { key: "category", label: "Category", icon: LayoutGrid },
    ];
    if (isMamaearth) {
      tabs.push({ key: "subCategory", label: "Sub Category", icon: ListFilter });
    }
    if (subBrands && subBrands.length > 0) {
      tabs.push({ key: "subBrand", label: "Sub Brand", icon: Tag });
    }
    return tabs;
  }, [isMamaearth, subBrands]);

  const availableTabs = hideChannel ? MS_FILTER_TABS_DYNAMIC.filter(t => t.key !== "channel") : MS_FILTER_TABS_DYNAMIC;
  const [activeTab, setActiveTab] = React.useState(hideChannel ? "brand" : "channel");
  const [searchTerm, setSearchTerm] = React.useState("");

  const [draftChannel, setDraftChannel] = React.useState(selectedChannel);
  const [draftPlatform, setDraftPlatform] = React.useState(platform);
  const [draftCategory, setDraftCategory] = React.useState(selectedCategory);
  const [draftBrand, setDraftBrand] = React.useState(selectedOsaBrand || "All");
  const [draftSubCategory, setDraftSubCategory] = React.useState(selectedSubCategory || "All");
  const [draftSubBrand, setDraftSubBrand] = React.useState(selectedSubBrand || "All");

  const [dynamicCategories, setDynamicCategories] = React.useState(categories);
  const [dynamicBrands, setDynamicBrands] = React.useState(osaBrands);
  const [dynamicSubCategories, setDynamicSubCategories] = React.useState(subCategories);
  const [dynamicSubBrands, setDynamicSubBrands] = React.useState(subBrands);

  React.useEffect(() => {
    if (open) {
      setDraftChannel(selectedChannel);
      setDraftPlatform(platform);
      setDraftCategory(selectedCategory);
      setDraftBrand(selectedOsaBrand || "All");
      setDraftSubCategory(selectedSubCategory || "All");
      setDraftSubBrand(selectedSubBrand || "All");
      setDynamicCategories(categories);
      setDynamicBrands(osaBrands);
      setDynamicSubCategories(subCategories);
      setDynamicSubBrands(subBrands);
      setActiveTab(hideChannel ? "brand" : "channel");
      setSearchTerm("");
    }
  }, [open, selectedChannel, platform, selectedCategory, selectedOsaBrand, selectedSubCategory, selectedSubBrand, categories, osaBrands, subCategories, subBrands, hideChannel]);

  React.useEffect(() => { setSearchTerm(""); }, [activeTab]);

  const { startDate: msStartStr, endDate: msEndStr } = getModalDateParams(timeStart, timeEnd, datesFetched);

  // Fetch cascaded filters dynamically inside the modal when draft filters or time period change
  React.useEffect(() => {
    if (!open || !datesFetched || (!isMarketShare && !isMamaearth)) return;

    const fetchCascaded = async () => {
      try {
        const res = await axiosInstance.get("/market-share/cascaded-filters", {
          params: {
            platform: platform === "All" ? undefined : (Array.isArray(platform) ? platform.join(",") : platform),
            channel: draftChannel === "All" ? undefined : draftChannel,
            category: draftCategory === "All" ? undefined : (Array.isArray(draftCategory) ? draftCategory.join(",") : draftCategory),
            brand: draftBrand === "All" ? undefined : (Array.isArray(draftBrand) ? draftBrand.join(",") : draftBrand),
            subCategory: draftSubCategory === "All" ? undefined : (Array.isArray(draftSubCategory) ? draftSubCategory.join(",") : draftSubCategory),
            subBrand: draftSubBrand === "All" ? undefined : (Array.isArray(draftSubBrand) ? draftSubBrand.join(",") : draftSubBrand),
            ...(msStartStr && msEndStr ? { startDate: msStartStr, endDate: msEndStr } : {}),
          }
        });
        if (res.data) {
          if (res.data.categories) setDynamicCategories(res.data.categories);
          if (res.data.brands) setDynamicBrands(res.data.brands);
          if (res.data.subCategories) setDynamicSubCategories(res.data.subCategories);
          if (res.data.subBrands) setDynamicSubBrands(res.data.subBrands);
        }
      } catch (error) {
        console.error("[MarketShareFilterModal] Error fetching cascaded filters:", error);
      }
    };

    fetchCascaded();
  }, [open, datesFetched, isMarketShare, isMamaearth, platform, draftChannel, draftCategory, draftBrand, draftSubCategory, draftSubBrand, msStartStr, msEndStr]);

  const tabConfig = {
    channel: { options: channels, value: draftChannel, onChange: setDraftChannel },
    platform: { options: platforms, value: draftPlatform, onChange: setDraftPlatform },
    category: { options: dynamicCategories, value: draftCategory, onChange: setDraftCategory },
    brand: { options: dynamicBrands, value: draftBrand, onChange: setDraftBrand },
    subCategory: { options: dynamicSubCategories, value: draftSubCategory, onChange: setDraftSubCategory },
    subBrand: { options: dynamicSubBrands, value: draftSubBrand, onChange: setDraftSubBrand },
  };

  const { options, value, onChange } = tabConfig[activeTab];

  const getSelected = (v, opts) => {
    if (v === "All" || (Array.isArray(v) && v.includes("All"))) return [...opts];
    if (Array.isArray(v)) return v;
    if (!v) return [];
    return [v];
  };

  const selected = getSelected(value, options);
  const filteredOptions = options.filter(o => o.toLowerCase().includes(searchTerm.toLowerCase()));

  const toggle = (opt) => {
    let next;
    if (selected.includes(opt)) {
      next = selected.filter(s => s !== opt && s !== "All");
    } else {
      next = [...selected.filter(s => s !== "All"), opt];
    }
    if (next.length === options.length && options.length > 0) onChange("All");
    else onChange(next);
  };

  const selectAll = () => onChange("All");
  const clearAll = () => onChange([]);

  const tabMeta = availableTabs.find(t => t.key === activeTab);

  const countFor = (key) => {
    const cfg = tabConfig[key];
    if (!cfg) return 0;
    const v = cfg.value;
    const opts = cfg.options;
    if (v === "All" || (Array.isArray(v) && v.includes("All"))) return 0;
    if (Array.isArray(v) && v.length === opts.length && opts.length > 0) return 0;
    if (Array.isArray(v)) return v.length;
    if (v) return 1;
    return 0;
  };

  const handleApply = () => {
    setSelectedChannel(draftChannel);
    setPlatform(draftPlatform);
    setSelectedCategory(draftCategory);
    if (setSelectedOsaBrand) setSelectedOsaBrand(draftBrand);
    if (isMamaearth && setSelectedSubCategory) setSelectedSubCategory(draftSubCategory);
    if (setSelectedSubBrand) setSelectedSubBrand(draftSubBrand);
    onClose();
  };

  const handleCancel = () => {
    onClose();
  };

  const handleResetAll = () => {
    if (!hideChannel) {
      setDraftChannel("All");
      setDraftPlatform("All");
    }
    setDraftCategory("All");
    setDraftBrand("All");
    setDraftSubCategory("All");
    setDraftSubBrand("All");
    setSearchTerm("");
  };

  const totalActiveCount = availableTabs.reduce((sum, t) => sum + countFor(t.key), 0);

  return (
    <Dialog
      open={open}
      onClose={handleCancel}
      maxWidth="md"
      fullWidth
      PaperProps={{
        sx: {
          borderRadius: "18px",
          boxShadow: "0 30px 60px -15px rgba(0,0,0,0.22), 0 0 0 1px rgba(0,0,0,0.04)",
          overflow: "hidden",
          height: "540px",
          display: "flex",
          flexDirection: "column",
          background: "#fff",
        }
      }}
    >
      {/* ── BODY: sidebar + content ── */}
      <Box sx={{ display: "flex", flex: 1, minHeight: 0 }}>

        {/* LEFT SIDEBAR */}
        <Box
          sx={{
            width: 230,
            flexShrink: 0,
            background: "linear-gradient(180deg, #f8fafc 0%, #f1f5f9 100%)",
            borderRight: "1px solid #e2e8f0",
            display: "flex",
            flexDirection: "column",
          }}
        >
          {/* Sidebar header */}
          <Box
            sx={{
              px: 2.5, pt: 2.5, pb: 2,
              background: "linear-gradient(135deg, #1e3a5f 0%, #2563eb 100%)",
              display: "flex",
              alignItems: "center",
              gap: 1.2,
            }}
          >
            <Box
              sx={{
                width: 32, height: 32,
                borderRadius: "10px",
                background: "rgba(255,255,255,0.18)",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                backdropFilter: "blur(8px)",
              }}
            >
              <SlidersHorizontal size={16} color="white" />
            </Box>
            <Box>
              <Typography
                sx={{
                  fontSize: "0.95rem", fontWeight: 700,
                  color: "white",
                  fontFamily: "'Inter', 'Roboto', sans-serif",
                  lineHeight: 1.2,
                }}
              >
                Filters
              </Typography>
              <Typography
                sx={{
                  fontSize: "0.65rem", fontWeight: 500,
                  color: "rgba(255,255,255,0.7)",
                  fontFamily: "'Inter', 'Roboto', sans-serif",
                }}
              >
                {totalActiveCount > 0 ? `${totalActiveCount} active` : "None active"}
              </Typography>
            </Box>
          </Box>

          {/* Tabs */}
          <Box sx={{ pt: 1.5, pb: 1, flex: 1, overflowY: "auto" }}>
            {availableTabs.map(tab => {
              const isActive = activeTab === tab.key;
              const cnt = countFor(tab.key);
              const TabIcon = tab.icon;
              return (
                <Box
                  key={tab.key}
                  onClick={() => setActiveTab(tab.key)}
                  sx={{
                    mx: 1, mb: 0.5, px: 1.8, py: 1.3,
                    cursor: "pointer",
                    display: "flex",
                    alignItems: "center",
                    gap: 1.2,
                    borderRadius: "10px",
                    bgcolor: isActive ? "white" : "transparent",
                    color: isActive ? "#1e3a5f" : "#64748b",
                    fontWeight: isActive ? 700 : 500,
                    fontSize: "0.85rem",
                    fontFamily: "'Inter', 'Roboto', sans-serif",
                    transition: "all 0.2s cubic-bezier(0.4, 0, 0.2, 1)",
                    boxShadow: isActive ? "0 2px 8px rgba(37,99,235,0.10)" : "none",
                    border: isActive ? "1px solid rgba(37,99,235,0.12)" : "1px solid transparent",
                    "&:hover": {
                      bgcolor: isActive ? "white" : "rgba(255,255,255,0.65)",
                      transform: "translateX(2px)",
                    },
                  }}
                >
                  <Box
                    sx={{
                      width: 28, height: 28,
                      borderRadius: "8px",
                      background: isActive ? "linear-gradient(135deg, #2563eb, #3b82f6)" : "#e2e8f0",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      transition: "all 0.2s ease",
                    }}
                  >
                    <TabIcon size={14} color={isActive ? "white" : "#94a3b8"} />
                  </Box>
                  <span style={{ flex: 1 }}>{tab.label}</span>
                  {cnt > 0 && (
                    <Box
                      component="span"
                      sx={{
                        background: isActive ? "linear-gradient(135deg, #2563eb, #3b82f6)" : "#94a3b8",
                        color: "white",
                        borderRadius: "6px",
                        px: 0.7, py: 0.15,
                        fontSize: "0.6rem",
                        fontWeight: 700,
                        minWidth: 18,
                        textAlign: "center",
                        lineHeight: "16px",
                      }}
                    >
                      {cnt}
                    </Box>
                  )}
                </Box>
              );
            })}
          </Box>
        </Box>

        {/* RIGHT CONTENT PANEL */}
        <Box sx={{ flex: 1, display: "flex", flexDirection: "column", minHeight: 0 }}>

          {/* Header row */}
          <Box sx={{ px: 3, pt: 2.5, pb: 1.5, position: "relative" }}>
            {/* Close button */}
            <IconButton
              onClick={handleCancel}
              sx={{
                position: "absolute", top: 12, right: 12,
                width: 32, height: 32,
                bgcolor: "#f1f5f9",
                "&:hover": { bgcolor: "#e2e8f0" },
                transition: "all 0.15s ease",
              }}
            >
              <X size={16} color="#64748b" />
            </IconButton>

            <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", pr: 5 }}>
              <Box>
                <Typography sx={{ fontWeight: 700, fontSize: "1.1rem", fontFamily: "'Inter', 'Roboto', sans-serif", color: "#0f172a", letterSpacing: "-0.01em" }}>
                  {tabMeta?.label}
                </Typography>
                <Typography sx={{ fontSize: "0.76rem", color: "#94a3b8", mt: 0.2, fontFamily: "'Inter', 'Roboto', sans-serif" }}>
                  Select {tabMeta?.label?.toLowerCase()}s to filter your dashboard
                </Typography>
              </Box>
              <Box
                sx={{
                  background: selected.length === options.length ? "linear-gradient(135deg, #2563eb, #3b82f6)" : "#f1f5f9",
                  color: selected.length === options.length ? "white" : "#475569",
                  borderRadius: "20px",
                  px: 1.5, py: 0.4,
                  fontSize: "0.72rem",
                  fontWeight: 600,
                  whiteSpace: "nowrap",
                  fontFamily: "'Inter', 'Roboto', sans-serif",
                  transition: "all 0.2s ease",
                }}
              >
                {selected.length === options.length ? "All" : selected.length} selected
              </Box>
            </Box>

            {/* Select all / Clear + Search */}
            <Box sx={{ display: "flex", alignItems: "center", gap: 0.8, mt: 1.5 }}>
              <Button
                size="small"
                variant="outlined"
                onClick={selectAll}
                sx={{
                  textTransform: "none", borderRadius: "8px", fontSize: "0.72rem", fontWeight: 600,
                  borderColor: "#e2e8f0", color: "#334155", px: 1.5, py: 0.3,
                  fontFamily: "'Inter', 'Roboto', sans-serif",
                  "&:hover": { borderColor: "#2563eb", color: "#2563eb", bgcolor: "#eff6ff" },
                  transition: "all 0.15s ease",
                }}
              >
                Select all
              </Button>
              <Button
                size="small"
                variant="outlined"
                onClick={clearAll}
                sx={{
                  textTransform: "none", borderRadius: "8px", fontSize: "0.72rem", fontWeight: 600,
                  borderColor: "#e2e8f0", color: "#334155", px: 1.5, py: 0.3,
                  fontFamily: "'Inter', 'Roboto', sans-serif",
                  "&:hover": { borderColor: "#ef4444", color: "#ef4444", bgcolor: "#fef2f2" },
                  transition: "all 0.15s ease",
                }}
              >
                Clear
              </Button>
              <TextField
                size="small"
                placeholder="Search..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                InputProps={{
                  startAdornment: <Search size={14} style={{ marginRight: 6, color: "#94a3b8" }} />,
                  sx: {
                    borderRadius: "10px", bgcolor: "#f8fafc", height: "32px",
                    fontSize: "0.78rem",
                    fontFamily: "'Inter', 'Roboto', sans-serif",
                    "& fieldset": { borderColor: "#e2e8f0" },
                    "&:hover fieldset": { borderColor: "#cbd5e1 !important" },
                    "&.Mui-focused fieldset": { borderColor: "#2563eb !important", borderWidth: "1.5px !important" },
                  },
                }}
                sx={{ ml: "auto", width: 190 }}
              />
            </Box>
          </Box>

          <Divider sx={{ borderColor: "#f1f5f9" }} />

          {/* Checkbox list */}
          <Box
            sx={{
              flex: 1, overflowY: "auto", px: 1.5, py: 0.5,
              "&::-webkit-scrollbar": { width: "5px" },
              "&::-webkit-scrollbar-track": { bgcolor: "transparent" },
              "&::-webkit-scrollbar-thumb": { bgcolor: "#d1d5db", borderRadius: "10px" },
              "&::-webkit-scrollbar-thumb:hover": { bgcolor: "#9ca3af" },
            }}
          >
            {filteredOptions.length === 0 ? (
              <Box sx={{ textAlign: "center", py: 6 }}>
                <Search size={32} color="#cbd5e1" style={{ marginBottom: 8 }} />
                <Typography sx={{ color: "#94a3b8", fontSize: "0.85rem", fontFamily: "'Inter', 'Roboto', sans-serif" }}>
                  No results found
                </Typography>
              </Box>
            ) : (
              filteredOptions.map((opt) => {
                const isChecked = selected.includes(opt);
                return (
                  <Box
                    key={opt}
                    onClick={() => toggle(opt)}
                    sx={{
                      display: "flex", alignItems: "center", gap: 1.5,
                      px: 1.5, py: 1,
                      mx: 0.5, my: 0.3,
                      cursor: "pointer",
                      borderRadius: "10px",
                      bgcolor: isChecked ? "#eff6ff" : "transparent",
                      border: isChecked ? "1px solid #bfdbfe" : "1px solid transparent",
                      transition: "all 0.15s cubic-bezier(0.4, 0, 0.2, 1)",
                      "&:hover": {
                        bgcolor: isChecked ? "#dbeafe" : "#f8fafc",
                        transform: "translateX(2px)",
                      },
                    }}
                  >
                    <Checkbox
                      size="small"
                      checked={isChecked}
                      sx={{
                        p: 0.3,
                        color: "#cbd5e1",
                        "&.Mui-checked": { color: "#2563eb" },
                        transition: "all 0.15s ease",
                      }}
                    />
                    <Typography
                      sx={{
                        fontSize: "0.84rem",
                        fontWeight: isChecked ? 600 : 450,
                        color: isChecked ? "#1e40af" : "#475569",
                        fontFamily: "'Inter', 'Roboto', sans-serif",
                        transition: "all 0.15s ease",
                        textTransform: 'capitalize',
                      }}
                    >
                      {opt}
                    </Typography>
                  </Box>
                );
              })
            )}
          </Box>
        </Box>
      </Box>

      {/* ── FOOTER ── */}
      <Box
        sx={{
          display: "flex", alignItems: "center", justifyContent: "space-between",
          borderTop: "1px solid #e2e8f0",
          px: 3, py: 1.8,
          background: "linear-gradient(180deg, #ffffff 0%, #fafbfc 100%)",
        }}
      >
        <Button
          variant="text"
          onClick={handleResetAll}
          startIcon={<X size={14} />}
          sx={{
            textTransform: "none", borderRadius: "10px", fontWeight: 600, fontSize: "0.78rem",
            color: "#ef4444", px: 1.5,
            fontFamily: "'Inter', 'Roboto', sans-serif",
            "&:hover": { bgcolor: "#fef2f2" },
            transition: "all 0.15s ease",
          }}
        >
          Reset All
        </Button>

        <Box sx={{ display: "flex", gap: 1.2 }}>
          <Button
            variant="outlined"
            onClick={handleCancel}
            sx={{
              textTransform: "none", borderRadius: "10px", fontWeight: 600, fontSize: "0.78rem",
              borderColor: "#e2e8f0", color: "#64748b", px: 2.5,
              fontFamily: "'Inter', 'Roboto', sans-serif",
              "&:hover": { borderColor: "#cbd5e1", bgcolor: "#f8fafc" },
              transition: "all 0.15s ease",
            }}
          >
            Cancel
          </Button>
          <Button
            variant="contained"
            onClick={handleApply}
            sx={{
              textTransform: "none", borderRadius: "10px", fontWeight: 700, fontSize: "0.8rem",
              background: "linear-gradient(135deg, #2563eb 0%, #1d4ed8 100%)",
              color: "white",
              px: 3.5, py: 0.8,
              fontFamily: "'Inter', 'Roboto', sans-serif",
              boxShadow: "0 4px 14px rgba(37,99,235,0.35)",
              "&:hover": {
                background: "linear-gradient(135deg, #1d4ed8 0%, #1e40af 100%)",
                boxShadow: "0 6px 20px rgba(37,99,235,0.45)",
                transform: "translateY(-1px)",
              },
              transition: "all 0.2s cubic-bezier(0.4, 0, 0.2, 1)",
            }}
          >
            Apply Filters
          </Button>
        </Box>
      </Box>
    </Dialog>
  );
}

/* ═══════════════════════════════════════════════════════════════════
   PRIORITY ACTION FILTER MODAL — Priority, Status, Platform, Brand, City
   ═══════════════════════════════════════════════════════════════════ */
const PA_FILTER_TABS = [
  { key: "priority", label: "Priority", icon: Layers },
  { key: "status", label: "Status", icon: LayoutGrid },
  { key: "platform", label: "Platform", icon: Monitor },
  { key: "brand", label: "Brand", icon: Tag },
  { key: "city", label: "City", icon: MapPin },
];

function PriorityActionFilterModal({
  open, onClose,
  paPriority, setPaPriority,
  paStatus, setPaStatus,
  paPlatform, setPaPlatform,
  paBrand, setPaBrand,
  paCity, setPaCity,
  paFilters = {},
}) {
  const [activeTab, setActiveTab] = React.useState("priority");
  const [searchTerm, setSearchTerm] = React.useState("");

  // Draft state — not committed until Apply
  const [draftPriority, setDraftPriority] = React.useState(paPriority);
  const [draftStatus, setDraftStatus] = React.useState(paStatus);
  const [draftPlatform, setDraftPlatform] = React.useState(paPlatform);
  const [draftBrand, setDraftBrand] = React.useState(paBrand);
  const [draftCity, setDraftCity] = React.useState(paCity);

  // Static priority options
  const priorityOptions = ["High", "Medium", "Low"];

  // Dynamic options from paFilters (populated by PriorityAction.jsx from API)
  const statusOptions = paFilters.statuses || [];
  const platformOptions = paFilters.platforms || [];
  const brandOptions = paFilters.brands || [];
  const cityOptions = paFilters.cities || [];

  // Sync drafts whenever modal opens
  React.useEffect(() => {
    if (open) {
      setDraftPriority(paPriority);
      setDraftStatus(paStatus);
      setDraftPlatform(paPlatform);
      setDraftBrand(paBrand);
      setDraftCity(paCity);
      setActiveTab("priority");
      setSearchTerm("");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  React.useEffect(() => { setSearchTerm(""); }, [activeTab]);

  const tabConfig = {
    priority: { options: priorityOptions, value: draftPriority, onChange: setDraftPriority },
    status: { options: statusOptions, value: draftStatus, onChange: setDraftStatus },
    platform: { options: platformOptions, value: draftPlatform, onChange: setDraftPlatform },
    brand: { options: brandOptions, value: draftBrand, onChange: setDraftBrand },
    city: { options: cityOptions, value: draftCity, onChange: setDraftCity },
  };

  const { options, value, onChange } = tabConfig[activeTab];

  const getSelected = (v, opts) => {
    if (v === "All" || (Array.isArray(v) && v.includes("All"))) return [...opts];
    if (Array.isArray(v)) return v;
    if (!v) return [];
    return [v];
  };

  const selected = getSelected(value, options);
  const filteredOptions = options.filter(o => o.toLowerCase().includes(searchTerm.toLowerCase()));

  const toggle = (opt) => {
    let next;
    if (selected.includes(opt)) {
      next = selected.filter(s => s !== opt && s !== "All");
    } else {
      next = [...selected.filter(s => s !== "All"), opt];
    }
    if (next.length === options.length && options.length > 0) onChange("All");
    else onChange(next);
  };

  const selectAll = () => onChange("All");
  const clearAll = () => onChange([]);

  const countFor = (key) => {
    const cfg = tabConfig[key];
    const v = cfg.value;
    const opts = cfg.options;
    if (v === "All" || (Array.isArray(v) && v.includes("All"))) return 0;
    if (Array.isArray(v) && v.length === opts.length && opts.length > 0) return 0;
    if (Array.isArray(v)) return v.length;
    if (v) return 1;
    return 0;
  };

  const handleApply = () => {
    setPaPriority(draftPriority);
    setPaStatus(draftStatus);
    setPaPlatform(draftPlatform);
    setPaBrand(draftBrand);
    setPaCity(draftCity);
    onClose();
  };

  const handleCancel = () => { onClose(); };

  const handleResetAll = () => {
    setDraftPriority("All");
    setDraftStatus("All");
    setDraftPlatform("All");
    setDraftBrand("All");
    setDraftCity("All");
    setSearchTerm("");
  };

  const totalActiveCount = PA_FILTER_TABS.reduce((sum, t) => sum + countFor(t.key), 0);
  const tabMeta = PA_FILTER_TABS.find(t => t.key === activeTab);

  return (
    <Dialog
      open={open}
      onClose={handleCancel}
      maxWidth="md"
      fullWidth
      PaperProps={{
        sx: {
          borderRadius: "18px",
          boxShadow: "0 30px 60px -15px rgba(0,0,0,0.22), 0 0 0 1px rgba(0,0,0,0.04)",
          overflow: "hidden",
          height: "540px",
          display: "flex",
          flexDirection: "column",
          background: "#fff",
        }
      }}
    >
      <Box sx={{ display: "flex", flex: 1, minHeight: 0 }}>
        {/* LEFT SIDEBAR */}
        <Box
          sx={{
            width: 230,
            flexShrink: 0,
            background: "linear-gradient(180deg, #f8fafc 0%, #f1f5f9 100%)",
            borderRight: "1px solid #e2e8f0",
            display: "flex",
            flexDirection: "column",
          }}
        >
          <Box
            sx={{
              px: 2.5, pt: 2.5, pb: 2,
              background: "linear-gradient(135deg, #1e3a5f 0%, #2563eb 100%)",
              display: "flex",
              alignItems: "center",
              gap: 1.2,
            }}
          >
            <Box
              sx={{
                width: 32, height: 32,
                borderRadius: "10px",
                background: "rgba(255,255,255,0.18)",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                backdropFilter: "blur(8px)",
              }}
            >
              <SlidersHorizontal size={16} color="white" />
            </Box>
            <Box>
              <Typography
                sx={{
                  fontSize: "0.95rem", fontWeight: 700,
                  color: "white",
                  fontFamily: "'Inter', 'Roboto', sans-serif",
                  lineHeight: 1.2,
                }}
              >
                Filters
              </Typography>
              <Typography
                sx={{
                  fontSize: "0.65rem", fontWeight: 500,
                  color: "rgba(255,255,255,0.7)",
                  fontFamily: "'Inter', 'Roboto', sans-serif",
                }}
              >
                {totalActiveCount > 0 ? `${totalActiveCount} active` : "None active"}
              </Typography>
            </Box>
          </Box>

          <Box sx={{ pt: 1.5, pb: 1, flex: 1 }}>
            {PA_FILTER_TABS.map(tab => {
              const isActive = activeTab === tab.key;
              const cnt = countFor(tab.key);
              const TabIcon = tab.icon;
              return (
                <Box
                  key={tab.key}
                  onClick={() => setActiveTab(tab.key)}
                  sx={{
                    mx: 1, mb: 0.5, px: 1.8, py: 1.3,
                    cursor: "pointer",
                    display: "flex",
                    alignItems: "center",
                    gap: 1.2,
                    borderRadius: "10px",
                    bgcolor: isActive ? "white" : "transparent",
                    color: isActive ? "#1e3a5f" : "#64748b",
                    fontWeight: isActive ? 700 : 500,
                    fontSize: "0.85rem",
                    fontFamily: "'Inter', 'Roboto', sans-serif",
                    transition: "all 0.2s cubic-bezier(0.4, 0, 0.2, 1)",
                    boxShadow: isActive ? "0 2px 8px rgba(37,99,235,0.10)" : "none",
                    border: isActive ? "1px solid rgba(37,99,235,0.12)" : "1px solid transparent",
                    "&:hover": {
                      bgcolor: isActive ? "white" : "rgba(255,255,255,0.65)",
                      transform: "translateX(2px)",
                    },
                  }}
                >
                  <TabIcon size={16} style={{ flexShrink: 0 }} />
                  <span style={{ flex: 1 }}>{tab.label}</span>
                  {cnt > 0 && (
                    <Box
                      sx={{
                        minWidth: 20, height: 20,
                        borderRadius: "6px",
                        bgcolor: isActive ? "#2563eb" : "#94a3b8",
                        color: "white",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        fontSize: "0.68rem",
                        fontWeight: 700,
                      }}
                    >
                      {cnt}
                    </Box>
                  )}
                </Box>
              );
            })}
          </Box>
        </Box>

        {/* RIGHT CONTENT PANEL */}
        <Box sx={{ flex: 1, display: "flex", flexDirection: "column", minHeight: 0 }}>

          {/* Header row */}
          <Box sx={{ px: 3, pt: 2.5, pb: 1.5, position: "relative" }}>
            {/* Close button */}
            <IconButton
              onClick={handleCancel}
              sx={{
                position: "absolute", top: 12, right: 12,
                width: 32, height: 32,
                bgcolor: "#f1f5f9",
                "&:hover": { bgcolor: "#e2e8f0" },
                transition: "all 0.15s ease",
              }}
            >
              <X size={16} color="#64748b" />
            </IconButton>

            <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", pr: 5 }}>
              <Box>
                <Typography sx={{ fontWeight: 700, fontSize: "1.1rem", fontFamily: "'Inter', 'Roboto', sans-serif", color: "#0f172a", letterSpacing: "-0.01em" }}>
                  {tabMeta?.label}
                </Typography>
                <Typography sx={{ fontSize: "0.76rem", color: "#94a3b8", mt: 0.2, fontFamily: "'Inter', 'Roboto', sans-serif" }}>
                  Select {tabMeta?.label.toLowerCase()} to filter your data
                </Typography>
              </Box>
              <Box
                sx={{
                  background: selected.length === options.length ? "linear-gradient(135deg, #2563eb, #3b82f6)" : "#f1f5f9",
                  color: selected.length === options.length ? "white" : "#475569",
                  borderRadius: "20px",
                  px: 1.5, py: 0.4,
                  fontSize: "0.72rem",
                  fontWeight: 600,
                  whiteSpace: "nowrap",
                  fontFamily: "'Inter', 'Roboto', sans-serif",
                  transition: "all 0.2s ease",
                }}
              >
                {selected.length === options.length ? "All" : selected.length} selected
              </Box>
            </Box>

            {/* Select all / Clear + Search */}
            <Box sx={{ display: "flex", alignItems: "center", gap: 0.8, mt: 1.5 }}>
              <Button
                size="small"
                variant="outlined"
                onClick={selectAll}
                sx={{
                  textTransform: "none", borderRadius: "8px", fontSize: "0.72rem", fontWeight: 600,
                  borderColor: "#e2e8f0", color: "#334155", px: 1.5, py: 0.3,
                  fontFamily: "'Inter', 'Roboto', sans-serif",
                  "&:hover": { borderColor: "#2563eb", color: "#2563eb", bgcolor: "#eff6ff" },
                  transition: "all 0.15s ease",
                }}
              >
                Select all
              </Button>
              <Button
                size="small"
                variant="outlined"
                onClick={clearAll}
                sx={{
                  textTransform: "none", borderRadius: "8px", fontSize: "0.72rem", fontWeight: 600,
                  borderColor: "#e2e8f0", color: "#334155", px: 1.5, py: 0.3,
                  fontFamily: "'Inter', 'Roboto', sans-serif",
                  "&:hover": { borderColor: "#ef4444", color: "#ef4444", bgcolor: "#fef2f2" },
                  transition: "all 0.15s ease",
                }}
              >
                Clear
              </Button>
              <TextField
                size="small"
                placeholder="Search..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                InputProps={{
                  startAdornment: <Search size={14} style={{ marginRight: 6, color: "#94a3b8" }} />,
                  sx: {
                    borderRadius: "10px", bgcolor: "#f8fafc", height: "32px",
                    fontSize: "0.78rem",
                    fontFamily: "'Inter', 'Roboto', sans-serif",
                    "& fieldset": { borderColor: "#e2e8f0" },
                    "&:hover fieldset": { borderColor: "#cbd5e1 !important" },
                    "&.Mui-focused fieldset": { borderColor: "#2563eb !important", borderWidth: "1.5px !important" },
                  },
                }}
                sx={{ ml: "auto", width: 190 }}
              />
            </Box>
          </Box>

          <Divider sx={{ borderColor: "#f1f5f9" }} />

          {/* Checkbox list — vertical, one per row */}
          <Box
            sx={{
              flex: 1, overflowY: "auto", px: 1.5, py: 0.5,
              "&::-webkit-scrollbar": { width: "5px" },
              "&::-webkit-scrollbar-track": { bgcolor: "transparent" },
              "&::-webkit-scrollbar-thumb": { bgcolor: "#d1d5db", borderRadius: "10px" },
              "&::-webkit-scrollbar-thumb:hover": { bgcolor: "#9ca3af" },
            }}
          >
            {filteredOptions.length === 0 ? (
              <Box sx={{ textAlign: "center", py: 6 }}>
                <Search size={32} color="#cbd5e1" style={{ marginBottom: 8 }} />
                <Typography sx={{ color: "#94a3b8", fontSize: "0.85rem", fontFamily: "'Inter', 'Roboto', sans-serif" }}>
                  No results found
                </Typography>
              </Box>
            ) : (
              filteredOptions.map(opt => {
                const isChecked = selected.includes(opt);
                return (
                  <Box
                    key={opt}
                    onClick={() => toggle(opt)}
                    sx={{
                      display: "flex", alignItems: "center", gap: 1.5,
                      px: 1.5, py: 1,
                      mx: 0.5, my: 0.3,
                      cursor: "pointer",
                      borderRadius: "10px",
                      bgcolor: isChecked ? "#eff6ff" : "transparent",
                      border: isChecked ? "1px solid #bfdbfe" : "1px solid transparent",
                      transition: "all 0.15s cubic-bezier(0.4, 0, 0.2, 1)",
                      "&:hover": {
                        bgcolor: isChecked ? "#dbeafe" : "#f8fafc",
                        transform: "translateX(2px)",
                      },
                    }}
                  >
                    <Checkbox
                      size="small"
                      checked={isChecked}
                      onChange={() => {}}
                      onClick={(e) => e.stopPropagation()}
                      sx={{
                        p: 0.3,
                        color: "#cbd5e1",
                        "&.Mui-checked": { color: "#2563eb" },
                        transition: "all 0.15s ease",
                        pointerEvents: "none",
                      }}
                    />
                    <Typography
                      sx={{
                        fontSize: "0.84rem",
                        fontWeight: isChecked ? 600 : 450,
                        color: isChecked ? "#1e40af" : "#475569",
                        fontFamily: "'Inter', 'Roboto', sans-serif",
                        transition: "all 0.15s ease",
                        textTransform: "capitalize",
                      }}
                    >
                      {opt}
                    </Typography>
                  </Box>
                );
              })
            )}
          </Box>
        </Box>
      </Box>

      {/* ── FOOTER ── */}
      <Box
        sx={{
          display: "flex", alignItems: "center", justifyContent: "space-between",
          borderTop: "1px solid #e2e8f0",
          px: 3, py: 1.8,
          background: "linear-gradient(180deg, #ffffff 0%, #fafbfc 100%)",
        }}
      >
        <Button
          variant="text"
          onClick={handleResetAll}
          startIcon={<X size={14} />}
          sx={{
            textTransform: "none", borderRadius: "10px", fontWeight: 600, fontSize: "0.78rem",
            color: "#ef4444", px: 1.5,
            fontFamily: "'Inter', 'Roboto', sans-serif",
            "&:hover": { bgcolor: "#fef2f2" },
            transition: "all 0.15s ease",
          }}
        >
          Reset All
        </Button>

        <Box sx={{ display: "flex", gap: 1.2 }}>
          <Button
            variant="outlined"
            onClick={handleCancel}
            sx={{
              textTransform: "none", borderRadius: "10px", fontWeight: 600, fontSize: "0.78rem",
              borderColor: "#e2e8f0", color: "#64748b", px: 2.5,
              fontFamily: "'Inter', 'Roboto', sans-serif",
              "&:hover": { borderColor: "#cbd5e1", bgcolor: "#f8fafc" },
              transition: "all 0.15s ease",
            }}
          >
            Cancel
          </Button>
          <Button
            variant="contained"
            onClick={handleApply}
            sx={{
              textTransform: "none", borderRadius: "10px", fontWeight: 700, fontSize: "0.8rem",
              background: "linear-gradient(135deg, #2563eb 0%, #1d4ed8 100%)",
              color: "white",
              px: 3.5, py: 0.8,
              fontFamily: "'Inter', 'Roboto', sans-serif",
              boxShadow: "0 4px 14px rgba(37,99,235,0.35)",
              "&:hover": {
                background: "linear-gradient(135deg, #1d4ed8 0%, #1e40af 100%)",
                boxShadow: "0 6px 20px rgba(37,99,235,0.45)",
                transform: "translateY(-1px)",
              },
              transition: "all 0.2s cubic-bezier(0.4, 0, 0.2, 1)",
            }}
          >
            Apply Filters
          </Button>
        </Box>
      </Box>
    </Dialog>
  );
}

/* ═══════════════════════════════════════════════════════════════════
   AVAILABILITY ANALYSIS FILTER MODAL — Channel, Platform, Category, Location
   ═══════════════════════════════════════════════════════════════════ */
const AVAIL_FILTER_TABS = [
  { key: "channel", label: "Channel", icon: Layers },
  { key: "category", label: "Category", icon: LayoutGrid },
  { key: "brand", label: "Brand", icon: Tag },
  { key: "location", label: "Location", icon: MapPin },
  { key: "msl", label: "Top SKU", icon: Hash },
  { key: "sapCode", label: "SAP Code", icon: Hash },
];

function AvailabilityFilterModal({
  open, onClose,
  channels = [], selectedChannel, setSelectedChannel,
  platforms = [], platform, setPlatform,
  categories = [], selectedCategory, setSelectedCategory,
  subCategories = [], selectedSubCategory = "All", setSelectedSubCategory,
  brands = [], selectedBrand, setSelectedBrand,
  subBrands = [], selectedSubBrand = "All", setSelectedSubBrand,
  locations = [], selectedLocation, setSelectedLocation,
  msls = [], selectedMsl = "All", setSelectedMsl,
  sapCodes = [], selectedSapCode = "All", setSelectedSapCode,
  productTypes = [], selectedProductType = "All", setSelectedProductType,
  hideChannel = false,
  timeStart, timeEnd, datesFetched = true,
}) {
  const isDrlUser = React.useMemo(() => {
    try {
      const u = JSON.parse(sessionStorage.getItem('user') || sessionStorage.getItem('kiryana_user') || '{}');
      return u?.dbName?.toLowerCase() === 'drl';
    } catch (e) {
      return false;
    }
  }, []);

  const isMarsUser = React.useMemo(() => {
    try {
      const u = JSON.parse(sessionStorage.getItem('user') || sessionStorage.getItem('kiryana_user') || '{}');
      const db = u?.dbName?.toLowerCase();
      return db === 'mars' || db === 'mars_petcare' || db === 'mars_dmart' || db?.includes('mars');
    } catch (e) {
      return false;
    }
  }, []);

  const [localSubBrands, setLocalSubBrands] = React.useState(subBrands);
  React.useEffect(() => {
    if (subBrands && subBrands.length > 0) {
      setLocalSubBrands(subBrands);
    }
  }, [subBrands]);

  const hasSubBrands = (localSubBrands && localSubBrands.length > 0) || (subBrands && subBrands.length > 0);

  const [localSubCategories, setLocalSubCategories] = React.useState(subCategories);
  React.useEffect(() => {
    setLocalSubCategories(Array.isArray(subCategories) ? subCategories : []);
  }, [subCategories]);

  // Only show Sub-category tab for clients whose rb_pdp_olap table contains sub_category data
  const hasSubCategories = Array.isArray(subCategories) && subCategories.length > 0;

  const baseTabs = hideChannel ? AVAIL_FILTER_TABS.filter(t => t.key !== "channel") : AVAIL_FILTER_TABS;
  let availableTabs = [...baseTabs];
  if (!isDrlUser) {
    availableTabs = availableTabs.filter(t => t.key !== "sapCode");
  }
  if (hasSubCategories) {
    const catIdx = availableTabs.findIndex(t => t.key === "category");
    const subCatTab = { key: "subCategory", label: "Sub-category", icon: ListFilter };
    if (catIdx !== -1) {
      availableTabs.splice(catIdx + 1, 0, subCatTab);
    } else {
      availableTabs.unshift(subCatTab);
    }
  }
  if (isMarsUser) {
    const catIdx = availableTabs.findIndex(t => t.key === "category");
    if (catIdx !== -1) {
      availableTabs.splice(catIdx + 1, 0, { key: "productType", label: "Product Type", icon: Tag });
    } else {
      availableTabs.push({ key: "productType", label: "Product Type", icon: Tag });
    }
  }
  if (hasSubBrands) {
    const brandIdx = availableTabs.findIndex(t => t.key === "brand");
    const subBrandTab = { key: "subBrand", label: "Sub Brand", icon: Tag };
    if (brandIdx !== -1) {
      availableTabs.splice(brandIdx + 1, 0, subBrandTab);
    } else {
      availableTabs.push(subBrandTab);
    }
  }

  const [activeTab, setActiveTab] = React.useState(hideChannel ? "category" : "channel");
  const [searchTerm, setSearchTerm] = React.useState("");

  React.useEffect(() => {
    if (activeTab === "subCategory" && !hasSubCategories) {
      setActiveTab(hideChannel ? "category" : "channel");
    }
  }, [activeTab, hasSubCategories, hideChannel]);

  const [draftChannel, setDraftChannel] = React.useState(selectedChannel);
  const [draftPlatform, setDraftPlatform] = React.useState(platform);
  const [draftCategory, setDraftCategory] = React.useState(selectedCategory);
  const [draftSubCategory, setDraftSubCategory] = React.useState(selectedSubCategory);
  const [draftBrand, setDraftBrand] = React.useState(selectedBrand);
  const [draftSubBrand, setDraftSubBrand] = React.useState(selectedSubBrand);
  const [draftLocation, setDraftLocation] = React.useState(selectedLocation);
  const [draftMsl, setDraftMsl] = React.useState(selectedMsl);
  const [draftSapCode, setDraftSapCode] = React.useState(selectedSapCode);
  const [draftProductType, setDraftProductType] = React.useState(selectedProductType);
  const [localProductTypes, setLocalProductTypes] = React.useState(productTypes && productTypes.length > 0 ? productTypes : ["Silver", "Bronze", "Gold"]);

  const [localPlatforms, setLocalPlatforms] = React.useState(platforms);
  const [localCategories, setLocalCategories] = React.useState(categories);
  const [localBrands, setLocalBrands] = React.useState(brands);
  const [localLocations, setLocalLocations] = React.useState(locations);
  const [localSapCodes, setLocalSapCodes] = React.useState(sapCodes);

  React.useEffect(() => {
    if (sapCodes && sapCodes.length > 0) {
      setLocalSapCodes(sapCodes);
    }
  }, [sapCodes]);

  const { startDate: availStartStr, endDate: availEndStr, dateParams: availDateParams } = getModalDateParams(timeStart, timeEnd, datesFetched);

  React.useEffect(() => {
    if (open) {
      setDraftChannel(selectedChannel);
      setDraftPlatform(platform);
      setDraftCategory(selectedCategory);
      setDraftSubCategory(selectedSubCategory);
      setDraftBrand(selectedBrand);
      setDraftSubBrand(selectedSubBrand);
      setDraftLocation(selectedLocation);
      setDraftMsl(selectedMsl);
      setDraftSapCode(selectedSapCode);
      setDraftProductType(selectedProductType);
      setLocalPlatforms(platforms);
      setLocalCategories(categories);
      setLocalSubCategories(Array.isArray(subCategories) ? subCategories : []);
      setLocalBrands(brands);
      setLocalSubBrands(subBrands);
      setLocalLocations(locations);
      setLocalSapCodes(sapCodes);

      if (isMarsUser && datesFetched) {
        axiosInstance.get("/watchtower/product-categories", { params: { ...availDateParams } })
          .then(res => {
            if (res.data && Array.isArray(res.data)) {
              const validSet = new Set(['silver', 'bronze', 'gold']);
              const filtered = res.data.filter(val => {
                if (!val) return false;
                const s = String(val).trim().toLowerCase();
                return validSet.has(s);
              });
              const formatted = filtered.map(v => {
                const s = String(v).trim();
                return s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();
              });
              const uniqueTypes = [...new Set(formatted)];
              const finalTypes = uniqueTypes.length > 0 ? uniqueTypes : ["Silver", "Bronze", "Gold"];
              setLocalProductTypes(finalTypes);
            }
          })
          .catch(() => {
            setLocalProductTypes(["Silver", "Bronze", "Gold"]);
          });
      }

      setActiveTab(hideChannel ? "category" : "channel");
      setSearchTerm("");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, hideChannel, datesFetched, availStartStr, availEndStr]);

  // CASCADE: draftChannel + time period → platforms, categories, locations
  React.useEffect(() => {
    if (!open || !datesFetched) return;
    const channelParam = draftChannel === "All" ? undefined : (Array.isArray(draftChannel) ? draftChannel.join(",") : draftChannel);

    axiosInstance.get("/watchtower/platforms", { params: { channel: channelParam, ...availDateParams } })
      .then(res => {
        if (res.data && Array.isArray(res.data)) {
          setLocalPlatforms(res.data);
          setDraftPlatform(prev => {
            if (prev === "All") return "All";
            const currList = Array.isArray(prev) ? prev : [prev];
            const valid = currList.filter(p => res.data.includes(p));
            if (valid.length === 0) return (Array.isArray(prev) && prev.length === 0) ? [] : "All";
            return valid.length === res.data.length ? "All" : (valid.length === 1 ? valid[0] : valid);
          });

          const platParam = res.data.length > 0 ? res.data.join(",") : undefined;
          if (!platParam) {
            setLocalCategories([]);
            setLocalLocations([]);
            return;
          }
          axiosInstance.get("/watchtower/categories", { params: { platform: platParam, ...availDateParams } })
            .then(catRes => {
              if (catRes.data && Array.isArray(catRes.data)) {
                const cats = catRes.data.filter(c => c !== "All");
                setLocalCategories(cats);
                setDraftCategory(prev => {
                  if (prev === "All") return "All";
                  const currList = Array.isArray(prev) ? prev : [prev];
                  const valid = currList.filter(c => cats.includes(c));
                  if (valid.length === 0) return (Array.isArray(prev) && prev.length === 0) ? [] : "All";
                  return valid.length === cats.length && cats.length > 0 ? "All" : (valid.length === 1 ? valid[0] : valid);
                });
              }
            })
            .catch(() => { });

          axiosInstance.get("/watchtower/locations", { params: { platform: platParam, ...availDateParams } })
            .then(locRes => {
              if (locRes.data && Array.isArray(locRes.data)) {
                setLocalLocations(locRes.data);
                setDraftLocation(prev => {
                  if (prev === "All") return "All";
                  const currList = Array.isArray(prev) ? prev : [prev];
                  const valid = currList.filter(l => locRes.data.includes(l));
                  if (valid.length === 0) return (Array.isArray(prev) && prev.length === 0) ? [] : "All";
                  return valid.length === locRes.data.length && locRes.data.length > 0 ? "All" : (valid.length === 1 ? valid[0] : valid);
                });
              }
            })
            .catch(() => { });
        }
      })
      .catch(() => { });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftChannel, open, datesFetched, availStartStr, availEndStr]);

  // CASCADE: draftPlatform (specific) + time period → categories, locations
  React.useEffect(() => {
    if (!open || !datesFetched) return;
    if (draftPlatform === "All") return;
    const platformParam = Array.isArray(draftPlatform) ? draftPlatform.join(",") : draftPlatform;

    axiosInstance.get("/watchtower/categories", { params: { platform: platformParam, ...availDateParams } })
      .then(res => {
        if (res.data && Array.isArray(res.data)) {
          const cats = res.data.filter(c => c !== "All");
          setLocalCategories(cats);
          setDraftCategory(prev => {
            if (prev === "All") return "All";
            const currList = Array.isArray(prev) ? prev : [prev];
            const valid = currList.filter(c => cats.includes(c));
            if (valid.length === 0) return (Array.isArray(prev) && prev.length === 0) ? [] : "All";
            return (valid.length === cats.length && cats.length > 0) ? "All" : (valid.length === 1 ? valid[0] : valid);
          });
        }
      })
      .catch(() => { });

    axiosInstance.get("/watchtower/locations", { params: { platform: platformParam, ...availDateParams } })
      .then(res => {
        if (res.data && Array.isArray(res.data)) {
          setLocalLocations(res.data);
          setDraftLocation(prev => {
            if (prev === "All") return "All";
            const currList = Array.isArray(prev) ? prev : [prev];
            const valid = currList.filter(l => res.data.includes(l));
            if (valid.length === 0) return (Array.isArray(prev) && prev.length === 0) ? [] : "All";
            return (valid.length === res.data.length && res.data.length > 0) ? "All" : (valid.length === 1 ? valid[0] : valid);
          });
        }
      })
      .catch(() => { });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftPlatform, open, datesFetched, availStartStr, availEndStr]);

  // CASCADE: draftPlatform + time period → brands
  React.useEffect(() => {
    if (!open || !datesFetched) return;
    const platformParam = draftPlatform === "All"
      ? (localPlatforms.length > 0 ? localPlatforms.join(",") : undefined)
      : (Array.isArray(draftPlatform) ? draftPlatform.join(",") : draftPlatform);

    axiosInstance.get("/watchtower/brands", { params: { platform: platformParam, ...availDateParams } })
      .then(res => {
        if (res.data && Array.isArray(res.data)) {
          setLocalBrands(res.data);
          setDraftBrand(prev => {
            if (prev === "All" || (Array.isArray(prev) && prev.includes("All"))) return "All";
            const currList = Array.isArray(prev) ? prev : [prev];
            const valid = currList.filter(b => res.data.includes(b));
            return valid.length > 0 ? valid : "All";
          });
        }
      })
      .catch(() => { });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftPlatform, localPlatforms.join(","), open, datesFetched, availStartStr, availEndStr]);

  // CASCADE: draftPlatform, draftCategory, draftBrand, time period → subBrands
  React.useEffect(() => {
    if (!open || !datesFetched) return;

    const params = { ...availDateParams };
    if (draftPlatform && draftPlatform !== "All") {
      params.platform = Array.isArray(draftPlatform) ? draftPlatform.join(",") : draftPlatform;
    }
    if (draftCategory && draftCategory !== "All") {
      params.category = Array.isArray(draftCategory) ? draftCategory.join(",") : draftCategory;
    }
    if (draftBrand && draftBrand !== "All") {
      params.brand = Array.isArray(draftBrand) ? draftBrand.join(",") : draftBrand;
    }

    axiosInstance.get("/watchtower/sub-brands", { params })
      .then(res => {
        if (res.data && Array.isArray(res.data)) {
          setLocalSubBrands(res.data);
          setDraftSubBrand(prev => {
            if (prev === "All" || (Array.isArray(prev) && prev.includes("All"))) return "All";
            const currList = Array.isArray(prev) ? prev : [prev];
            const valid = currList.filter(s => res.data.includes(s));
            if (valid.length === 0) return (Array.isArray(prev) && prev.length === 0) ? [] : "All";
            return valid.length === res.data.length && res.data.length > 0 ? "All" : (valid.length === 1 ? valid[0] : valid);
          });
        }
      })
      .catch(() => { });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftPlatform, draftCategory, draftBrand, open, datesFetched, availStartStr, availEndStr]);

  // CASCADE: draftPlatform, draftCategory, draftBrand, draftSubBrand, time period → subCategories
  React.useEffect(() => {
    if (!open || !hasSubCategories || !datesFetched) return;

    const params = { ...availDateParams };
    if (draftPlatform && draftPlatform !== "All") {
      params.platform = Array.isArray(draftPlatform) ? draftPlatform.join(",") : draftPlatform;
    }
    if (draftCategory && draftCategory !== "All") {
      params.category = Array.isArray(draftCategory) ? draftCategory.join(",") : draftCategory;
    }
    if (draftBrand && draftBrand !== "All") {
      params.brand = Array.isArray(draftBrand) ? draftBrand.join(",") : draftBrand;
    }
    if (draftSubBrand && draftSubBrand !== "All") {
      params.subBrand = Array.isArray(draftSubBrand) ? draftSubBrand.join(",") : draftSubBrand;
    }

    axiosInstance.get("/availability-analysis/sub-categories", { params })
      .then(res => {
        if (res.data && Array.isArray(res.data)) {
          setLocalSubCategories(res.data);
          setDraftSubCategory(prev => {
            if (prev === "All" || (Array.isArray(prev) && prev.includes("All"))) return "All";
            const currList = Array.isArray(prev) ? prev : [prev];
            const valid = currList.filter(s => res.data.some(opt => opt.toLowerCase() === String(s).toLowerCase()));
            if (valid.length === 0) return (Array.isArray(prev) && prev.length === 0) ? [] : "All";
            return (valid.length === res.data.length && res.data.length > 0) ? "All" : (valid.length === 1 ? valid[0] : valid);
          });
        }
      })
      .catch(() => { });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftPlatform, draftCategory, draftBrand, draftSubBrand, open, hasSubCategories, datesFetched, availStartStr, availEndStr]);

  // CASCADE: draftPlatform, draftCategory, draftBrand, time period → sapCodes
  React.useEffect(() => {
    if (!open || !isDrlUser || !datesFetched) return;

    const params = { ...availDateParams };
    if (draftPlatform && draftPlatform !== "All") {
      params.platform = Array.isArray(draftPlatform) ? draftPlatform.join(",") : draftPlatform;
    }
    if (draftCategory && draftCategory !== "All") {
      params.category = Array.isArray(draftCategory) ? draftCategory.join(",") : draftCategory;
    }
    if (draftBrand && draftBrand !== "All") {
      params.brand = Array.isArray(draftBrand) ? draftBrand.join(",") : draftBrand;
    }
    if (draftSubBrand && draftSubBrand !== "All") {
      params.subBrand = Array.isArray(draftSubBrand) ? draftSubBrand.join(",") : draftSubBrand;
    }

    axiosInstance.get("/watchtower/products-with-sap", { params })
      .then(res => {
        if (res.data && Array.isArray(res.data)) {
          const codes = [...new Set(res.data.map(p => p.sapCode || p.webPid).filter(Boolean))];
          setLocalSapCodes(codes);
          setDraftSapCode(prev => {
            if (prev === "All" || (Array.isArray(prev) && prev.includes("All"))) return "All";
            const currList = Array.isArray(prev) ? prev : [prev];
            const valid = currList.filter(s => codes.includes(s));
            if (valid.length === 0) return (Array.isArray(prev) && prev.length === 0) ? [] : "All";
            return valid.length === codes.length && codes.length > 0 ? "All" : (valid.length === 1 ? valid[0] : valid);
          });
        }
      })
      .catch(() => { });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftPlatform, draftCategory, draftBrand, draftSubBrand, open, isDrlUser, datesFetched, availStartStr, availEndStr]);

  React.useEffect(() => { setSearchTerm(""); }, [activeTab]);

  const tabConfig = {
    channel: { options: channels, value: draftChannel, onChange: setDraftChannel },
    platform: { options: localPlatforms, value: draftPlatform, onChange: setDraftPlatform },
    category: { options: localCategories, value: draftCategory, onChange: setDraftCategory },
    subCategory: { options: localSubCategories, value: draftSubCategory, onChange: setDraftSubCategory },
    productType: { options: localProductTypes && localProductTypes.length > 0 ? localProductTypes : ["Silver", "Bronze", "Gold"], value: draftProductType, onChange: setDraftProductType },
    brand: { options: localBrands, value: draftBrand, onChange: setDraftBrand },
    subBrand: { options: localSubBrands, value: draftSubBrand, onChange: setDraftSubBrand },
    location: { options: localLocations, value: draftLocation, onChange: setDraftLocation },
    msl: { options: msls.length > 0 ? msls : ["0", "1"], value: draftMsl, onChange: setDraftMsl },
    sapCode: { options: localSapCodes, value: draftSapCode, onChange: setDraftSapCode },
  };

  const { options = [], value, onChange } = tabConfig[activeTab] || {};

  const getSelected = (v, opts) => {
    if (!opts) return [];
    if (v === "All" || (Array.isArray(v) && v.includes("All"))) return [...opts];
    if (Array.isArray(v)) return v;
    if (!v) return [];
    return [v];
  };

  const selected = getSelected(value, options);
  const filteredOptions = activeTab === "msl" ? options : (options || []).filter(o => o.toLowerCase().includes(searchTerm.toLowerCase()));

  const toggle = (opt) => {
    let next;
    if (selected.includes(opt)) {
      next = selected.filter(s => s !== opt && s !== "All");
    } else {
      next = [...selected.filter(s => s !== "All"), opt];
    }
    if (next.length === options.length && options.length > 0) onChange("All");
    else onChange(next);
  };

  const selectAll = () => onChange("All");
  const clearAll = () => onChange([]);

  const tabMeta = availableTabs.find(t => t.key === activeTab);

  const countFor = (key) => {
    const cfg = tabConfig[key];
    if (!cfg) return 0;
    const v = cfg.value;
    const opts = cfg.options || [];
    if (v === "All" || (Array.isArray(v) && v.includes("All"))) return 0;
    if (Array.isArray(v) && v.length === opts.length && opts.length > 0) return 0;
    if (Array.isArray(v)) return v.length;
    if (v) return 1;
    return 0;
  };

  const handleApply = () => {
    setSelectedChannel(draftChannel);
    setPlatform(draftPlatform);
    setSelectedCategory(draftCategory);
    if (setSelectedSubCategory) setSelectedSubCategory(draftSubCategory);
    setSelectedBrand(draftBrand);
    if (setSelectedSubBrand) setSelectedSubBrand(draftSubBrand);
    setSelectedLocation(draftLocation);
    setSelectedMsl(draftMsl);
    if (setSelectedSapCode) setSelectedSapCode(draftSapCode);
    if (setSelectedProductType) setSelectedProductType(draftProductType);
    onClose();
  };

  const handleCancel = () => { onClose(); };

  const handleResetAll = () => {
    if (!hideChannel) {
      setDraftChannel("All");
      setDraftPlatform("All");
    }
    setDraftCategory("All");
    setDraftSubCategory("All");
    setDraftBrand("All");
    setDraftSubBrand("All");
    setDraftLocation("All");
    setDraftMsl("All");
    setDraftSapCode("All");
    setDraftProductType("All");
    setSearchTerm("");
  };

  const totalActiveCount = availableTabs.reduce((sum, t) => sum + countFor(t.key), 0);

  return (
    <Dialog
      open={open}
      onClose={handleCancel}
      maxWidth="md"
      fullWidth
      PaperProps={{
        sx: {
          borderRadius: "18px",
          boxShadow: "0 30px 60px -15px rgba(0,0,0,0.22), 0 0 0 1px rgba(0,0,0,0.04)",
          overflow: "hidden",
          height: "540px",
          display: "flex",
          flexDirection: "column",
          background: "#fff",
        }
      }}
    >
      <Box sx={{ display: "flex", flex: 1, minHeight: 0 }}>
        {/* LEFT SIDEBAR */}
        <Box
          sx={{
            width: 230,
            flexShrink: 0,
            background: "linear-gradient(180deg, #f8fafc 0%, #f1f5f9 100%)",
            borderRight: "1px solid #e2e8f0",
            display: "flex",
            flexDirection: "column",
          }}
        >
          <Box
            sx={{
              px: 2.5, pt: 2.5, pb: 2,
              background: "linear-gradient(135deg, #1e3a5f 0%, #2563eb 100%)",
              display: "flex",
              alignItems: "center",
              gap: 1.2,
            }}
          >
            <Box
              sx={{
                width: 32, height: 32,
                borderRadius: "10px",
                background: "rgba(255,255,255,0.18)",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                backdropFilter: "blur(8px)",
              }}
            >
              <SlidersHorizontal size={16} color="white" />
            </Box>
            <Box>
              <Typography
                sx={{
                  fontSize: "0.95rem", fontWeight: 700,
                  color: "white",
                  fontFamily: "'Inter', 'Roboto', sans-serif",
                  lineHeight: 1.2,
                }}
              >
                Filters
              </Typography>
              <Typography
                sx={{
                  fontSize: "0.65rem", fontWeight: 500,
                  color: "rgba(255,255,255,0.7)",
                  fontFamily: "'Inter', 'Roboto', sans-serif",
                }}
              >
                {totalActiveCount > 0 ? `${totalActiveCount} active` : "None active"}
              </Typography>
            </Box>
          </Box>

          <Box sx={{ pt: 1.5, pb: 1, flex: 1, overflowY: "auto" }}>
            {availableTabs.map(tab => {
              const isActive = activeTab === tab.key;
              const cnt = countFor(tab.key);
              const TabIcon = tab.icon;
              return (
                <Box
                  key={tab.key}
                  onClick={() => setActiveTab(tab.key)}
                  sx={{
                    mx: 1, mb: 0.5, px: 1.8, py: 1.3,
                    cursor: "pointer",
                    display: "flex",
                    alignItems: "center",
                    gap: 1.2,
                    borderRadius: "10px",
                    bgcolor: isActive ? "white" : "transparent",
                    color: isActive ? "#1e3a5f" : "#64748b",
                    fontWeight: isActive ? 700 : 500,
                    fontSize: "0.85rem",
                    fontFamily: "'Inter', 'Roboto', sans-serif",
                    transition: "all 0.2s cubic-bezier(0.4, 0, 0.2, 1)",
                    boxShadow: isActive ? "0 2px 8px rgba(37,99,235,0.10)" : "none",
                    border: isActive ? "1px solid rgba(37,99,235,0.12)" : "1px solid transparent",
                    "&:hover": {
                      bgcolor: isActive ? "white" : "rgba(255,255,255,0.65)",
                      transform: "translateX(2px)",
                    },
                  }}
                >
                  <Box
                    sx={{
                      width: 28, height: 28,
                      borderRadius: "8px",
                      background: isActive ? "linear-gradient(135deg, #2563eb, #3b82f6)" : "#e2e8f0",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      transition: "all 0.2s ease",
                    }}
                  >
                    <TabIcon size={14} color={isActive ? "white" : "#94a3b8"} />
                  </Box>
                  <span style={{ flex: 1 }}>{tab.label}</span>
                  {cnt > 0 && (
                    <Box
                      component="span"
                      sx={{
                        background: isActive ? "linear-gradient(135deg, #2563eb, #3b82f6)" : "#94a3b8",
                        color: "white",
                        borderRadius: "6px",
                        px: 0.7, py: 0.15,
                        fontSize: "0.6rem",
                        fontWeight: 700,
                        minWidth: 18,
                        textAlign: "center",
                        lineHeight: "16px",
                      }}
                    >
                      {cnt}
                    </Box>
                  )}
                </Box>
              );
            })}
          </Box>
        </Box>

        {/* RIGHT CONTENT PANEL */}
        <Box sx={{ flex: 1, display: "flex", flexDirection: "column", minHeight: 0 }}>
          <Box sx={{ px: 3, pt: 2.5, pb: 1.5, position: "relative" }}>
            <IconButton
              onClick={handleCancel}
              sx={{
                position: "absolute", top: 12, right: 12,
                width: 32, height: 32,
                bgcolor: "#f1f5f9",
                "&:hover": { bgcolor: "#e2e8f0" },
                transition: "all 0.15s ease",
              }}
            >
              <X size={16} color="#64748b" />
            </IconButton>

            <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", pr: 5 }}>
              <Box>
                <Typography sx={{ fontWeight: 700, fontSize: "1.1rem", fontFamily: "'Inter', 'Roboto', sans-serif", color: "#0f172a", letterSpacing: "-0.01em" }}>
                  {tabMeta?.label}
                </Typography>
                <Typography sx={{ fontSize: "0.76rem", color: "#94a3b8", mt: 0.2, fontFamily: "'Inter', 'Roboto', sans-serif" }}>
                  Select {tabMeta?.label.toLowerCase()}s to filter your dashboard
                </Typography>
              </Box>
              <Box
                sx={{
                  background: selected.length === options.length ? "linear-gradient(135deg, #2563eb, #3b82f6)" : "#f1f5f9",
                  color: selected.length === options.length ? "white" : "#475569",
                  borderRadius: "20px",
                  px: 1.5, py: 0.4,
                  fontSize: "0.72rem",
                  fontWeight: 600,
                  whiteSpace: "nowrap",
                  fontFamily: "'Inter', 'Roboto', sans-serif",
                  transition: "all 0.2s ease",
                }}
              >
                {selected.length === options.length ? "All" : selected.length} selected
              </Box>
            </Box>

            {activeTab !== "msl" && (
              <Box sx={{ display: "flex", alignItems: "center", gap: 0.8, mt: 1.5 }}>
                <Button
                  size="small"
                  variant="outlined"
                  onClick={selectAll}
                  sx={{
                    textTransform: "none", borderRadius: "8px", fontSize: "0.72rem", fontWeight: 600,
                    borderColor: "#e2e8f0", color: "#334155", px: 1.5, py: 0.3,
                    fontFamily: "'Inter', 'Roboto', sans-serif",
                    "&:hover": { borderColor: "#2563eb", color: "#2563eb", bgcolor: "#eff6ff" },
                    transition: "all 0.15s ease",
                  }}
                >
                  Select all
                </Button>
                <Button
                  size="small"
                  variant="outlined"
                  onClick={clearAll}
                  sx={{
                    textTransform: "none", borderRadius: "8px", fontSize: "0.72rem", fontWeight: 600,
                    borderColor: "#e2e8f0", color: "#334155", px: 1.5, py: 0.3,
                    fontFamily: "'Inter', 'Roboto', sans-serif",
                    "&:hover": { borderColor: "#ef4444", color: "#ef4444", bgcolor: "#fef2f2" },
                    transition: "all 0.15s ease",
                  }}
                >
                  Clear
                </Button>
                <TextField
                  size="small"
                  placeholder="Search..."
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  InputProps={{
                    startAdornment: <Search size={14} style={{ marginRight: 6, color: "#94a3b8" }} />,
                    sx: {
                      borderRadius: "10px", bgcolor: "#f8fafc", height: "32px",
                      fontSize: "0.78rem",
                      fontFamily: "'Inter', 'Roboto', sans-serif",
                      "& fieldset": { borderColor: "#e2e8f0" },
                      "&:hover fieldset": { borderColor: "#cbd5e1 !important" },
                      "&.Mui-focused fieldset": { borderColor: "#2563eb !important", borderWidth: "1.5px !important" },
                    },
                  }}
                  sx={{ ml: "auto", width: 190 }}
                />
              </Box>
            )}
          </Box>

          <Divider sx={{ borderColor: "#f1f5f9" }} />

          <Box
            sx={{
              flex: 1, overflowY: "auto", px: 1.5, py: 0.5,
              "&::-webkit-scrollbar": { width: "5px" },
              "&::-webkit-scrollbar-track": { bgcolor: "transparent" },
              "&::-webkit-scrollbar-thumb": { bgcolor: "#d1d5db", borderRadius: "10px" },
              "&::-webkit-scrollbar-thumb:hover": { bgcolor: "#9ca3af" },
            }}
          >
            {filteredOptions.length === 0 ? (
              <Box sx={{ textAlign: "center", py: 6 }}>
                <Search size={32} color="#cbd5e1" style={{ marginBottom: 8 }} />
                <Typography sx={{ color: "#94a3b8", fontSize: "0.85rem", fontFamily: "'Inter', 'Roboto', sans-serif" }}>
                  No results found
                </Typography>
              </Box>
            ) : (
              filteredOptions.map((opt) => {
                const isChecked = selected.includes(opt);
                return (
                  <Box
                    key={opt}
                    onClick={() => toggle(opt)}
                    sx={{
                      display: "flex", alignItems: "center", gap: 1.5,
                      px: 1.5, py: 1,
                      mx: 0.5, my: 0.3,
                      cursor: "pointer",
                      borderRadius: "10px",
                      bgcolor: isChecked ? "#eff6ff" : "transparent",
                      border: isChecked ? "1px solid #bfdbfe" : "1px solid transparent",
                      transition: "all 0.15s cubic-bezier(0.4, 0, 0.2, 1)",
                      "&:hover": {
                        bgcolor: isChecked ? "#dbeafe" : "#f8fafc",
                        transform: "translateX(2px)",
                      },
                    }}
                  >
                    <Checkbox
                      size="small"
                      checked={isChecked}
                      sx={{
                        p: 0.3,
                        color: "#cbd5e1",
                        "&.Mui-checked": { color: "#2563eb" },
                        transition: "all 0.15s ease",
                      }}
                    />
                    <Typography
                      sx={{
                        fontSize: "0.84rem",
                        fontWeight: isChecked ? 600 : 450,
                        color: isChecked ? "#1e40af" : "#475569",
                        fontFamily: "'Inter', 'Roboto', sans-serif",
                        transition: "all 0.15s ease",
                        textTransform: activeTab === "msl" ? 'none' : 'capitalize',
                      }}
                    >
                      {activeTab === "msl" ? (opt === "1" ? "Top SKUs" : (opt === "0" ? "All SKUs" : opt)) : opt}
                    </Typography>
                  </Box>
                );
              })
            )}
          </Box>
        </Box>
      </Box>

      {/* FOOTER */}
      <Box
        sx={{
          display: "flex", alignItems: "center", justifyContent: "space-between",
          borderTop: "1px solid #e2e8f0",
          px: 3, py: 1.8,
          background: "linear-gradient(180deg, #ffffff 0%, #fafbfc 100%)",
        }}
      >
        <Button
          variant="text"
          onClick={handleResetAll}
          startIcon={<X size={14} />}
          sx={{
            textTransform: "none", borderRadius: "10px", fontWeight: 600, fontSize: "0.78rem",
            color: "#ef4444", px: 1.5,
            fontFamily: "'Inter', 'Roboto', sans-serif",
            "&:hover": { bgcolor: "#fef2f2" },
            transition: "all 0.15s ease",
          }}
        >
          Reset All
        </Button>

        <Box sx={{ display: "flex", gap: 1.2 }}>
          <Button
            variant="outlined"
            onClick={handleCancel}
            sx={{
              textTransform: "none", borderRadius: "10px", fontWeight: 600, fontSize: "0.78rem",
              borderColor: "#e2e8f0", color: "#64748b", px: 2.5,
              fontFamily: "'Inter', 'Roboto', sans-serif",
              "&:hover": { borderColor: "##cbd5e1", bgcolor: "#f8fafc" },
              transition: "all 0.15s ease",
            }}
          >
            Cancel
          </Button>
          <Button
            variant="contained"
            onClick={handleApply}
            sx={{
              textTransform: "none", borderRadius: "10px", fontWeight: 700, fontSize: "0.8rem",
              background: "linear-gradient(135deg, #2563eb 0%, #1d4ed8 100%)",
              color: "white",
              px: 3.5, py: 0.8,
              fontFamily: "'Inter', 'Roboto', sans-serif",
              boxShadow: "0 4px 14px rgba(37,99,235,0.35)",
              "&:hover": {
                background: "linear-gradient(135deg, #1d4ed8 0%, #1e40af 100%)",
                boxShadow: "0 6px 20px rgba(37,99,235,0.45)",
                transform: "translateY(-1px)",
              },
              transition: "all 0.2s cubic-bezier(0.4, 0, 0.2, 1)",
            }}
          >
            Apply Filters
          </Button>
        </Box>
      </Box>
    </Dialog>
  );
}

/* ═══════════════════════════════════════════════════════════════════
   VISIBILITY ANALYSIS FILTER MODAL — Channel, Platform, Category, Keyword Type, Keyword
   ═══════════════════════════════════════════════════════════════════ */
const VIS_FILTER_TABS = [
  { key: "category", label: "Category", icon: LayoutGrid },
  { key: "brand", label: "Brand", icon: Tag },
  { key: "location", label: "Location", icon: MapPin },
  { key: "keywordType", label: "Keyword Type", icon: Type },
  { key: "keyword", label: "Keyword", icon: Hash },
  { key: "rank", label: "Rank", icon: Layers },
];

function VisibilityFilterModal({
  open, onClose,
  selectedChannel,
  timeStart, timeEnd, datesFetched = true,
  platforms = [], platform, setPlatform,
  categories = [], selectedCategory, setSelectedCategory,
  brands = [], selectedBrand, setSelectedBrand,
  locations = [], selectedLocation, setSelectedLocation,
  keywordTypes = [], selectedKeywordType, setSelectedKeywordType,
  keywords = [], selectedKeyword, setSelectedKeyword,
  selectedRank, setSelectedRank,
}) {
  const [activeTab, setActiveTab] = React.useState("platform");
  const [searchTerm, setSearchTerm] = React.useState("");

  const [draftPlatform, setDraftPlatform] = React.useState(platform);
  const [draftCategory, setDraftCategory] = React.useState(selectedCategory);
  const [draftBrand, setDraftBrand] = React.useState(selectedBrand);
  const [draftLocation, setDraftLocation] = React.useState(selectedLocation);
  const [draftKeywordType, setDraftKeywordType] = React.useState(selectedKeywordType);
  const [draftKeyword, setDraftKeyword] = React.useState(selectedKeyword);
  const [draftRank, setDraftRank] = React.useState(selectedRank);

  const [localPlatforms, setLocalPlatforms] = React.useState(platforms);
  const [localCategories, setLocalCategories] = React.useState(categories);
  const [localBrands, setLocalBrands] = React.useState(brands);
  const [localLocations, setLocalLocations] = React.useState(locations);
  const [localKeywordTypes, setLocalKeywordTypes] = React.useState(keywordTypes);
  const [localKeywords, setLocalKeywords] = React.useState(keywords);
  const [localRanks, setLocalRanks] = React.useState([]);

  const startDateStr = datesFetched && timeStart ? dayjs(timeStart).format("YYYY-MM-DD") : undefined;
  const endDateStr = datesFetched && timeEnd ? dayjs(timeEnd).format("YYYY-MM-DD") : undefined;
  const dateParams = startDateStr && endDateStr ? { startDate: startDateStr, endDate: endDateStr } : {};

  React.useEffect(() => {
    if (open) {
      setDraftPlatform(platform);
      setDraftCategory(selectedCategory);
      setDraftBrand(selectedBrand);
      setDraftLocation(selectedLocation);
      setDraftKeywordType(selectedKeywordType);
      setDraftKeyword(selectedKeyword);
      setDraftRank(selectedRank);
      setLocalPlatforms(platforms);
      setLocalCategories(categories);
      setLocalBrands(brands);
      setLocalLocations(locations);
      setLocalKeywordTypes(keywordTypes);
      setLocalKeywords(keywords);
      setLocalRanks([]);
      setActiveTab("platform");
      setSearchTerm("");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const localPlatformsKey = localPlatforms.join(",");

  // Fetch Max Position scoped by selected time period / channel / platform
  React.useEffect(() => {
    if (!open || !datesFetched) return;
    const channelParam = selectedChannel === "All" ? undefined : (Array.isArray(selectedChannel) ? selectedChannel.join(",") : selectedChannel);
    const platformParam = draftPlatform === "All"
      ? (localPlatforms.length > 0 ? localPlatformsKey : undefined)
      : (Array.isArray(draftPlatform) ? draftPlatform.join(",") : draftPlatform);

    axiosInstance.get("/visibility-analysis/max-position", {
      params: { ...dateParams, channel: channelParam, platform: platformParam }
    })
      .then(res => {
        if (res.data && typeof res.data.maxPos === 'number') {
          const maxPos = res.data.maxPos;
          let ranks = ["Top 10"];
          if (maxPos > 10) ranks.push("Top 20");
          if (maxPos > 20) ranks.push("Top 30");
          if (maxPos > 30) ranks.push("Top 40");
          setLocalRanks(ranks);

          // Validate and reset draft & selected rank if currently selected is invalid
          let currentSelected = selectedRank;
          if (!ranks.includes(currentSelected)) {
            currentSelected = ranks[ranks.length - 1];
            setSelectedRank(currentSelected);
          }
          setDraftRank(currentSelected);
        }
      })
      .catch(err => {
        console.error("Error fetching max position:", err);
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, datesFetched, selectedChannel, draftPlatform, localPlatformsKey, startDateStr, endDateStr]);

  // CASCADE: selectedChannel + time period → platforms
  React.useEffect(() => {
    if (!open || !datesFetched) return;
    const channelParam = selectedChannel === "All" ? undefined : (Array.isArray(selectedChannel) ? selectedChannel.join(",") : selectedChannel);
    axiosInstance.get("/visibility-analysis/filter-options", {
      params: { filterType: "platforms", channel: channelParam, ...dateParams }
    })
      .then(res => {
        if (res.data && Array.isArray(res.data.options)) {
          const opts = res.data.options;
          setLocalPlatforms(opts);
          setDraftPlatform(prev => {
            if (prev === "All") return "All";
            const currList = Array.isArray(prev) ? prev : [prev];
            const valid = currList.filter(p => opts.includes(p));
            if (valid.length === 0) return (Array.isArray(prev) && prev.length === 0) ? [] : "All";
            return valid.length === opts.length ? "All" : (valid.length === 1 ? valid[0] : valid);
          });
        }
      })
      .catch(() => { });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedChannel, startDateStr, endDateStr, datesFetched, open]);

  // CASCADE: draftPlatform + time period → categories, keywordTypes, keywords
  React.useEffect(() => {
    if (!open || !datesFetched) return;
    const platformParam = draftPlatform === "All"
      ? (localPlatforms.length > 0 ? localPlatforms.join(",") : undefined)
      : (Array.isArray(draftPlatform) ? draftPlatform.join(",") : draftPlatform);

    axiosInstance.get("/visibility-analysis/categories", { params: { platform: platformParam, ...dateParams } })
      .then(res => {
        if (res.data && Array.isArray(res.data)) {
          const cats = res.data.filter(c => c !== "All");
          setLocalCategories(cats);
          setDraftCategory(prev => {
            if (prev === "All") return "All";
            const currList = Array.isArray(prev) ? prev : [prev];
            const valid = currList.filter(c => cats.includes(c));
            if (valid.length === 0) return (Array.isArray(prev) && prev.length === 0) ? [] : "All";
            return (valid.length === cats.length && cats.length > 0) ? "All" : (valid.length === 1 ? valid[0] : valid);
          });
        }
      })
      .catch(() => { });

    axiosInstance.get("/visibility-analysis/keyword-types", { params: { platform: platformParam, ...dateParams } })
      .then(res => {
        if (res.data && Array.isArray(res.data)) {
          const kts = res.data.filter(k => k !== "All");
          setLocalKeywordTypes(kts);
          setDraftKeywordType(prev => {
            if (prev === "All" || (Array.isArray(prev) && prev.includes("All"))) return "All";
            const currList = Array.isArray(prev) ? prev : [prev];
            const valid = currList.filter(k => kts.includes(k));
            if (valid.length === 0) return (Array.isArray(prev) && prev.length === 0) ? [] : "All";
            return valid;
          });
        }
      })
      .catch(() => { });

    const catParam = draftCategory === "All" ? undefined : (Array.isArray(draftCategory) ? draftCategory.join(",") : draftCategory);
    axiosInstance.get("/visibility-analysis/keywords", { params: { platform: platformParam, category: catParam, ...dateParams } })
      .then(res => {
        if (res.data && Array.isArray(res.data)) {
          const kws = res.data.filter(k => k !== "All");
          setLocalKeywords(kws);
          setDraftKeyword(prev => {
            if (prev === "All" || (Array.isArray(prev) && prev.includes("All"))) return "All";
            const currList = Array.isArray(prev) ? prev : [prev];
            const valid = currList.filter(k => kws.includes(k));
            if (valid.length === 0) return (Array.isArray(prev) && prev.length === 0) ? [] : "All";
            return valid;
          });
        }
      })
      .catch(() => { });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftPlatform, draftCategory, localPlatformsKey, startDateStr, endDateStr, datesFetched, open]);

  // CASCADE: draftPlatform + selectedChannel + time period → brands & locations
  React.useEffect(() => {
    if (!open || !datesFetched) return;
    const channelParam = selectedChannel === "All" ? undefined : (Array.isArray(selectedChannel) ? selectedChannel.join(",") : selectedChannel);
    const platformParam = draftPlatform === "All"
      ? (localPlatforms.length > 0 ? localPlatforms.join(",") : undefined)
      : (Array.isArray(draftPlatform) ? draftPlatform.join(",") : draftPlatform);

    axiosInstance.get("/visibility-analysis/filter-options", {
      params: { filterType: "brands", channel: channelParam, platform: platformParam, ...dateParams }
    })
      .then(res => {
        if (res.data && Array.isArray(res.data.options)) {
          const brs = res.data.options.filter(b => b !== "All");
          setLocalBrands(brs);
          setDraftBrand(prev => {
            if (prev === "All" || (Array.isArray(prev) && prev.includes("All"))) return "All";
            const currList = Array.isArray(prev) ? prev : [prev];
            const valid = currList.filter(b => brs.includes(b));
            if (valid.length === 0) return (Array.isArray(prev) && prev.length === 0) ? [] : "All";
            return valid;
          });
        }
      })
      .catch(() => { });

    axiosInstance.get("/visibility-analysis/filter-options", {
      params: { filterType: "cities", channel: channelParam, platform: platformParam, ...dateParams }
    })
      .then(res => {
        if (res.data && Array.isArray(res.data.options)) {
          const locs = res.data.options.filter(l => l !== "All");
          setLocalLocations(locs);
          setDraftLocation(prev => {
            if (prev === "All" || (Array.isArray(prev) && prev.includes("All"))) return "All";
            const currList = Array.isArray(prev) ? prev : [prev];
            const valid = currList.filter(l => locs.includes(l));
            if (valid.length === 0) return (Array.isArray(prev) && prev.length === 0) ? [] : "All";
            return (valid.length === locs.length && locs.length > 0) ? "All" : (valid.length === 1 ? valid[0] : valid);
          });
        }
      })
      .catch(() => { });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftPlatform, selectedChannel, localPlatformsKey, startDateStr, endDateStr, datesFetched, open]);

  React.useEffect(() => { setSearchTerm(""); }, [activeTab]);

  const tabConfig = {
    platform: { options: localPlatforms, value: draftPlatform, onChange: setDraftPlatform },
    category: { options: localCategories, value: draftCategory, onChange: setDraftCategory },
    brand: { options: localBrands, value: draftBrand, onChange: setDraftBrand },
    location: { options: localLocations, value: draftLocation, onChange: setDraftLocation },
    keywordType: { options: localKeywordTypes, value: draftKeywordType, onChange: setDraftKeywordType },
    keyword: { options: localKeywords, value: draftKeyword, onChange: setDraftKeyword },
    rank: { options: localRanks, value: draftRank, onChange: setDraftRank },
  };

  const { options, value, onChange } = tabConfig[activeTab];

  const getSelected = (v, opts) => {
    if (v === "All" || (Array.isArray(v) && v.includes("All"))) return [...opts];
    if (Array.isArray(v)) return v;
    if (!v) return [];
    return [v];
  };

  const selected = getSelected(value, options);
  const filteredOptions = options.filter(o => o.toLowerCase().includes(searchTerm.toLowerCase()));

  const toggle = (opt) => {
    let next;
    if (activeTab === "rank") {
      next = opt;
    } else {
      if (selected.includes(opt)) {
        next = selected.filter(s => s !== opt && s !== "All");
      } else {
        next = [...selected.filter(s => s !== "All"), opt];
      }
    }
    if (activeTab !== "rank" && next.length === options.length && options.length > 0) onChange("All");
    else onChange(next);
  };

  const selectAll = () => onChange("All");
  const clearAll = () => onChange([]);

  const tabMeta = VIS_FILTER_TABS.find(t => t.key === activeTab);

  const countFor = (key) => {
    const cfg = tabConfig[key];
    const v = cfg.value;
    const opts = cfg.options;
    if (v === "All" || (Array.isArray(v) && v.includes("All"))) return 0;
    if (Array.isArray(v) && v.length === opts.length && opts.length > 0) return 0;
    if (Array.isArray(v)) return v.length;
    if (v) return 1;
    return 0;
  };

  const handleApply = () => {
    setPlatform(draftPlatform);
    setSelectedCategory(draftCategory);
    setSelectedBrand(draftBrand);
    setSelectedLocation(draftLocation);
    setSelectedKeywordType(draftKeywordType);
    setSelectedKeyword(draftKeyword);
    setSelectedRank(draftRank);
    onClose();
  };

  const handleCancel = () => { onClose(); };

  const handleResetAll = () => {
    setDraftPlatform("All");
    setDraftCategory("All");
    setDraftBrand("All");
    setDraftLocation("All");
    setDraftKeywordType(["All"]);
    setDraftKeyword(["All"]);
    setDraftRank("Top 10");
    setSearchTerm("");
  };

  const totalActiveCount = VIS_FILTER_TABS.reduce((sum, t) => sum + countFor(t.key), 0);

  return (
    <Dialog open={open} onClose={handleCancel} maxWidth="md" fullWidth
      PaperProps={{
        sx: {
          borderRadius: "18px",
          boxShadow: "0 30px 60px -15px rgba(0,0,0,0.22), 0 0 0 1px rgba(0,0,0,0.04)",
          overflow: "hidden", height: "540px",
          display: "flex", flexDirection: "column", background: "#fff",
        }
      }}
    >
      <Box sx={{ display: "flex", flex: 1, minHeight: 0 }}>
        {/* LEFT SIDEBAR */}
        <Box sx={{ width: 230, flexShrink: 0, background: "linear-gradient(180deg, #f8fafc 0%, #f1f5f9 100%)", borderRight: "1px solid #e2e8f0", display: "flex", flexDirection: "column" }}>
          <Box sx={{ px: 2.5, pt: 2.5, pb: 2, background: "linear-gradient(135deg, #1e3a5f 0%, #2563eb 100%)", display: "flex", alignItems: "center", gap: 1.2 }}>
            <Box sx={{ width: 32, height: 32, borderRadius: "10px", background: "rgba(255,255,255,0.18)", display: "flex", alignItems: "center", justifyContent: "center", backdropFilter: "blur(8px)" }}>
              <SlidersHorizontal size={16} color="white" />
            </Box>
            <Box>
              <Typography sx={{ fontSize: "0.95rem", fontWeight: 700, color: "white", fontFamily: "'Inter', 'Roboto', sans-serif", lineHeight: 1.2 }}>Filters</Typography>
              <Typography sx={{ fontSize: "0.65rem", fontWeight: 500, color: "rgba(255,255,255,0.7)", fontFamily: "'Inter', 'Roboto', sans-serif" }}>
                {totalActiveCount > 0 ? `${totalActiveCount} active` : "None active"}
              </Typography>
            </Box>
          </Box>
          <Box sx={{ pt: 1.5, pb: 1, flex: 1, overflowY: "auto" }}>
            {VIS_FILTER_TABS.map(tab => {
              const isActive = activeTab === tab.key;
              const cnt = countFor(tab.key);
              const TabIcon = tab.icon;
              return (
                <Box key={tab.key} onClick={() => setActiveTab(tab.key)}
                  sx={{
                    mx: 1, mb: 0.5, px: 1.8, py: 1.1, cursor: "pointer", display: "flex", alignItems: "center", gap: 1.2,
                    borderRadius: "10px", bgcolor: isActive ? "white" : "transparent",
                    color: isActive ? "#1e3a5f" : "#64748b", fontWeight: isActive ? 700 : 500,
                    fontSize: "0.83rem", fontFamily: "'Inter', 'Roboto', sans-serif",
                    transition: "all 0.2s cubic-bezier(0.4, 0, 0.2, 1)",
                    boxShadow: isActive ? "0 2px 8px rgba(37,99,235,0.10)" : "none",
                    border: isActive ? "1px solid rgba(37,99,235,0.12)" : "1px solid transparent",
                    "&:hover": { bgcolor: isActive ? "white" : "rgba(255,255,255,0.65)", transform: "translateX(2px)" },
                  }}
                >
                  <Box sx={{ width: 26, height: 26, borderRadius: "7px", background: isActive ? "linear-gradient(135deg, #2563eb, #3b82f6)" : "#e2e8f0", display: "flex", alignItems: "center", justifyContent: "center", transition: "all 0.2s ease" }}>
                    <TabIcon size={13} color={isActive ? "white" : "#94a3b8"} />
                  </Box>
                  <span style={{ flex: 1 }}>{tab.label}</span>
                  {cnt > 0 && (
                    <Box component="span" sx={{ background: isActive ? "linear-gradient(135deg, #2563eb, #3b82f6)" : "#94a3b8", color: "white", borderRadius: "6px", px: 0.7, py: 0.15, fontSize: "0.6rem", fontWeight: 700, minWidth: 18, textAlign: "center", lineHeight: "16px" }}>
                      {cnt}
                    </Box>
                  )}
                </Box>
              );
            })}
          </Box>
        </Box>

        {/* RIGHT CONTENT */}
        <Box sx={{ flex: 1, display: "flex", flexDirection: "column", minHeight: 0 }}>
          <Box sx={{ px: 3, pt: 2.5, pb: 1.5, position: "relative" }}>
            <IconButton onClick={handleCancel} sx={{ position: "absolute", top: 12, right: 12, width: 32, height: 32, bgcolor: "#f1f5f9", "&:hover": { bgcolor: "#e2e8f0" }, transition: "all 0.15s ease" }}>
              <X size={16} color="#64748b" />
            </IconButton>
            <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", pr: 5 }}>
              <Box>
                <Typography sx={{ fontWeight: 700, fontSize: "1.1rem", fontFamily: "'Inter', 'Roboto', sans-serif", color: "#0f172a", letterSpacing: "-0.01em" }}>{tabMeta?.label}</Typography>
                <Typography sx={{ fontSize: "0.76rem", color: "#94a3b8", mt: 0.2, fontFamily: "'Inter', 'Roboto', sans-serif" }}>Select {tabMeta?.label.toLowerCase()}s to filter your dashboard</Typography>
              </Box>
              <Box sx={{ background: selected.length === options.length ? "linear-gradient(135deg, #2563eb, #3b82f6)" : "#f1f5f9", color: selected.length === options.length ? "white" : "#475569", borderRadius: "20px", px: 1.5, py: 0.4, fontSize: "0.72rem", fontWeight: 600, whiteSpace: "nowrap", fontFamily: "'Inter', 'Roboto', sans-serif", transition: "all 0.2s ease" }}>
                {selected.length === options.length ? "All" : selected.length} selected
              </Box>
            </Box>
            <Box sx={{ display: "flex", alignItems: "center", gap: 0.8, mt: 1.5 }}>
              <Button size="small" variant="outlined" onClick={selectAll} sx={{ textTransform: "none", borderRadius: "8px", fontSize: "0.72rem", fontWeight: 600, borderColor: "#e2e8f0", color: "#334155", px: 1.5, py: 0.3, fontFamily: "'Inter', 'Roboto', sans-serif", "&:hover": { borderColor: "#2563eb", color: "#2563eb", bgcolor: "#eff6ff" }, transition: "all 0.15s ease" }}>Select all</Button>
              <Button size="small" variant="outlined" onClick={clearAll} sx={{ textTransform: "none", borderRadius: "8px", fontSize: "0.72rem", fontWeight: 600, borderColor: "#e2e8f0", color: "#334155", px: 1.5, py: 0.3, fontFamily: "'Inter', 'Roboto', sans-serif", "&:hover": { borderColor: "#ef4444", color: "#ef4444", bgcolor: "#fef2f2" }, transition: "all 0.15s ease" }}>Clear</Button>
              <TextField size="small" placeholder="Search..." value={searchTerm} onChange={(e) => setSearchTerm(e.target.value)}
                InputProps={{ startAdornment: <Search size={14} style={{ marginRight: 6, color: "#94a3b8" }} />, sx: { borderRadius: "10px", bgcolor: "#f8fafc", height: "32px", fontSize: "0.78rem", fontFamily: "'Inter', 'Roboto', sans-serif", "& fieldset": { borderColor: "#e2e8f0" }, "&:hover fieldset": { borderColor: "#cbd5e1 !important" }, "&.Mui-focused fieldset": { borderColor: "#2563eb !important", borderWidth: "1.5px !important" } } }}
                sx={{ ml: "auto", width: 190 }}
              />
            </Box>
          </Box>
          <Divider sx={{ borderColor: "#f1f5f9" }} />
          <Box sx={{ flex: 1, overflowY: "auto", px: 1.5, py: 0.5, "&::-webkit-scrollbar": { width: "5px" }, "&::-webkit-scrollbar-track": { bgcolor: "transparent" }, "&::-webkit-scrollbar-thumb": { bgcolor: "#d1d5db", borderRadius: "10px" }, "&::-webkit-scrollbar-thumb:hover": { bgcolor: "#9ca3af" } }}>
            {filteredOptions.length === 0 ? (
              activeTab === "rank" && localRanks.length === 0 ? (
                <Box sx={{ py: 1.5, px: 0.5 }}>
                  <Skeleton height={40} sx={{ mb: 1, borderRadius: "10px" }} />
                  <Skeleton height={40} sx={{ mb: 1, borderRadius: "10px" }} />
                  <Skeleton height={40} sx={{ mb: 1, borderRadius: "10px" }} />
                  <Skeleton height={40} sx={{ borderRadius: "10px" }} />
                </Box>
              ) : (
                <Box sx={{ textAlign: "center", py: 6 }}>
                  <Search size={32} color="#cbd5e1" style={{ marginBottom: 8 }} />
                  <Typography sx={{ color: "#94a3b8", fontSize: "0.85rem", fontFamily: "'Inter', 'Roboto', sans-serif" }}>No results found</Typography>
                </Box>
              )
            ) : (
              filteredOptions.map((opt) => {
                const isChecked = selected.includes(opt);
                return (
                  <Box key={opt} onClick={() => toggle(opt)}
                    sx={{ display: "flex", alignItems: "center", gap: 1.5, px: 1.5, py: 1, mx: 0.5, my: 0.3, cursor: "pointer", borderRadius: "10px", bgcolor: isChecked ? "#eff6ff" : "transparent", border: isChecked ? "1px solid #bfdbfe" : "1px solid transparent", transition: "all 0.15s cubic-bezier(0.4, 0, 0.2, 1)", "&:hover": { bgcolor: isChecked ? "#dbeafe" : "#f8fafc", transform: "translateX(2px)" } }}
                  >
                    <Checkbox size="small" checked={isChecked} sx={{ p: 0.3, color: "#cbd5e1", "&.Mui-checked": { color: "#2563eb" }, transition: "all 0.15s ease" }} />
                    <Typography sx={{ fontSize: "0.84rem", fontWeight: isChecked ? 600 : 450, color: isChecked ? "#1e40af" : "#475569", fontFamily: "'Inter', 'Roboto', sans-serif", transition: "all 0.15s ease", textTransform: 'capitalize' }}>{opt}</Typography>
                  </Box>
                );
              })
            )}
          </Box>
        </Box>
      </Box>

      {/* FOOTER */}
      <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", borderTop: "1px solid #e2e8f0", px: 3, py: 1.8, background: "linear-gradient(180deg, #ffffff 0%, #fafbfc 100%)" }}>
        <Button variant="text" onClick={handleResetAll} startIcon={<X size={14} />} sx={{ textTransform: "none", borderRadius: "10px", fontWeight: 600, fontSize: "0.78rem", color: "#ef4444", px: 1.5, fontFamily: "'Inter', 'Roboto', sans-serif", "&:hover": { bgcolor: "#fef2f2" }, transition: "all 0.15s ease" }}>Reset All</Button>
        <Box sx={{ display: "flex", gap: 1.2 }}>
          <Button variant="outlined" onClick={handleCancel} sx={{ textTransform: "none", borderRadius: "10px", fontWeight: 600, fontSize: "0.78rem", borderColor: "#e2e8f0", color: "#64748b", px: 2.5, fontFamily: "'Inter', 'Roboto', sans-serif", "&:hover": { borderColor: "#cbd5e1", bgcolor: "#f8fafc" }, transition: "all 0.15s ease" }}>Cancel</Button>
          <Button variant="contained" onClick={handleApply} sx={{ textTransform: "none", borderRadius: "10px", fontWeight: 700, fontSize: "0.8rem", background: "linear-gradient(135deg, #2563eb 0%, #1d4ed8 100%)", color: "white", px: 3.5, py: 0.8, fontFamily: "'Inter', 'Roboto', sans-serif", boxShadow: "0 4px 14px rgba(37,99,235,0.35)", "&:hover": { background: "linear-gradient(135deg, #1d4ed8 0%, #1e40af 100%)", boxShadow: "0 6px 20px rgba(37,99,235,0.45)", transform: "translateY(-1px)" }, transition: "all 0.2s cubic-bezier(0.4, 0, 0.2, 1)" }}>Apply Filters</Button>
        </Box>
      </Box>
    </Dialog>
  );
}

/* ═══════════════════════════════════════════════════════════════════
   PRICING ANALYSIS FILTER MODAL — Channel, Platform, Category, Brand, Location, MSL
   ═══════════════════════════════════════════════════════════════════ */
const PRICING_FILTER_TABS = [
  { key: "channel", label: "Channel", icon: Layers },
  { key: "category", label: "Category", icon: LayoutGrid },
  { key: "brand", label: "Brand", icon: Tag },
  { key: "location", label: "Location", icon: MapPin },
  { key: "msl", label: "Top SKU", icon: Hash },
  { key: "sapCode", label: "SAP Code", icon: Hash },
];

function PricingFilterModal({
  open, onClose,
  channels = [], selectedChannel, setSelectedChannel,
  platforms = [], platform, setPlatform,
  categories = [], selectedCategory, setSelectedCategory,
  subCategories = [], selectedSubCategory = "All", setSelectedSubCategory,
  brands = [], selectedBrand, setSelectedBrand,
  subBrands = [], selectedSubBrand = "All", setSelectedSubBrand,
  locations = [], selectedLocation, setSelectedLocation,
  msls = [], selectedMsl = "All", setSelectedMsl,
  sapCodes = [], selectedSapCode = "All", setSelectedSapCode,
  productTypes = [], selectedProductType = "All", setSelectedProductType,
  hideChannel = false,
  timeStart, timeEnd, datesFetched = true,
}) {
  const isDrlUser = React.useMemo(() => {
    try {
      const u = JSON.parse(sessionStorage.getItem('user') || sessionStorage.getItem('kiryana_user') || '{}');
      return u?.dbName?.toLowerCase() === 'drl';
    } catch (e) {
      return false;
    }
  }, []);

  const isMarsUser = React.useMemo(() => {
    try {
      const u = JSON.parse(sessionStorage.getItem('user') || sessionStorage.getItem('kiryana_user') || '{}');
      const db = u?.dbName?.toLowerCase();
      return db === 'mars' || db === 'mars_petcare' || db === 'mars_dmart' || db?.includes('mars');
    } catch (e) {
      return false;
    }
  }, []);

  const [draftSubBrand, setDraftSubBrand] = React.useState(selectedSubBrand);
  const [localSubBrands, setLocalSubBrands] = React.useState(subBrands);

  const [draftSubCategory, setDraftSubCategory] = React.useState(selectedSubCategory);
  const [localSubCategories, setLocalSubCategories] = React.useState(subCategories);

  const [draftProductType, setDraftProductType] = React.useState(selectedProductType);
  const [localProductTypes, setLocalProductTypes] = React.useState(productTypes && productTypes.length > 0 ? productTypes : ["Silver", "Bronze", "Gold"]);

  React.useEffect(() => {
    if (subBrands && subBrands.length > 0) {
      setLocalSubBrands(subBrands);
    }
  }, [subBrands]);

  const hasSubBrands = (localSubBrands && localSubBrands.length > 0) || (subBrands && subBrands.length > 0);

  React.useEffect(() => {
    setLocalSubCategories(Array.isArray(subCategories) ? subCategories : []);
  }, [subCategories]);

  // Only show Sub-category tab/page when sub_category column is present in rb_pdp_olap
  const hasSubCategories = Array.isArray(subCategories) && subCategories.length > 0;

  const baseTabs = hideChannel ? PRICING_FILTER_TABS.filter(t => t.key !== "channel") : PRICING_FILTER_TABS;
  const tabsWithExtras = React.useMemo(() => {
    let nextTabs = [...baseTabs];
    if (!isDrlUser) {
      nextTabs = nextTabs.filter(t => t.key !== "sapCode");
    }
    if (hasSubCategories) {
      const catIdx = nextTabs.findIndex(t => t.key === "category");
      const subCatTab = { key: "subCategory", label: "Sub-category", icon: ListFilter };
      if (catIdx !== -1) {
        nextTabs.splice(catIdx + 1, 0, subCatTab);
      } else {
        nextTabs.unshift(subCatTab);
      }
    }
    if (isMarsUser) {
      const catIdx = nextTabs.findIndex(t => t.key === "category");
      if (catIdx !== -1) {
        nextTabs.splice(catIdx + 1, 0, { key: "productType", label: "Product Type", icon: Tag });
      } else {
        nextTabs.push({ key: "productType", label: "Product Type", icon: Tag });
      }
    }
    if (hasSubBrands) {
      const brandIdx = nextTabs.findIndex(t => t.key === "brand");
      if (brandIdx !== -1) {
        nextTabs.splice(brandIdx + 1, 0, { key: "subBrand", label: "Sub Brand", icon: Tag });
      }
    }
    return nextTabs;
  }, [baseTabs, hasSubCategories, hasSubBrands, isMarsUser, isDrlUser]);

  const availableTabs = tabsWithExtras;
  const [activeTab, setActiveTab] = React.useState(hideChannel ? "category" : "channel");
  const [searchTerm, setSearchTerm] = React.useState("");

  React.useEffect(() => {
    if (!availableTabs.some(t => t.key === activeTab)) {
      setActiveTab(availableTabs[0]?.key || "category");
    }
  }, [availableTabs, activeTab]);

  // ─── Draft (local) state — never touches FilterContext until Apply ───
  const [draftChannel, setDraftChannel] = React.useState(selectedChannel);
  const [draftPlatform, setDraftPlatform] = React.useState(platform);
  const [draftCategory, setDraftCategory] = React.useState(selectedCategory);
  const [draftBrand, setDraftBrand] = React.useState(selectedBrand);
  const [draftLocation, setDraftLocation] = React.useState(selectedLocation);
  const [draftMsl, setDraftMsl] = React.useState(selectedMsl);
  const [draftSapCode, setDraftSapCode] = React.useState(selectedSapCode);

  // ─── Local option lists ───
  const [localPlatforms, setLocalPlatforms] = React.useState(platforms);
  const [localCategories, setLocalCategories] = React.useState(categories);
  const [localBrands, setLocalBrands] = React.useState(brands);
  const [localSapCodes, setLocalSapCodes] = React.useState(sapCodes);

  React.useEffect(() => {
    if (sapCodes && sapCodes.length > 0) {
      setLocalSapCodes(sapCodes);
    }
  }, [sapCodes]);

  const { startDate: prStartStr, endDate: prEndStr, dateParams: prDateParams } = getModalDateParams(timeStart, timeEnd, datesFetched);

  React.useEffect(() => {
    if (open) {
      setDraftChannel(selectedChannel);
      setDraftPlatform(platform);
      setDraftCategory(selectedCategory);
      setDraftSubCategory(selectedSubCategory);
      setDraftBrand(selectedBrand);
      setDraftSubBrand(selectedSubBrand);
      setDraftLocation(selectedLocation);
      setDraftMsl(selectedMsl);
      setDraftSapCode(selectedSapCode);
      setDraftProductType(selectedProductType);

      setLocalPlatforms(platforms);
      setLocalCategories(categories);
      setLocalSubCategories(Array.isArray(subCategories) ? subCategories : []);
      setLocalBrands(brands);
      setLocalSubBrands(subBrands);
      setLocalSapCodes(sapCodes);

      if (isMarsUser && datesFetched) {
        axiosInstance.get("/watchtower/product-categories", { params: { ...prDateParams } })
          .then(res => {
            if (res.data && Array.isArray(res.data)) {
              const validSet = new Set(['silver', 'bronze', 'gold']);
              const filtered = res.data.filter(val => {
                if (!val) return false;
                const s = String(val).trim().toLowerCase();
                return validSet.has(s);
              });
              const formatted = filtered.map(v => {
                const s = String(v).trim();
                return s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();
              });
              const uniqueTypes = [...new Set(formatted)];
              const finalTypes = uniqueTypes.length > 0 ? uniqueTypes : ["Silver", "Bronze", "Gold"];
              setLocalProductTypes(finalTypes);
            }
          })
          .catch(() => {
            setLocalProductTypes(["Silver", "Bronze", "Gold"]);
          });
      }

      setActiveTab(hideChannel ? "category" : "channel");
      setSearchTerm("");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, datesFetched, prStartStr, prEndStr]);

  // CASCADE: when draftChannel or time period changes → fetch available platforms
  React.useEffect(() => {
    if (!open || !datesFetched) return;
    const channelParam = draftChannel === "All" ? undefined : (Array.isArray(draftChannel) ? draftChannel.join(",") : draftChannel);

    axiosInstance.get("/watchtower/platforms", { params: { channel: channelParam, ...prDateParams } })
      .then(res => {
        if (res.data && Array.isArray(res.data)) {
          setLocalPlatforms(res.data);
          setDraftPlatform(prev => {
            if (prev === "All") return "All";
            const currList = Array.isArray(prev) ? prev : [prev];
            const valid = currList.filter(p => res.data.includes(p));
            if (valid.length === 0) return (Array.isArray(prev) && prev.length === 0) ? [] : "All";
            return valid.length === res.data.length && res.data.length > 0 ? "All" : (valid.length === 1 ? valid[0] : valid);
          });
        }
      })
      .catch(() => { });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftChannel, open, datesFetched, prStartStr, prEndStr]);

  // CASCADE: when draftPlatform or time period changes → refetch categories and brands
  React.useEffect(() => {
    if (!open || !datesFetched) return;
    const platformParam = draftPlatform === "All"
      ? (localPlatforms.length > 0 ? localPlatforms.join(",") : undefined)
      : (Array.isArray(draftPlatform) ? draftPlatform.join(",") : draftPlatform);

    // Categories
    axiosInstance.get("/watchtower/categories", { params: { platform: platformParam, ...prDateParams } })
      .then(res => {
        if (res.data && Array.isArray(res.data)) {
          const cats = res.data.filter(c => c !== "All");
          setLocalCategories(cats);
          setDraftCategory(prev => {
            if (prev === "All") return "All";
            const currList = Array.isArray(prev) ? prev : [prev];
            const valid = currList.filter(c => cats.includes(c));
            if (valid.length === 0) return (Array.isArray(prev) && prev.length === 0) ? [] : "All";
            return valid.length === cats.length && cats.length > 0 ? "All" : (valid.length === 1 ? valid[0] : valid);
          });
        }
      })
      .catch(() => { });

    // Brands
    axiosInstance.get("/watchtower/brands", { params: { platform: platformParam, ...prDateParams } })
      .then(res => {
        if (res.data && Array.isArray(res.data)) {
          setLocalBrands(res.data);
          setDraftBrand(prev => {
            if (prev === "All") return "All";
            const currList = Array.isArray(prev) ? prev : [prev];
            const valid = currList.filter(b => res.data.includes(b));
            if (valid.length === 0) return (Array.isArray(prev) && prev.length === 0) ? [] : "All";
            return valid.length === res.data.length && res.data.length > 0 ? "All" : (valid.length === 1 ? valid[0] : valid);
          });
        }
      })
      .catch(() => { });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftPlatform, localPlatforms.join(","), open, datesFetched, prStartStr, prEndStr]);

  // CASCADE: draftPlatform, draftCategory, draftBrand, time period → subBrands
  React.useEffect(() => {
    if (!open || !datesFetched) return;

    const params = { ...prDateParams };
    if (draftPlatform && draftPlatform !== "All") {
      params.platform = Array.isArray(draftPlatform) ? draftPlatform.join(",") : draftPlatform;
    }
    if (draftCategory && draftCategory !== "All") {
      params.category = Array.isArray(draftCategory) ? draftCategory.join(",") : draftCategory;
    }
    if (draftBrand && draftBrand !== "All") {
      params.brand = Array.isArray(draftBrand) ? draftBrand.join(",") : draftBrand;
    }

    axiosInstance.get("/watchtower/sub-brands", { params })
      .then(res => {
        if (res.data && Array.isArray(res.data)) {
          setLocalSubBrands(res.data);
          setDraftSubBrand(prev => {
            if (prev === "All" || (Array.isArray(prev) && prev.includes("All"))) return "All";
            const currList = Array.isArray(prev) ? prev : [prev];
            const valid = currList.filter(s => res.data.includes(s));
            if (valid.length === 0) return (Array.isArray(prev) && prev.length === 0) ? [] : "All";
            return valid.length === res.data.length && res.data.length > 0 ? "All" : (valid.length === 1 ? valid[0] : valid);
          });
        }
      })
      .catch(() => { });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftPlatform, draftCategory, draftBrand, open, datesFetched, prStartStr, prEndStr]);

  // CASCADE: draftChannel, draftPlatform, draftCategory, draftBrand, draftSubBrand → subCategories
  React.useEffect(() => {
    if (!open || !hasSubCategories) return;

    const params = {};
    if (draftChannel && draftChannel !== "All") {
      params.channel = Array.isArray(draftChannel) ? draftChannel.join(",") : draftChannel;
    }
    if (draftPlatform && draftPlatform !== "All") {
      params.platform = Array.isArray(draftPlatform) ? draftPlatform.join(",") : draftPlatform;
    }
    if (draftCategory && draftCategory !== "All") {
      params.category = Array.isArray(draftCategory) ? draftCategory.join(",") : draftCategory;
    }
    if (draftBrand && draftBrand !== "All") {
      params.brand = Array.isArray(draftBrand) ? draftBrand.join(",") : draftBrand;
    }
    if (draftSubBrand && draftSubBrand !== "All") {
      params.subBrand = Array.isArray(draftSubBrand) ? draftSubBrand.join(",") : draftSubBrand;
    }

    axiosInstance.get("/pricing-analysis/sub-categories", { params })
      .then(res => {
        if (res.data && Array.isArray(res.data)) {
          setLocalSubCategories(res.data);
          setDraftSubCategory(prev => {
            if (prev === "All" || (Array.isArray(prev) && prev.includes("All"))) return "All";
            const currList = Array.isArray(prev) ? prev : [prev];
            const valid = currList.filter(s => res.data.some(opt => opt.toLowerCase() === String(s).toLowerCase()));
            if (valid.length === 0) return (Array.isArray(prev) && prev.length === 0) ? [] : "All";
            return (valid.length === res.data.length && res.data.length > 0) ? "All" : (valid.length === 1 ? valid[0] : valid);
          });
        }
      })
      .catch(() => { });
  }, [draftChannel, draftPlatform, draftCategory, draftBrand, draftSubBrand, open, hasSubCategories]);

  // CASCADE: draftPlatform, draftCategory, draftBrand, draftSubBrand, time period → sapCodes
  React.useEffect(() => {
    if (!open || !isDrlUser || !datesFetched) return;

    const params = { ...prDateParams };
    if (draftPlatform && draftPlatform !== "All") {
      params.platform = Array.isArray(draftPlatform) ? draftPlatform.join(",") : draftPlatform;
    }
    if (draftCategory && draftCategory !== "All") {
      params.category = Array.isArray(draftCategory) ? draftCategory.join(",") : draftCategory;
    }
    if (draftBrand && draftBrand !== "All") {
      params.brand = Array.isArray(draftBrand) ? draftBrand.join(",") : draftBrand;
    }
    if (draftSubBrand && draftSubBrand !== "All") {
      params.subBrand = Array.isArray(draftSubBrand) ? draftSubBrand.join(",") : draftSubBrand;
    }

    axiosInstance.get("/watchtower/products-with-sap", { params })
      .then(res => {
        if (res.data && Array.isArray(res.data)) {
          const codes = [...new Set(res.data.map(p => p.sapCode || p.webPid).filter(Boolean))];
          setLocalSapCodes(codes);
          setDraftSapCode(prev => {
            if (prev === "All" || (Array.isArray(prev) && prev.includes("All"))) return "All";
            const currList = Array.isArray(prev) ? prev : [prev];
            const valid = currList.filter(s => codes.includes(s));
            if (valid.length === 0) return (Array.isArray(prev) && prev.length === 0) ? [] : "All";
            return valid.length === codes.length && codes.length > 0 ? "All" : (valid.length === 1 ? valid[0] : valid);
          });
        }
      })
      .catch(() => { });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftPlatform, draftCategory, draftBrand, draftSubBrand, open, isDrlUser, datesFetched, prStartStr, prEndStr]);

  React.useEffect(() => { setSearchTerm(""); }, [activeTab]);

  const tabConfig = {
    channel: { options: channels, value: draftChannel, onChange: setDraftChannel },
    platform: { options: localPlatforms, value: draftPlatform, onChange: setDraftPlatform },
    category: { options: localCategories, value: draftCategory, onChange: setDraftCategory },
    subCategory: { options: localSubCategories, value: draftSubCategory, onChange: setDraftSubCategory },
    productType: { options: localProductTypes && localProductTypes.length > 0 ? localProductTypes : ["Silver", "Bronze", "Gold"], value: draftProductType, onChange: setDraftProductType },
    brand: { options: localBrands, value: draftBrand, onChange: setDraftBrand },
    subBrand: { options: localSubBrands, value: draftSubBrand, onChange: setDraftSubBrand },
    location: { options: locations, value: draftLocation, onChange: setDraftLocation },
    msl: { options: msls.length > 0 ? msls : ["0", "1"], value: draftMsl, onChange: setDraftMsl },
    sapCode: { options: localSapCodes, value: draftSapCode, onChange: setDraftSapCode },
  };

  const { options = [], value, onChange } = tabConfig[activeTab] || {};

  const getSelected = (v, opts) => {
    if (!opts) return [];
    if (v === "All" || (Array.isArray(v) && v.includes("All"))) return [...opts];
    if (Array.isArray(v)) return v;
    if (!v) return [];
    return [v];
  };

  const selected = getSelected(value, options);
  const filteredOptions = activeTab === "msl" ? options : (options || []).filter(o => o.toLowerCase().includes(searchTerm.toLowerCase()));

  const toggle = (opt) => {
    let next;
    if (selected.includes(opt)) {
      next = selected.filter(s => s !== opt && s !== "All");
    } else {
      next = [...selected.filter(s => s !== "All"), opt];
    }
    if (next.length === options.length && options.length > 0) onChange("All");
    else onChange(next);
  };

  const selectAll = () => onChange("All");
  const clearAll = () => onChange([]);

  const tabMeta = availableTabs.find(t => t.key === activeTab);

  const countFor = (key) => {
    const cfg = tabConfig[key];
    if (!cfg) return 0;
    const v = cfg.value;
    const opts = cfg.options || [];
    if (v === "All" || (Array.isArray(v) && v.includes("All"))) return 0;
    if (Array.isArray(v) && v.length === opts.length && opts.length > 0) return 0;
    if (Array.isArray(v)) return v.length;
    if (v) return 1;
    return 0;
  };

  const handleApply = () => {
    setSelectedChannel(draftChannel);
    setPlatform(draftPlatform);
    setSelectedCategory(draftCategory);
    if (setSelectedSubCategory) setSelectedSubCategory(draftSubCategory);
    setSelectedBrand(draftBrand);
    if (setSelectedSubBrand) setSelectedSubBrand(draftSubBrand);
    setSelectedLocation(draftLocation);
    if (setSelectedMsl) setSelectedMsl(draftMsl);
    if (setSelectedSapCode) setSelectedSapCode(draftSapCode);
    if (setSelectedProductType) setSelectedProductType(draftProductType);
    onClose();
  };

  const handleCancel = () => onClose();

  const handleResetAll = () => {
    if (!hideChannel) {
      setDraftChannel("All");
      setDraftPlatform("All");
    }
    setDraftCategory("All");
    setDraftSubCategory("All");
    setDraftProductType("All");
    setDraftBrand("All");
    setDraftSubBrand("All");
    setDraftLocation("All");
    setDraftMsl("All");
    setDraftSapCode("All");
    setSearchTerm("");
  };

  const totalActiveCount = availableTabs.reduce((sum, t) => sum + countFor(t.key), 0);

  return (
    <Dialog open={open} onClose={handleCancel} maxWidth="md" fullWidth PaperProps={{ sx: { borderRadius: "18px", boxShadow: "0 30px 60px -15px rgba(0,0,0,0.22), 0 0 0 1px rgba(0,0,0,0.04)", overflow: "hidden", height: "540px", display: "flex", flexDirection: "column", background: "#fff", } }}>
      <Box sx={{ display: "flex", flex: 1, minHeight: 0 }}>
        <Box sx={{ width: 230, flexShrink: 0, background: "linear-gradient(180deg, #f8fafc 0%, #f1f5f9 100%)", borderRight: "1px solid #e2e8f0", display: "flex", flexDirection: "column", }}>
          <Box sx={{ px: 2.5, pt: 2.5, pb: 2, background: "linear-gradient(135deg, #1e3a5f 0%, #2563eb 100%)", display: "flex", alignItems: "center", gap: 1.2, }}>
            <Box sx={{ width: 32, height: 32, borderRadius: "10px", background: "rgba(255,255,255,0.18)", display: "flex", alignItems: "center", justifyContent: "center", backdropFilter: "blur(8px)", }}>
              <SlidersHorizontal size={16} color="white" />
            </Box>
            <Box>
              <Typography sx={{ fontSize: "0.95rem", fontWeight: 700, color: "white", fontFamily: "'Inter', 'Roboto', sans-serif", lineHeight: 1.2, }}>Filters</Typography>
              <Typography sx={{ fontSize: "0.65rem", fontWeight: 500, color: "rgba(255,255,255,0.7)", fontFamily: "'Inter', 'Roboto', sans-serif", }}>{totalActiveCount > 0 ? `${totalActiveCount} active` : "None active"}</Typography>
            </Box>
          </Box>
          <Box sx={{ pt: 1.5, pb: 1, flex: 1, overflowY: "auto" }}>
            {availableTabs.map(tab => {
              const isActive = activeTab === tab.key;
              const cnt = countFor(tab.key);
              const TabIcon = tab.icon;
              return (
                <Box key={tab.key} onClick={() => setActiveTab(tab.key)} sx={{ mx: 1, mb: 0.5, px: 1.8, py: 1.3, cursor: "pointer", display: "flex", alignItems: "center", gap: 1.2, borderRadius: "10px", bgcolor: isActive ? "white" : "transparent", color: isActive ? "#1e3a5f" : "#64748b", fontWeight: isActive ? 700 : 500, fontSize: "0.85rem", fontFamily: "'Inter', 'Roboto', sans-serif", transition: "all 0.2s cubic-bezier(0.4, 0, 0.2, 1)", boxShadow: isActive ? "0 2px 8px rgba(37,99,235,0.10)" : "none", border: isActive ? "1px solid rgba(37,99,235,0.12)" : "1px solid transparent", "&:hover": { bgcolor: isActive ? "white" : "rgba(255,255,255,0.65)", transform: "translateX(2px)", }, }}>
                  <Box sx={{ width: 28, height: 28, borderRadius: "8px", background: isActive ? "linear-gradient(135deg, #2563eb, #3b82f6)" : "#e2e8f0", display: "flex", alignItems: "center", justifyContent: "center", transition: "all 0.2s ease", }}>
                    <TabIcon size={14} color={isActive ? "white" : "#94a3b8"} />
                  </Box>
                  <span style={{ flex: 1 }}>{tab.label}</span>
                  {cnt > 0 && (
                    <Box component="span" sx={{ background: isActive ? "linear-gradient(135deg, #2563eb, #3b82f6)" : "#94a3b8", color: "white", borderRadius: "6px", px: 0.7, py: 0.15, fontSize: "0.6rem", fontWeight: 700, minWidth: 18, textAlign: "center", lineHeight: "16px", }}>{cnt}</Box>
                  )}
                </Box>
              );
            })}
          </Box>
        </Box>
        <Box sx={{ flex: 1, display: "flex", flexDirection: "column", minHeight: 0 }}>
          <Box sx={{ px: 3, pt: 2.5, pb: 1.5, position: "relative" }}>
            <IconButton onClick={handleCancel} sx={{ position: "absolute", top: 12, right: 12, width: 32, height: 32, bgcolor: "#f1f5f9", "&:hover": { bgcolor: "#e2e8f0" }, transition: "all 0.15s ease", }}>
              <X size={16} color="#64748b" />
            </IconButton>
            <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", pr: 5 }}>
              <Box>
                <Typography sx={{ fontWeight: 700, fontSize: "1.1rem", fontFamily: "'Inter', 'Roboto', sans-serif", color: "#0f172a", letterSpacing: "-0.01em" }}>{tabMeta?.label}</Typography>
                <Typography sx={{ fontSize: "0.76rem", color: "#94a3b8", mt: 0.2, fontFamily: "'Inter', 'Roboto', sans-serif" }}>Select {tabMeta?.label.toLowerCase()}s to filter your dashboard</Typography>
              </Box>
              <Box sx={{ background: selected.length === options.length ? "linear-gradient(135deg, #2563eb, #3b82f6)" : "#f1f5f9", color: selected.length === options.length ? "white" : "#475569", borderRadius: "20px", px: 1.5, py: 0.4, fontSize: "0.72rem", fontWeight: 600, whiteSpace: "nowrap", fontFamily: "'Inter', 'Roboto', sans-serif", transition: "all 0.2s ease", }}>{selected.length === options.length ? "All" : selected.length} selected</Box>
            </Box>
            <Box sx={{ display: "flex", alignItems: "center", gap: 0.8, mt: 1.5 }}>
              <Button size="small" variant="outlined" onClick={selectAll} sx={{ textTransform: "none", borderRadius: "8px", fontSize: "0.72rem", fontWeight: 600, borderColor: "#e2e8f0", color: "#334155", px: 1.5, py: 0.3, fontFamily: "'Inter', 'Roboto', sans-serif", "&:hover": { borderColor: "#2563eb", color: "#2563eb", bgcolor: "#eff6ff" }, transition: "all 0.15s ease", }}>Select all</Button>
              <Button size="small" variant="outlined" onClick={clearAll} sx={{ textTransform: "none", borderRadius: "8px", fontSize: "0.72rem", fontWeight: 600, borderColor: "#e2e8f0", color: "#334155", px: 1.5, py: 0.3, fontFamily: "'Inter', 'Roboto', sans-serif", "&:hover": { borderColor: "#ef4444", color: "#ef4444", bgcolor: "#fef2f2" }, transition: "all 0.15s ease", }}>Clear</Button>
              <TextField size="small" placeholder="Search..." value={searchTerm} onChange={(e) => setSearchTerm(e.target.value)} InputProps={{ startAdornment: <Search size={14} style={{ marginRight: 6, color: "#94a3b8" }} />, sx: { borderRadius: "10px", bgcolor: "#f8fafc", height: "32px", fontSize: "0.78rem", fontFamily: "'Inter', 'Roboto', sans-serif", "& fieldset": { borderColor: "#e2e8f0" }, "&:hover fieldset": { borderColor: "#cbd5e1 !important" }, "&.Mui-focused fieldset": { borderColor: "#2563eb !important", borderWidth: "1.5px !important" }, }, }} sx={{ ml: "auto", width: 190 }} />
            </Box>
          </Box>
          <Divider sx={{ borderColor: "#f1f5f9" }} />
          <Box sx={{ flex: 1, overflowY: "auto", px: 1.5, py: 0.5, "&::-webkit-scrollbar": { width: "5px" }, "&::-webkit-scrollbar-track": { bgcolor: "transparent" }, "&::-webkit-scrollbar-thumb": { bgcolor: "#d1d5db", borderRadius: "10px" }, "&::-webkit-scrollbar-thumb:hover": { bgcolor: "#9ca3af" }, }}>
            {filteredOptions.length === 0 ? (
              <Box sx={{ textAlign: "center", py: 6 }}><Search size={32} color="#cbd5e1" style={{ marginBottom: 8 }} /><Typography sx={{ color: "#94a3b8", fontSize: "0.85rem", fontFamily: "'Inter', 'Roboto', sans-serif" }}>No results found</Typography></Box>
            ) : (
              filteredOptions.map((opt) => {
                const isChecked = selected.includes(opt);
                return (
                  <Box key={opt} onClick={() => toggle(opt)} sx={{ display: "flex", alignItems: "center", gap: 1.5, px: 1.5, py: 1, mx: 0.5, my: 0.3, cursor: "pointer", borderRadius: "10px", bgcolor: isChecked ? "#eff6ff" : "transparent", border: isChecked ? "1px solid #bfdbfe" : "1px solid transparent", transition: "all 0.15s cubic-bezier(0.4, 0, 0.2, 1)", "&:hover": { bgcolor: isChecked ? "#dbeafe" : "#f8fafc", transform: "translateX(2px)", }, }}>
                    <Checkbox size="small" checked={isChecked} sx={{ p: 0.3, color: "#cbd5e1", "&.Mui-checked": { color: "#2563eb" }, transition: "all 0.15s ease", }} />
                    <Typography sx={{ fontSize: "0.84rem", fontWeight: isChecked ? 600 : 450, color: isChecked ? "#1e40af" : "#475569", fontFamily: "'Inter', 'Roboto', sans-serif", transition: "all 0.15s ease", textTransform: activeTab === "msl" ? 'none' : 'capitalize' }}>{activeTab === "msl" ? (opt === "1" ? "Top SKUs" : (opt === "0" ? "All SKUs" : opt)) : opt}</Typography>
                  </Box>
                );
              })
            )}
          </Box>
        </Box>
      </Box>
      <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", borderTop: "1px solid #e2e8f0", px: 3, py: 1.8, background: "linear-gradient(180deg, #ffffff 0%, #fafbfc 100%)", }}>
        <Button variant="text" onClick={handleResetAll} startIcon={<X size={14} />} sx={{ textTransform: "none", borderRadius: "10px", fontWeight: 600, fontSize: "0.78rem", color: "#ef4444", px: 1.5, fontFamily: "'Inter', 'Roboto', sans-serif", "&:hover": { bgcolor: "#fef2f2" }, transition: "all 0.15s ease", }}>Reset All</Button>
        <Box sx={{ display: "flex", gap: 1.2 }}>
          <Button variant="outlined" onClick={handleCancel} sx={{ textTransform: "none", borderRadius: "10px", fontWeight: 600, fontSize: "0.78rem", borderColor: "#e2e8f0", color: "#64748b", px: 2.5, fontFamily: "'Inter', 'Roboto', sans-serif", "&:hover": { borderColor: "#cbd5e1", bgcolor: "#f8fafc" }, transition: "all 0.15s ease", }}>Cancel</Button>
          <Button variant="contained" onClick={handleApply} sx={{ textTransform: "none", borderRadius: "10px", fontWeight: 700, fontSize: "0.8rem", background: "linear-gradient(135deg, #2563eb 0%, #1d4ed8 100%)", color: "white", px: 3.5, py: 0.8, fontFamily: "'Inter', 'Roboto', sans-serif", boxShadow: "0 4px 14px rgba(37,99,235,0.35)", "&:hover": { background: "linear-gradient(135deg, #1d4ed8 0%, #1e40af 100%)", boxShadow: "0 6px 20px rgba(37,99,235,0.45)", transform: "translateY(-1px)", }, transition: "all 0.2s cubic-bezier(0.4, 0, 0.2, 1)", }}>Apply Filters</Button>
        </Box>
      </Box>
    </Dialog>
  );
}

/* ═══════════════════════════════════════════════════════════════════
   PERFORMANCE MARKETING FILTER MODAL — Channel, Platform, Category, Brand, Location
   ═══════════════════════════════════════════════════════════════════ */
const PERFORMANCE_FILTER_TABS = [
  { key: "channel", label: "Channel", icon: Layers },
  { key: "category", label: "Category", icon: LayoutGrid },
  { key: "brand", label: "Brand", icon: Tag },
  { key: "location", label: "Location", icon: MapPin },
];

function PerformanceFilterModal({
  open, onClose,
  channels = [], selectedChannel, setSelectedChannel,
  platforms = [], platform, setPlatform,
  categories = [], selectedCategory, setSelectedCategory,
  brands = [], selectedBrand, setSelectedBrand,
  locations = [], selectedLocation, setSelectedLocation,
  hideChannel = false,
  timeStart, timeEnd, datesFetched = true,
}) {
  const availableTabs = hideChannel ? PERFORMANCE_FILTER_TABS.filter(t => t.key !== "channel") : PERFORMANCE_FILTER_TABS;
  const [activeTab, setActiveTab] = React.useState(hideChannel ? "category" : "channel");
  const [searchTerm, setSearchTerm] = React.useState("");

  const [draftChannel, setDraftChannel] = React.useState(selectedChannel);
  const [draftPlatform, setDraftPlatform] = React.useState(platform);
  const [draftCategory, setDraftCategory] = React.useState(selectedCategory);
  const [draftBrand, setDraftBrand] = React.useState(selectedBrand);
  const [draftLocation, setDraftLocation] = React.useState(selectedLocation);

  const [localPlatforms, setLocalPlatforms] = React.useState(platforms);
  const [localCategories, setLocalCategories] = React.useState(categories);
  const [localBrands, setLocalBrands] = React.useState(brands);

  React.useEffect(() => {
    if (open) {
      setDraftChannel(selectedChannel);
      setDraftPlatform(platform);
      setDraftCategory(selectedCategory);
      setDraftBrand(selectedBrand);
      setDraftLocation(selectedLocation);

      setLocalPlatforms(platforms);
      setLocalCategories(categories);
      setLocalBrands(brands);

      setActiveTab("channel");
      setSearchTerm("");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const { startDate: pmStartStr, endDate: pmEndStr, dateParams: pmDateParams } = getModalDateParams(timeStart, timeEnd, datesFetched);

  // CASCADE: Channel + time period -> Platforms
  React.useEffect(() => {
    if (!open || !datesFetched) return;
    const channelParam = draftChannel === "All" ? undefined : (Array.isArray(draftChannel) ? draftChannel.join(",") : draftChannel);

    axiosInstance.get("/performance-marketing/platforms", { params: { channel: channelParam, ...pmDateParams } })
      .then(res => {
        if (res.data && Array.isArray(res.data)) {
          setLocalPlatforms(res.data);
          setDraftPlatform(prev => {
            if (prev === "All") return "All";
            const currList = Array.isArray(prev) ? prev : [prev];
            const valid = currList.filter(p => res.data.includes(p));
            if (valid.length === 0) return (Array.isArray(prev) && prev.length === 0) ? [] : "All";
            return valid.length === res.data.length && res.data.length > 0 ? "All" : (valid.length === 1 ? valid[0] : valid);
          });
        }
      })
      .catch(() => { });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftChannel, open, datesFetched, pmStartStr, pmEndStr]);

  // CASCADE: Platform + time period -> Categories & Brands
  React.useEffect(() => {
    if (!open || !datesFetched) return;
    const platformParam = draftPlatform === "All" ? undefined : (Array.isArray(draftPlatform) ? draftPlatform.join(",") : draftPlatform);

    // Categories
    axiosInstance.get("/performance-marketing/categories", { params: { platform: platformParam, ...pmDateParams } })
      .then(res => {
        if (res.data && Array.isArray(res.data)) {
          const cats = res.data.filter(c => c !== "All");
          setLocalCategories(cats);
          setDraftCategory(prev => {
            if (prev === "All") return "All";
            const currList = Array.isArray(prev) ? prev : [prev];
            const valid = currList.filter(c => cats.includes(c));
            if (valid.length === 0) return (Array.isArray(prev) && prev.length === 0) ? [] : "All";
            return valid.length === cats.length && cats.length > 0 ? "All" : (valid.length === 1 ? valid[0] : valid);
          });
        }
      })
      .catch(() => { });

    // Brands
    axiosInstance.get("/performance-marketing/brands", { params: { platform: platformParam, ...pmDateParams } })
      .then(res => {
        if (res.data && Array.isArray(res.data)) {
          setLocalBrands(res.data);
          setDraftBrand(prev => {
            if (prev === "All") return "All";
            const currList = Array.isArray(prev) ? prev : [prev];
            const valid = currList.filter(b => res.data.includes(b));
            if (valid.length === 0) return (Array.isArray(prev) && prev.length === 0) ? [] : "All";
            return valid.length === res.data.length && res.data.length > 0 ? "All" : (valid.length === 1 ? valid[0] : valid);
          });
        }
      })
      .catch(() => { });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftPlatform, open, datesFetched, pmStartStr, pmEndStr]);

  React.useEffect(() => { setSearchTerm(""); }, [activeTab]);

  const tabConfig = {
    channel: { options: channels, value: draftChannel, onChange: setDraftChannel },
    platform: { options: localPlatforms, value: draftPlatform, onChange: setDraftPlatform },
    category: { options: localCategories, value: draftCategory, onChange: setDraftCategory },
    brand: { options: localBrands, value: draftBrand, onChange: setDraftBrand },
    location: { options: locations, value: draftLocation, onChange: setDraftLocation },
  };

  const { options, value, onChange } = tabConfig[activeTab];

  const getSelected = (v, opts) => {
    if (v === "All" || (Array.isArray(v) && v.includes("All"))) return [...opts];
    if (Array.isArray(v)) return v;
    if (!v) return [];
    return [v];
  };

  const selected = getSelected(value, options);
  const filteredOptions = options.filter(o => o.toLowerCase().includes(searchTerm.toLowerCase()));

  const toggle = (opt) => {
    let next;
    if (selected.includes(opt)) {
      next = selected.filter(s => s !== opt && s !== "All");
    } else {
      next = [...selected.filter(s => s !== "All"), opt];
    }
    if (next.length === options.length && options.length > 0) onChange("All");
    else onChange(next);
  };

  const selectAll = () => onChange("All");
  const clearAll = () => onChange([]);

  const tabMeta = availableTabs.find(t => t.key === activeTab);

  const countFor = (key) => {
    const cfg = tabConfig[key];
    const v = cfg.value;
    const opts = cfg.options;
    if (v === "All" || (Array.isArray(v) && v.includes("All"))) return 0;
    if (Array.isArray(v) && v.length === opts.length && opts.length > 0) return 0;
    if (Array.isArray(v)) return v.length;
    if (v) return 1;
    return 0;
  };

  const handleApply = () => {
    setSelectedChannel(draftChannel);
    setPlatform(draftPlatform);
    setSelectedCategory(draftCategory);
    setSelectedBrand(draftBrand);
    setSelectedLocation(draftLocation);
    onClose();
  };

  const handleCancel = () => onClose();

  const handleResetAll = () => {
    if (!hideChannel) {
      setDraftChannel("All");
      setDraftPlatform("All");
    }
    setDraftCategory("All");
    setDraftBrand("All");
    setDraftLocation("All");
    setSearchTerm("");
  };

  const totalActiveCount = availableTabs.reduce((sum, t) => sum + countFor(t.key), 0);

  return (
    <Dialog open={open} onClose={handleCancel} maxWidth="md" fullWidth PaperProps={{ sx: { borderRadius: "18px", boxShadow: "0 30px 60px -15px rgba(0,0,0,0.22), 0 0 0 1px rgba(0,0,0,0.04)", overflow: "hidden", height: "540px", display: "flex", flexDirection: "column", background: "#fff", } }}>
      <Box sx={{ display: "flex", flex: 1, minHeight: 0 }}>
        <Box sx={{ width: 230, flexShrink: 0, background: "linear-gradient(180deg, #f8fafc 0%, #f1f5f9 100%)", borderRight: "1px solid #e2e8f0", display: "flex", flexDirection: "column", }}>
          <Box sx={{ px: 2.5, pt: 2.5, pb: 2, background: "linear-gradient(135deg, #1e3a5f 0%, #2563eb 100%)", display: "flex", alignItems: "center", gap: 1.2, }}>
            <Box sx={{ width: 32, height: 32, borderRadius: "10px", background: "rgba(255,255,255,0.18)", display: "flex", alignItems: "center", justifyContent: "center", backdropFilter: "blur(8px)", }}>
              <SlidersHorizontal size={16} color="white" />
            </Box>
            <Box>
              <Typography sx={{ fontSize: "0.95rem", fontWeight: 700, color: "white", fontFamily: "'Inter', 'Roboto', sans-serif", lineHeight: 1.2, }}>Filters</Typography>
              <Typography sx={{ fontSize: "0.65rem", fontWeight: 500, color: "rgba(255,255,255,0.7)", fontFamily: "'Inter', 'Roboto', sans-serif", }}>{totalActiveCount > 0 ? `${totalActiveCount} active` : "None active"}</Typography>
            </Box>
          </Box>
          <Box sx={{ pt: 1.5, pb: 1, flex: 1, overflowY: "auto" }}>
            {availableTabs.map(tab => {
              const isActive = activeTab === tab.key;
              const cnt = countFor(tab.key);
              const TabIcon = tab.icon;
              return (
                <Box key={tab.key} onClick={() => setActiveTab(tab.key)} sx={{ mx: 1, mb: 0.5, px: 1.8, py: 1.3, cursor: "pointer", display: "flex", alignItems: "center", gap: 1.2, borderRadius: "10px", bgcolor: isActive ? "white" : "transparent", color: isActive ? "#1e3a5f" : "#64748b", fontWeight: isActive ? 700 : 500, fontSize: "0.85rem", fontFamily: "'Inter', 'Roboto', sans-serif", transition: "all 0.2s cubic-bezier(0.4, 0, 0.2, 1)", boxShadow: isActive ? "0 2px 8px rgba(37,99,235,0.10)" : "none", border: isActive ? "1px solid rgba(37,99,235,0.12)" : "1px solid transparent", "&:hover": { bgcolor: isActive ? "white" : "rgba(255,255,255,0.65)", transform: "translateX(2px)", }, }}>
                  <Box sx={{ width: 28, height: 28, borderRadius: "8px", background: isActive ? "linear-gradient(135deg, #2563eb, #3b82f6)" : "#e2e8f0", display: "flex", alignItems: "center", justifyContent: "center", transition: "all 0.2s ease", }}>
                    <TabIcon size={14} color={isActive ? "white" : "#94a3b8"} />
                  </Box>
                  <span style={{ flex: 1 }}>{tab.label}</span>
                  {cnt > 0 && (
                    <Box component="span" sx={{ background: isActive ? "linear-gradient(135deg, #2563eb, #3b82f6)" : "#94a3b8", color: "white", borderRadius: "6px", px: 0.7, py: 0.15, fontSize: "0.6rem", fontWeight: 700, minWidth: 18, textAlign: "center", lineHeight: "16px", }}>{cnt}</Box>
                  )}
                </Box>
              );
            })}
          </Box>
        </Box>
        <Box sx={{ flex: 1, display: "flex", flexDirection: "column", minHeight: 0 }}>
          <Box sx={{ px: 3, pt: 2.5, pb: 1.5, position: "relative" }}>
            <IconButton onClick={handleCancel} sx={{ position: "absolute", top: 12, right: 12, width: 32, height: 32, bgcolor: "#f1f5f9", "&:hover": { bgcolor: "#e2e8f0" }, transition: "all 0.15s ease", }}>
              <X size={16} color="#64748b" />
            </IconButton>
            <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", pr: 5 }}>
              <Box>
                <Typography sx={{ fontWeight: 700, fontSize: "1.1rem", fontFamily: "'Inter', 'Roboto', sans-serif", color: "#0f172a", letterSpacing: "-0.01em" }}>{tabMeta?.label}</Typography>
                <Typography sx={{ fontSize: "0.76rem", color: "#94a3b8", mt: 0.2, fontFamily: "'Inter', 'Roboto', sans-serif" }}>Select {tabMeta?.label.toLowerCase()}s to filter your dashboard</Typography>
              </Box>
              <Box sx={{ background: selected.length === options.length ? "linear-gradient(135deg, #2563eb, #3b82f6)" : "#f1f5f9", color: selected.length === options.length ? "white" : "#475569", borderRadius: "20px", px: 1.5, py: 0.4, fontSize: "0.72rem", fontWeight: 600, whiteSpace: "nowrap", fontFamily: "'Inter', 'Roboto', sans-serif", transition: "all 0.2s ease", }}>{selected.length === options.length ? "All" : selected.length} selected</Box>
            </Box>
            <Box sx={{ display: "flex", alignItems: "center", gap: 0.8, mt: 1.5 }}>
              <Button size="small" variant="outlined" onClick={selectAll} sx={{ textTransform: "none", borderRadius: "8px", fontSize: "0.72rem", fontWeight: 600, borderColor: "#e2e8f0", color: "#334155", px: 1.5, py: 0.3, fontFamily: "'Inter', 'Roboto', sans-serif", "&:hover": { borderColor: "#2563eb", color: "#2563eb", bgcolor: "#eff6ff" }, transition: "all 0.15s ease", }}>Select all</Button>
              <Button size="small" variant="outlined" onClick={clearAll} sx={{ textTransform: "none", borderRadius: "8px", fontSize: "0.72rem", fontWeight: 600, borderColor: "#e2e8f0", color: "#334155", px: 1.5, py: 0.3, fontFamily: "'Inter', 'Roboto', sans-serif", "&:hover": { borderColor: "#ef4444", color: "#ef4444", bgcolor: "#fef2f2" }, transition: "all 0.15s ease", }}>Clear</Button>
              <TextField size="small" placeholder="Search..." value={searchTerm} onChange={(e) => setSearchTerm(e.target.value)} InputProps={{ startAdornment: <Search size={14} style={{ marginRight: 6, color: "#94a3b8" }} />, sx: { borderRadius: "10px", bgcolor: "#f8fafc", height: "32px", fontSize: "0.78rem", fontFamily: "'Inter', 'Roboto', sans-serif", "& fieldset": { borderColor: "#e2e8f0" }, "&:hover fieldset": { borderColor: "#cbd5e1 !important" }, "&.Mui-focused fieldset": { borderColor: "#2563eb !important", borderWidth: "1.5px !important" }, }, }} sx={{ ml: "auto", width: 190 }} />
            </Box>
          </Box>
          <Divider sx={{ borderColor: "#f1f5f9" }} />
          <Box sx={{ flex: 1, overflowY: "auto", px: 1.5, py: 0.5, "&::-webkit-scrollbar": { width: "5px" }, "&::-webkit-scrollbar-track": { bgcolor: "transparent" }, "&::-webkit-scrollbar-thumb": { bgcolor: "#d1d5db", borderRadius: "10px" }, "&::-webkit-scrollbar-thumb:hover": { bgcolor: "#9ca3af" }, }}>
            {filteredOptions.length === 0 ? (
              <Box sx={{ textAlign: "center", py: 6 }}><Search size={32} color="#cbd5e1" style={{ marginBottom: 8 }} /><Typography sx={{ color: "#94a3b8", fontSize: "0.85rem", fontFamily: "'Inter', 'Roboto', sans-serif" }}>No results found</Typography></Box>
            ) : (
              filteredOptions.map((opt) => {
                const isChecked = selected.includes(opt);
                return (
                  <Box key={opt} onClick={() => toggle(opt)} sx={{ display: "flex", alignItems: "center", gap: 1.5, px: 1.5, py: 1, mx: 0.5, my: 0.3, cursor: "pointer", borderRadius: "10px", bgcolor: isChecked ? "#eff6ff" : "transparent", border: isChecked ? "1px solid #bfdbfe" : "1px solid transparent", transition: "all 0.15s cubic-bezier(0.4, 0, 0.2, 1)", "&:hover": { bgcolor: isChecked ? "#dbeafe" : "#f8fafc", transform: "translateX(2px)", }, }}>
                    <Checkbox size="small" checked={isChecked} sx={{ p: 0.3, color: "#cbd5e1", "&.Mui-checked": { color: "#2563eb" }, transition: "all 0.15s ease", }} />
                    <Typography sx={{ fontSize: "0.84rem", fontWeight: isChecked ? 600 : 450, color: isChecked ? "#1e40af" : "#475569", fontFamily: "'Inter', 'Roboto', sans-serif", transition: "all 0.15s ease", textTransform: 'capitalize' }}>{opt}</Typography>
                  </Box>
                );
              })
            )}
          </Box>
        </Box>
      </Box>
      <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", borderTop: "1px solid #e2e8f0", px: 3, py: 1.8, background: "linear-gradient(180deg, #ffffff 0%, #fafbfc 100%)", }}>
        <Button variant="text" onClick={handleResetAll} startIcon={<X size={14} />} sx={{ textTransform: "none", borderRadius: "10px", fontWeight: 600, fontSize: "0.78rem", color: "#ef4444", px: 1.5, fontFamily: "'Inter', 'Roboto', sans-serif", "&:hover": { bgcolor: "#fef2f2" }, transition: "all 0.15s ease", }}>Reset All</Button>
        <Box sx={{ display: "flex", gap: 1.2 }}>
          <Button variant="outlined" onClick={handleCancel} sx={{ textTransform: "none", borderRadius: "10px", fontWeight: 600, fontSize: "0.78rem", borderColor: "#e2e8f0", color: "#64748b", px: 2.5, fontFamily: "'Inter', 'Roboto', sans-serif", "&:hover": { borderColor: "#cbd5e1", bgcolor: "#f8fafc" }, transition: "all 0.15s ease", }}>Cancel</Button>
          <Button variant="contained" onClick={handleApply} sx={{ textTransform: "none", borderRadius: "10px", fontWeight: 700, fontSize: "0.8rem", background: "linear-gradient(135deg, #2563eb 0%, #1d4ed8 100%)", color: "white", px: 3.5, py: 0.8, fontFamily: "'Inter', 'Roboto', sans-serif", boxShadow: "0 4px 14px rgba(37,99,235,0.35)", "&:hover": { background: "linear-gradient(135deg, #1d4ed8 0%, #1e40af 100%)", boxShadow: "0 6px 20px rgba(37,99,235,0.45)", transform: "translateY(-1px)", }, transition: "all 0.2s cubic-bezier(0.4, 0, 0.2, 1)", }}>Apply Filters</Button>
        </Box>
      </Box>
    </Dialog>
  );
}

/* ═══════════════════════════════════════════════════════════════════
   CONTENT ANALYSIS FILTER MODAL — Channel, Platform, Category, Brand, Location
   ═══════════════════════════════════════════════════════════════════ */
const CONTENT_FILTER_TABS = [
  { key: "channel", label: "Channel", icon: Layers },
  { key: "category", label: "Category", icon: LayoutGrid },
  { key: "brand", label: "Brand", icon: Tag },
  { key: "location", label: "Location", icon: MapPin },
];

function ContentFilterModal({
  open, onClose,
  channels, selectedChannel, setSelectedChannel,
  platforms, platform, setPlatform,
  categories, selectedCategory, setSelectedCategory,
  brands, selectedBrand, setSelectedBrand,
  locations, selectedLocation, setSelectedLocation,
  hideChannel = false,
  timeStart, timeEnd, datesFetched = true,
}) {
  const availableTabs = hideChannel ? CONTENT_FILTER_TABS.filter(t => t.key !== "channel") : CONTENT_FILTER_TABS;
  const [activeTab, setActiveTab] = React.useState(hideChannel ? "category" : "channel");
  const [searchTerm, setSearchTerm] = React.useState("");

  const [draftChannel, setDraftChannel] = React.useState(selectedChannel);
  const [draftPlatform, setDraftPlatform] = React.useState(platform);
  const [draftCategory, setDraftCategory] = React.useState(selectedCategory);
  const [draftBrand, setDraftBrand] = React.useState(selectedBrand);
  const [draftLocation, setDraftLocation] = React.useState(selectedLocation);

  const [localPlatforms, setLocalPlatforms] = React.useState(platforms);
  const [localCategories, setLocalCategories] = React.useState(categories);
  const [localBrands, setLocalBrands] = React.useState(brands);

  React.useEffect(() => {
    if (open) {
      setDraftChannel(selectedChannel);
      setDraftPlatform(platform);
      setDraftCategory(selectedCategory);
      setDraftBrand(selectedBrand);
      setDraftLocation(selectedLocation);

      setLocalPlatforms(platforms);
      setLocalCategories(categories);
      setLocalBrands(brands);

      setActiveTab(hideChannel ? "category" : "channel");
      setSearchTerm("");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, hideChannel]);

  const { startDate: ctStartStr, endDate: ctEndStr, dateParams: ctDateParams } = getModalDateParams(timeStart, timeEnd, datesFetched);

  // CASCADE: Channel + time period -> Platforms
  React.useEffect(() => {
    if (!open || !datesFetched) return;
    const channelParam = draftChannel === "All" ? undefined : (Array.isArray(draftChannel) ? draftChannel.join(",") : draftChannel);

    axiosInstance.get("/content-analysis/platforms", { params: { channel: channelParam, ...ctDateParams } })
      .then(res => {
        if (res.data && Array.isArray(res.data)) {
          setLocalPlatforms(res.data);
          setDraftPlatform(prev => {
            if (prev === "All") return "All";
            const currList = Array.isArray(prev) ? prev : [prev];
            const valid = currList.filter(p => res.data.includes(p));
            if (valid.length === 0) return (Array.isArray(prev) && prev.length === 0) ? [] : "All";
            return valid.length === res.data.length && res.data.length > 0 ? "All" : (valid.length === 1 ? valid[0] : valid);
          });
        }
      })
      .catch(() => { });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftChannel, open, datesFetched, ctStartStr, ctEndStr]);

  // CASCADE: Platform + time period -> Categories & Brands
  React.useEffect(() => {
    if (!open || !datesFetched) return;
    const platformParam = draftPlatform === "All" ? undefined : (Array.isArray(draftPlatform) ? draftPlatform.join(",") : draftPlatform);

    // Categories
    axiosInstance.get("/content-analysis/categories", { params: { platform: platformParam, ...ctDateParams } })
      .then(res => {
        if (res.data && Array.isArray(res.data)) {
          const cats = res.data.filter(c => c !== "All");
          setLocalCategories(cats);
          setDraftCategory(prev => {
            if (prev === "All") return "All";
            const currList = Array.isArray(prev) ? prev : [prev];
            const valid = currList.filter(c => cats.includes(c));
            if (valid.length === 0) return (Array.isArray(prev) && prev.length === 0) ? [] : "All";
            return valid.length === cats.length && cats.length > 0 ? "All" : (valid.length === 1 ? valid[0] : valid);
          });
        }
      })
      .catch(() => { });

    // Brands
    axiosInstance.get("/content-analysis/brands", { params: { platform: platformParam, ...ctDateParams } })
      .then(res => {
        if (res.data && Array.isArray(res.data)) {
          setLocalBrands(res.data);
          setDraftBrand(prev => {
            if (prev === "All") return "All";
            const currList = Array.isArray(prev) ? prev : [prev];
            const valid = currList.filter(b => res.data.includes(b));
            if (valid.length === 0) return (Array.isArray(prev) && prev.length === 0) ? [] : "All";
            return valid.length === res.data.length && res.data.length > 0 ? "All" : (valid.length === 1 ? valid[0] : valid);
          });
        }
      })
      .catch(() => { });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftPlatform, open, datesFetched, ctStartStr, ctEndStr]);

  React.useEffect(() => { setSearchTerm(""); }, [activeTab]);

  const tabConfig = {
    channel: { options: channels, value: draftChannel, onChange: setDraftChannel },
    platform: { options: localPlatforms, value: draftPlatform, onChange: setDraftPlatform },
    category: { options: localCategories, value: draftCategory, onChange: setDraftCategory },
    brand: { options: localBrands, value: draftBrand, onChange: setDraftBrand },
    location: { options: locations, value: draftLocation, onChange: setDraftLocation },
  };

  const { options, value, onChange } = tabConfig[activeTab];

  const getSelected = (v, opts) => {
    if (v === "All" || (Array.isArray(v) && v.includes("All"))) return [...opts];
    if (Array.isArray(v)) return v;
    if (!v) return [];
    return [v];
  };

  const selected = getSelected(value, options);
  const filteredOptions = options.filter(o => o.toLowerCase().includes(searchTerm.toLowerCase()));

  const toggle = (opt) => {
    let next;
    if (selected.includes(opt)) {
      next = selected.filter(s => s !== opt && s !== "All");
    } else {
      next = [...selected.filter(s => s !== "All"), opt];
    }
    if (next.length === options.length && options.length > 0) onChange("All");
    else onChange(next);
  };

  const selectAll = () => onChange("All");
  const clearAll = () => onChange([]);

  const tabMeta = availableTabs.find(t => t.key === activeTab);

  const countFor = (key) => {
    const cfg = tabConfig[key];
    const v = cfg.value;
    const opts = cfg.options;
    if (v === "All" || (Array.isArray(v) && v.includes("All"))) return 0;
    if (Array.isArray(v) && v.length === opts.length && opts.length > 0) return 0;
    if (Array.isArray(v)) return v.length;
    if (v) return 1;
    return 0;
  };

  const handleApply = () => {
    setSelectedChannel(draftChannel);
    setPlatform(draftPlatform);
    setSelectedCategory(draftCategory);
    setSelectedBrand(draftBrand);
    setSelectedLocation(draftLocation);
    onClose();
  };

  const handleCancel = () => onClose();

  const handleResetAll = () => {
    if (!hideChannel) {
      setDraftChannel("All");
      setDraftPlatform("All");
    }
    setDraftCategory("All");
    setDraftBrand("All");
    setDraftLocation("All");
    setSearchTerm("");
  };

  const totalActiveCount = availableTabs.reduce((sum, t) => sum + countFor(t.key), 0);

  return (
    <Dialog open={open} onClose={handleCancel} maxWidth="md" fullWidth PaperProps={{ sx: { borderRadius: "18px", boxShadow: "0 30px 60px -15px rgba(0,0,0,0.22), 0 0 0 1px rgba(0,0,0,0.04)", overflow: "hidden", height: "540px", display: "flex", flexDirection: "column", background: "#fff", } }}>
      <Box sx={{ display: "flex", flex: 1, minHeight: 0 }}>
        <Box sx={{ width: 230, flexShrink: 0, background: "linear-gradient(180deg, #f8fafc 0%, #f1f5f9 100%)", borderRight: "1px solid #e2e8f0", display: "flex", flexDirection: "column", }}>
          <Box sx={{ px: 2.5, pt: 2.5, pb: 2, background: "linear-gradient(135deg, #1e3a5f 0%, #2563eb 100%)", display: "flex", alignItems: "center", gap: 1.2, }}>
            <Box sx={{ width: 32, height: 32, borderRadius: "10px", background: "rgba(255,255,255,0.18)", display: "flex", alignItems: "center", justifyContent: "center", backdropFilter: "blur(8px)", }}>
              <SlidersHorizontal size={16} color="white" />
            </Box>
            <Box>
              <Typography sx={{ fontSize: "0.95rem", fontWeight: 700, color: "white", fontFamily: "'Inter', 'Roboto', sans-serif", lineHeight: 1.2, }}>Filters</Typography>
              <Typography sx={{ fontSize: "0.65rem", fontWeight: 500, color: "rgba(255,255,255,0.7)", fontFamily: "'Inter', 'Roboto', sans-serif", }}>{totalActiveCount > 0 ? `${totalActiveCount} active` : "None active"}</Typography>
            </Box>
          </Box>
          <Box sx={{ pt: 1.5, pb: 1, flex: 1, overflowY: "auto" }}>
            {availableTabs.map(tab => {
              const isActive = activeTab === tab.key;
              const cnt = countFor(tab.key);
              const TabIcon = tab.icon;
              return (
                <Box key={tab.key} onClick={() => setActiveTab(tab.key)} sx={{ mx: 1, mb: 0.5, px: 1.8, py: 1.3, cursor: "pointer", display: "flex", alignItems: "center", gap: 1.2, borderRadius: "10px", bgcolor: isActive ? "white" : "transparent", color: isActive ? "#1e3a5f" : "#64748b", fontWeight: isActive ? 700 : 500, fontSize: "0.85rem", fontFamily: "'Inter', 'Roboto', sans-serif", transition: "all 0.2s cubic-bezier(0.4, 0, 0.2, 1)", boxShadow: isActive ? "0 2px 8px rgba(37,99,235,0.10)" : "none", border: isActive ? "1px solid rgba(37,99,235,0.12)" : "1px solid transparent", "&:hover": { bgcolor: isActive ? "white" : "rgba(255,255,255,0.65)", transform: "translateX(2px)", }, }}>
                  <Box sx={{ width: 28, height: 28, borderRadius: "8px", background: isActive ? "linear-gradient(135deg, #2563eb, #3b82f6)" : "#e2e8f0", display: "flex", alignItems: "center", justifyContent: "center", transition: "all 0.2s ease", }}>
                    <TabIcon size={14} color={isActive ? "white" : "#94a3b8"} />
                  </Box>
                  <span style={{ flex: 1 }}>{tab.label}</span>
                  {cnt > 0 && (
                    <Box component="span" sx={{ background: isActive ? "linear-gradient(135deg, #2563eb, #3b82f6)" : "#94a3b8", color: "white", borderRadius: "6px", px: 0.7, py: 0.15, fontSize: "0.6rem", fontWeight: 700, minWidth: 18, textAlign: "center", lineHeight: "16px", }}>{cnt}</Box>
                  )}
                </Box>
              );
            })}
          </Box>
        </Box>
        <Box sx={{ flex: 1, display: "flex", flexDirection: "column", minHeight: 0 }}>
          <Box sx={{ px: 3, pt: 2.5, pb: 1.5, position: "relative" }}>
            <IconButton onClick={handleCancel} sx={{ position: "absolute", top: 12, right: 12, width: 32, height: 32, bgcolor: "#f1f5f9", "&:hover": { bgcolor: "#e2e8f0" }, transition: "all 0.15s ease", }}>
              <X size={16} color="#64748b" />
            </IconButton>
            <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", pr: 5 }}>
              <Box>
                <Typography sx={{ fontWeight: 700, fontSize: "1.1rem", fontFamily: "'Inter', 'Roboto', sans-serif", color: "#0f172a", letterSpacing: "-0.01em" }}>{tabMeta?.label}</Typography>
                <Typography sx={{ fontSize: "0.76rem", color: "#94a3b8", mt: 0.2, fontFamily: "'Inter', 'Roboto', sans-serif" }}>Select {tabMeta?.label.toLowerCase()}s to filter your dashboard</Typography>
              </Box>
              <Box sx={{ background: selected.length === options.length ? "linear-gradient(135deg, #2563eb, #3b82f6)" : "#f1f5f9", color: selected.length === options.length ? "white" : "#475569", borderRadius: "20px", px: 1.5, py: 0.4, fontSize: "0.72rem", fontWeight: 600, whiteSpace: "nowrap", fontFamily: "'Inter', 'Roboto', sans-serif", transition: "all 0.2s ease", }}>{selected.length === options.length ? "All" : selected.length} selected</Box>
            </Box>
            <Box sx={{ display: "flex", alignItems: "center", gap: 0.8, mt: 1.5 }}>
              <Button size="small" variant="outlined" onClick={selectAll} sx={{ textTransform: "none", borderRadius: "8px", fontSize: "0.72rem", fontWeight: 600, borderColor: "#e2e8f0", color: "#334155", px: 1.5, py: 0.3, fontFamily: "'Inter', 'Roboto', sans-serif", "&:hover": { borderColor: "#2563eb", color: "#2563eb", bgcolor: "#eff6ff" }, transition: "all 0.15s ease", }}>Select all</Button>
              <Button size="small" variant="outlined" onClick={clearAll} sx={{ textTransform: "none", borderRadius: "8px", fontSize: "0.72rem", fontWeight: 600, borderColor: "#e2e8f0", color: "#334155", px: 1.5, py: 0.3, fontFamily: "'Inter', 'Roboto', sans-serif", "&:hover": { borderColor: "#ef4444", color: "#ef4444", bgcolor: "#fef2f2" }, transition: "all 0.15s ease", }}>Clear</Button>
              <TextField size="small" placeholder="Search..." value={searchTerm} onChange={(e) => setSearchTerm(e.target.value)} InputProps={{ startAdornment: <Search size={14} style={{ marginRight: 6, color: "#94a3b8" }} />, sx: { borderRadius: "10px", bgcolor: "#f8fafc", height: "32px", fontSize: "0.78rem", fontFamily: "'Inter', 'Roboto', sans-serif", "& fieldset": { borderColor: "#e2e8f0" }, "&:hover fieldset": { borderColor: "#cbd5e1 !important" }, "&.Mui-focused fieldset": { borderColor: "#2563eb !important", borderWidth: "1.5px !important" }, }, }} sx={{ ml: "auto", width: 190 }} />
            </Box>
          </Box>
          <Divider sx={{ borderColor: "#f1f5f9" }} />
          <Box sx={{ flex: 1, overflowY: "auto", px: 1.5, py: 0.5, "&::-webkit-scrollbar": { width: "5px" }, "&::-webkit-scrollbar-track": { bgcolor: "transparent" }, "&::-webkit-scrollbar-thumb": { bgcolor: "#d1d5db", borderRadius: "10px" }, "&::-webkit-scrollbar-thumb:hover": { bgcolor: "#9ca3af" }, }}>
            {filteredOptions.length === 0 ? (
              <Box sx={{ textAlign: "center", py: 6 }}><Search size={32} color="#cbd5e1" style={{ marginBottom: 8 }} /><Typography sx={{ color: "#94a3b8", fontSize: "0.85rem", fontFamily: "'Inter', 'Roboto', sans-serif" }}>No results found</Typography></Box>
            ) : (
              filteredOptions.map((opt) => {
                const isChecked = selected.includes(opt);
                return (
                  <Box key={opt} onClick={() => toggle(opt)} sx={{ display: "flex", alignItems: "center", gap: 1.5, px: 1.5, py: 1, mx: 0.5, my: 0.3, cursor: "pointer", borderRadius: "10px", bgcolor: isChecked ? "#eff6ff" : "transparent", border: isChecked ? "1px solid #bfdbfe" : "1px solid transparent", transition: "all 0.15s cubic-bezier(0.4, 0, 0.2, 1)", "&:hover": { bgcolor: isChecked ? "#dbeafe" : "#f8fafc", transform: "translateX(2px)", }, }}>
                    <Checkbox size="small" checked={isChecked} sx={{ p: 0.3, color: "#cbd5e1", "&.Mui-checked": { color: "#2563eb" }, transition: "all 0.15s ease", }} />
                    <Typography sx={{ fontSize: "0.84rem", fontWeight: isChecked ? 600 : 450, color: isChecked ? "#1e40af" : "#475569", fontFamily: "'Inter', 'Roboto', sans-serif", transition: "all 0.15s ease", textTransform: 'capitalize' }}>{opt}</Typography>
                  </Box>
                );
              })
            )}
          </Box>
        </Box>
      </Box>
      <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", borderTop: "1px solid #e2e8f0", px: 3, py: 1.8, background: "linear-gradient(180deg, #ffffff 0%, #fafbfc 100%)", }}>
        <Button variant="text" onClick={handleResetAll} startIcon={<X size={14} />} sx={{ textTransform: "none", borderRadius: "10px", fontWeight: 600, fontSize: "0.78rem", color: "#ef4444", px: 1.5, fontFamily: "'Inter', 'Roboto', sans-serif", "&:hover": { bgcolor: "#fef2f2" }, transition: "all 0.15s ease", }}>Reset All</Button>
        <Box sx={{ display: "flex", gap: 1.2 }}>
          <Button variant="outlined" onClick={handleCancel} sx={{ textTransform: "none", borderRadius: "10px", fontWeight: 600, fontSize: "0.78rem", borderColor: "#e2e8f0", color: "#64748b", px: 2.5, fontFamily: "'Inter', 'Roboto', sans-serif", "&:hover": { borderColor: "#cbd5e1", bgcolor: "#f8fafc" }, transition: "all 0.15s ease", }}>Cancel</Button>
          <Button variant="contained" onClick={handleApply} sx={{ textTransform: "none", borderRadius: "10px", fontWeight: 700, fontSize: "0.8rem", background: "linear-gradient(135deg, #2563eb 0%, #1d4ed8 100%)", color: "white", px: 3.5, py: 0.8, fontFamily: "'Inter', 'Roboto', sans-serif", boxShadow: "0 4px 14px rgba(37,99,235,0.35)", "&:hover": { background: "linear-gradient(135deg, #1d4ed8 0%, #1e40af 100%)", boxShadow: "0 6px 20px rgba(37,99,235,0.45)", transform: "translateY(-1px)", }, transition: "all 0.2s cubic-bezier(0.4, 0, 0.2, 1)", }}>Apply Filters</Button>
        </Box>
      </Box>
    </Dialog>
  );
}

const INVENTORY_FILTER_TABS = [
  { key: "channel", label: "Channel", icon: Layers },
  { key: "category", label: "Category", icon: LayoutGrid },
  { key: "brand", label: "Brand", icon: Tag },
  { key: "location", label: "Location", icon: MapPin },
  { key: "msl", label: "Top SKU", icon: Hash },
];

function InventoryFilterModal({
  open, onClose,
  channels, selectedChannel, setSelectedChannel,
  platforms, platform, setPlatform,
  categories, selectedCategory, setSelectedCategory,
  brands, selectedBrand, setSelectedBrand,
  locations, selectedLocation, setSelectedLocation,
  msls = [], selectedMsl, setSelectedMsl,
  productTypes = [], selectedProductType = "All", setSelectedProductType,
  hideChannel = false,
  timeStart, timeEnd, datesFetched = true,
}) {
  const isDrlUser = React.useMemo(() => {
    try {
      const u = JSON.parse(sessionStorage.getItem('user') || sessionStorage.getItem('kiryana_user') || '{}');
      return u?.dbName?.toLowerCase() === 'drl';
    } catch (e) {
      return false;
    }
  }, []);

  const isMarsUser = React.useMemo(() => {
    try {
      const u = JSON.parse(sessionStorage.getItem('user') || sessionStorage.getItem('kiryana_user') || '{}');
      const db = u?.dbName?.toLowerCase();
      return db === 'mars' || db === 'mars_petcare' || db === 'mars_dmart' || db?.includes('mars');
    } catch (e) {
      return false;
    }
  }, []);

  const [draftProductType, setDraftProductType] = React.useState(selectedProductType);
  const [localProductTypes, setLocalProductTypes] = React.useState(productTypes && productTypes.length > 0 ? productTypes : ["Silver", "Bronze", "Gold"]);

  const baseTabs = hideChannel ? INVENTORY_FILTER_TABS.filter(t => t.key !== "channel") : INVENTORY_FILTER_TABS;
  const availableTabs = React.useMemo(() => {
    let nextTabs = [...baseTabs];
    if (!isDrlUser) {
      nextTabs = nextTabs.filter(t => t.key !== "sapCode");
    }
    if (isMarsUser) {
      const catIdx = nextTabs.findIndex(t => t.key === "category");
      if (catIdx !== -1) {
        nextTabs.splice(catIdx + 1, 0, { key: "productType", label: "Product Type", icon: Tag });
      } else {
        nextTabs.push({ key: "productType", label: "Product Type", icon: Tag });
      }
    }
    return nextTabs;
  }, [baseTabs, isMarsUser, isDrlUser]);

  const [activeTab, setActiveTab] = React.useState(hideChannel ? "category" : "channel");
  const [searchTerm, setSearchTerm] = React.useState("");

  const [draftChannel, setDraftChannel] = React.useState(selectedChannel);
  const [draftPlatform, setDraftPlatform] = React.useState(platform);
  const [draftCategory, setDraftCategory] = React.useState(selectedCategory);
  const [draftBrand, setDraftBrand] = React.useState(selectedBrand);
  const [draftLocation, setDraftLocation] = React.useState(selectedLocation);
  const [draftMsl, setDraftMsl] = React.useState(selectedMsl);

  const [localPlatforms, setLocalPlatforms] = React.useState(platforms);
  const [localCategories, setLocalCategories] = React.useState(categories);
  const [localBrands, setLocalBrands] = React.useState(brands);
  const [localLocations, setLocalLocations] = React.useState(locations);
  const [localMsls, setLocalMsls] = React.useState(msls);

  React.useEffect(() => {
    if (open) {
      setDraftChannel(selectedChannel);
      setDraftPlatform(platform);
      setDraftCategory(selectedCategory);
      setDraftProductType(selectedProductType);
      setDraftBrand(selectedBrand);
      setDraftLocation(selectedLocation);
      setDraftMsl(selectedMsl);

      setLocalPlatforms(platforms);
      setLocalCategories(categories);
      setLocalBrands(brands);
      setLocalLocations(locations);
      setLocalMsls(msls);

      setActiveTab(hideChannel ? "category" : "channel");
      setSearchTerm("");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, hideChannel]);

  const { startDate: invStartStr, endDate: invEndStr, dateParams: invDateParams } = getModalDateParams(timeStart, timeEnd, datesFetched);

  React.useEffect(() => {
    if (open && isMarsUser && datesFetched) {
      axiosInstance.get("/watchtower/product-categories", { params: { ...invDateParams } })
        .then(res => {
          if (res.data && Array.isArray(res.data)) {
            const validSet = new Set(['silver', 'bronze', 'gold']);
            const filtered = res.data.filter(val => {
              if (!val) return false;
              const s = String(val).trim().toLowerCase();
              return validSet.has(s);
            });
            const formatted = filtered.map(v => {
              const s = String(v).trim();
              return s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();
            });
            const uniqueTypes = [...new Set(formatted)];
            const finalTypes = uniqueTypes.length > 0 ? uniqueTypes : ["Silver", "Bronze", "Gold"];
            setLocalProductTypes(finalTypes);
          }
        })
        .catch(() => {
          setLocalProductTypes(["Silver", "Bronze", "Gold"]);
        });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, isMarsUser, datesFetched, invStartStr, invEndStr]);

  // CASCADE: Channel + time period -> Platforms
  React.useEffect(() => {
    if (!open || !datesFetched) return;
    const channelParam = draftChannel === "All" ? undefined : (Array.isArray(draftChannel) ? draftChannel.join(",") : draftChannel);
    const productTypeParam = draftProductType === "All" ? undefined : (Array.isArray(draftProductType) ? draftProductType.join(",") : draftProductType);

    axiosInstance.get("/inventory-analysis/platforms", { params: { channel: channelParam, productType: productTypeParam, ...invDateParams } })
      .then(res => {
        if (res.data && Array.isArray(res.data)) {
          setLocalPlatforms(res.data);
          setDraftPlatform(prev => {
            if (prev === "All") return "All";
            const currList = Array.isArray(prev) ? prev : [prev];
            const valid = currList.filter(p => res.data.includes(p));
            if (valid.length === 0) return (Array.isArray(prev) && prev.length === 0) ? [] : "All";
            return valid.length === res.data.length && res.data.length > 0 ? "All" : (valid.length === 1 ? valid[0] : valid);
          });
        }
      })
      .catch(() => { });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftChannel, draftProductType, open, datesFetched, invStartStr, invEndStr]);

  // CASCADE: Platform + time period -> Categories
  React.useEffect(() => {
    if (!open || !datesFetched) return;
    const platformParam = draftPlatform === "All" ? undefined : (Array.isArray(draftPlatform) ? draftPlatform.join(",") : draftPlatform);
    const productTypeParam = draftProductType === "All" ? undefined : (Array.isArray(draftProductType) ? draftProductType.join(",") : draftProductType);

    axiosInstance.get("/inventory-analysis/categories", { params: { platform: platformParam, productType: productTypeParam, ...invDateParams } })
      .then(res => {
        if (res.data && Array.isArray(res.data)) {
          setLocalCategories(res.data);
          setDraftCategory(prev => {
            if (prev === "All") return "All";
            const currList = Array.isArray(prev) ? prev : [prev];
            const valid = currList.filter(c => res.data.includes(c));
            if (valid.length === 0) return (Array.isArray(prev) && prev.length === 0) ? [] : "All";
            return valid.length === res.data.length && res.data.length > 0 ? "All" : (valid.length === 1 ? valid[0] : valid);
          });
        }
      })
      .catch(() => { });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftPlatform, draftProductType, open, datesFetched, invStartStr, invEndStr]);

  // CASCADE: Category + time period -> Brands
  React.useEffect(() => {
    if (!open || !datesFetched) return;
    const platformParam = draftPlatform === "All" ? undefined : (Array.isArray(draftPlatform) ? draftPlatform.join(",") : draftPlatform);
    const categoryParam = draftCategory === "All" ? undefined : (Array.isArray(draftCategory) ? draftCategory.join(",") : draftCategory);
    const productTypeParam = draftProductType === "All" ? undefined : (Array.isArray(draftProductType) ? draftProductType.join(",") : draftProductType);

    axiosInstance.get("/inventory-analysis/brands", { params: { platform: platformParam, category: categoryParam, productType: productTypeParam, ...invDateParams } })
      .then(res => {
        if (res.data && Array.isArray(res.data)) {
          setLocalBrands(res.data);
          setDraftBrand(prev => {
            if (prev === "All") return "All";
            const currList = Array.isArray(prev) ? prev : [prev];
            const valid = currList.filter(b => res.data.includes(b));
            if (valid.length === 0) return (Array.isArray(prev) && prev.length === 0) ? [] : "All";
            return valid.length === res.data.length && res.data.length > 0 ? "All" : (valid.length === 1 ? valid[0] : valid);
          });
        }
      })
      .catch(() => { });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftCategory, draftPlatform, draftProductType, open, datesFetched, invStartStr, invEndStr]);

  // CASCADE: Brand + time period -> Locations
  React.useEffect(() => {
    if (!open || !datesFetched) return;
    const platformParam = draftPlatform === "All" ? undefined : (Array.isArray(draftPlatform) ? draftPlatform.join(",") : draftPlatform);
    const categoryParam = draftCategory === "All" ? undefined : (Array.isArray(draftCategory) ? draftCategory.join(",") : draftCategory);
    const brandParam = draftBrand === "All" ? undefined : (Array.isArray(draftBrand) ? draftBrand.join(",") : draftBrand);
    const productTypeParam = draftProductType === "All" ? undefined : (Array.isArray(draftProductType) ? draftProductType.join(",") : draftProductType);

    axiosInstance.get("/inventory-analysis/locations", { params: { platform: platformParam, brand: brandParam, category: categoryParam, productType: productTypeParam, ...invDateParams } })
      .then(res => {
        if (res.data && Array.isArray(res.data)) {
          setLocalLocations(res.data);
          setDraftLocation(prev => {
            if (prev === "All") return "All";
            const currList = Array.isArray(prev) ? prev : [prev];
            const valid = currList.filter(l => res.data.includes(l));
            if (valid.length === 0) return (Array.isArray(prev) && prev.length === 0) ? [] : "All";
            return valid.length === res.data.length && res.data.length > 0 ? "All" : (valid.length === 1 ? valid[0] : valid);
          });
        }
      })
      .catch(() => { });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftBrand, draftCategory, draftPlatform, draftProductType, open, datesFetched, invStartStr, invEndStr]);

  // CASCADE: Location + time period -> MSLs
  React.useEffect(() => {
    if (!open || !datesFetched) return;
    const platformParam = draftPlatform === "All" ? undefined : (Array.isArray(draftPlatform) ? draftPlatform.join(",") : draftPlatform);
    const categoryParam = draftCategory === "All" ? undefined : (Array.isArray(draftCategory) ? draftCategory.join(",") : draftCategory);
    const brandParam = draftBrand === "All" ? undefined : (Array.isArray(draftBrand) ? draftBrand.join(",") : draftBrand);
    const locationParam = draftLocation === "All" ? undefined : (Array.isArray(draftLocation) ? draftLocation.join(",") : draftLocation);
    const productTypeParam = draftProductType === "All" ? undefined : (Array.isArray(draftProductType) ? draftProductType.join(",") : draftProductType);

    axiosInstance.get("/inventory-analysis/msls", { params: { platform: platformParam, brand: brandParam, category: categoryParam, location: locationParam, productType: productTypeParam, ...invDateParams } })
      .then(res => {
        if (res.data && Array.isArray(res.data)) {
          setLocalMsls(res.data);
          setDraftMsl(prev => {
            if (prev === "All") return "All";
            const currList = Array.isArray(prev) ? prev : [prev];
            const valid = currList.filter(m => res.data.includes(m));
            if (valid.length === 0) return (Array.isArray(prev) && prev.length === 0) ? [] : "All";
            return valid.length === res.data.length && res.data.length > 0 ? "All" : (valid.length === 1 ? valid[0] : valid);
          });
        }
      })
      .catch(() => { });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftLocation, draftBrand, draftCategory, draftPlatform, draftProductType, open, datesFetched, invStartStr, invEndStr]);

  React.useEffect(() => { setSearchTerm(""); }, [activeTab]);

  const tabConfig = {
    channel: { options: channels, value: draftChannel, onChange: setDraftChannel },
    platform: { options: localPlatforms, value: draftPlatform, onChange: setDraftPlatform },
    category: { options: localCategories, value: draftCategory, onChange: setDraftCategory },
    productType: { options: localProductTypes && localProductTypes.length > 0 ? localProductTypes : ["Silver", "Bronze", "Gold"], value: draftProductType, onChange: setDraftProductType },
    brand: { options: localBrands, value: draftBrand, onChange: setDraftBrand },
    location: { options: localLocations, value: draftLocation, onChange: setDraftLocation },
    msl: { options: localMsls, value: draftMsl, onChange: setDraftMsl },
  };

  const { options, value, onChange } = tabConfig[activeTab] || {};

  const getSelected = (v, opts) => {
    if (!opts) return [];
    if (v === "All" || (Array.isArray(v) && v.includes("All"))) return [...opts];
    if (Array.isArray(v)) return v;
    if (!v) return [];
    return [v];
  };

  const selected = getSelected(value, options);
  const filteredOptions = (options || []).filter(o => o.toLowerCase().includes(searchTerm.toLowerCase()));

  const toggle = (opt) => {
    let next;
    if (selected.includes(opt)) {
      next = selected.filter(s => s !== opt && s !== "All");
    } else {
      next = [...selected.filter(s => s !== "All"), opt];
    }
    if (next.length === (options || []).length && (options || []).length > 0) onChange("All");
    else onChange(next);
  };

  const selectAll = () => onChange("All");
  const clearAll = () => onChange([]);

  const tabMeta = availableTabs.find(t => t.key === activeTab);

  const countFor = (key) => {
    const cfg = tabConfig[key];
    const v = cfg ? cfg.value : undefined;
    const opts = cfg ? cfg.options : undefined;
    if (v === "All" || (Array.isArray(v) && v.includes("All"))) return 0;
    if (Array.isArray(v) && v.length === (opts || []).length && (opts || []).length > 0) return 0;
    if (Array.isArray(v)) return v.length;
    if (v) return 1;
    return 0;
  };

  const handleApply = () => {
    setSelectedChannel(draftChannel);
    setPlatform(draftPlatform);
    setSelectedCategory(draftCategory);
    if (setSelectedProductType) setSelectedProductType(draftProductType);
    setSelectedBrand(draftBrand);
    setSelectedLocation(draftLocation);
    if (setSelectedMsl) setSelectedMsl(draftMsl);
    onClose();
  };

  const handleCancel = () => onClose();

  const handleResetAll = () => {
    if (!hideChannel) {
      setDraftChannel("All");
      setDraftPlatform("All");
    }
    setDraftCategory("All");
    setDraftProductType("All");
    setDraftBrand("All");
    setDraftLocation("All");
    setDraftMsl("All");
    setSearchTerm("");
  };

  const totalActiveCount = availableTabs.reduce((sum, t) => sum + countFor(t.key), 0);

  return (
    <Dialog open={open} onClose={handleCancel} maxWidth="md" fullWidth PaperProps={{ sx: { borderRadius: "18px", boxShadow: "0 30px 60px -15px rgba(0,0,0,0.22), 0 0 0 1px rgba(0,0,0,0.04)", overflow: "hidden", height: "540px", display: "flex", flexDirection: "column", background: "#fff", } }}>
      <Box sx={{ display: "flex", flex: 1, minHeight: 0 }}>
        <Box sx={{ width: 230, flexShrink: 0, background: "linear-gradient(180deg, #f8fafc 0%, #f1f5f9 100%)", borderRight: "1px solid #e2e8f0", display: "flex", flexDirection: "column", }}>
          <Box sx={{ px: 2.5, pt: 2.5, pb: 2, background: "linear-gradient(135deg, #1e3a5f 0%, #2563eb 100%)", display: "flex", alignItems: "center", gap: 1.2, }}>
            <Box sx={{ width: 32, height: 32, borderRadius: "10px", background: "rgba(255,255,255,0.18)", display: "flex", alignItems: "center", justifyContent: "center", backdropFilter: "blur(8px)", }}>
              <SlidersHorizontal size={16} color="white" />
            </Box>
            <Box>
              <Typography sx={{ fontSize: "0.95rem", fontWeight: 700, color: "white", fontFamily: "'Inter', 'Roboto', sans-serif", lineHeight: 1.2, }}>Filters</Typography>
              <Typography sx={{ fontSize: "0.65rem", fontWeight: 500, color: "rgba(255,255,255,0.7)", fontFamily: "'Inter', 'Roboto', sans-serif", }}>{totalActiveCount > 0 ? `${totalActiveCount} active` : "None active"}</Typography>
            </Box>
          </Box>
          <Box sx={{ pt: 1.5, pb: 1, flex: 1, overflowY: "auto" }}>
            {availableTabs.map(tab => {
              const isActive = activeTab === tab.key;
              const cnt = countFor(tab.key);
              const TabIcon = tab.icon;
              return (
                <Box key={tab.key} onClick={() => setActiveTab(tab.key)} sx={{ mx: 1, mb: 0.5, px: 1.8, py: 1.3, cursor: "pointer", display: "flex", alignItems: "center", gap: 1.2, borderRadius: "10px", bgcolor: isActive ? "white" : "transparent", color: isActive ? "#1e3a5f" : "#64748b", fontWeight: isActive ? 700 : 500, fontSize: "0.85rem", fontFamily: "'Inter', 'Roboto', sans-serif", transition: "all 0.2s cubic-bezier(0.4, 0, 0.2, 1)", boxShadow: isActive ? "0 2px 8px rgba(37,99,235,0.10)" : "none", border: isActive ? "1px solid rgba(37,99,235,0.12)" : "1px solid transparent", "&:hover": { bgcolor: isActive ? "white" : "rgba(255,255,255,0.65)", transform: "translateX(2px)", }, }}>
                  <Box sx={{ width: 28, height: 28, borderRadius: "8px", background: isActive ? "linear-gradient(135deg, #2563eb, #3b82f6)" : "#e2e8f0", display: "flex", alignItems: "center", justifyContent: "center", transition: "all 0.2s ease", }}>
                    <TabIcon size={14} color={isActive ? "white" : "#94a3b8"} />
                  </Box>
                  <span style={{ flex: 1 }}>{tab.label}</span>
                  {cnt > 0 && (
                    <Box component="span" sx={{ background: isActive ? "linear-gradient(135deg, #2563eb, #3b82f6)" : "#94a3b8", color: "white", borderRadius: "6px", px: 0.7, py: 0.15, fontSize: "0.6rem", fontWeight: 700, minWidth: 18, textAlign: "center", lineHeight: "16px", }}>{cnt}</Box>
                  )}
                </Box>
              );
            })}
          </Box>
        </Box>
        <Box sx={{ flex: 1, display: "flex", flexDirection: "column", minHeight: 0 }}>
          <Box sx={{ px: 3, pt: 2.5, pb: 1.5, position: "relative" }}>
            <IconButton onClick={handleCancel} sx={{ position: "absolute", top: 12, right: 12, width: 32, height: 32, bgcolor: "#f1f5f9", "&:hover": { bgcolor: "#e2e8f0" }, transition: "all 0.15s ease", }}>
              <X size={16} color="#64748b" />
            </IconButton>
            <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", pr: 5 }}>
              <Box>
                <Typography sx={{ fontWeight: 700, fontSize: "1.1rem", fontFamily: "'Inter', 'Roboto', sans-serif", color: "#0f172a", letterSpacing: "-0.01em" }}>{tabMeta?.label}</Typography>
                <Typography sx={{ fontSize: "0.76rem", color: "#94a3b8", mt: 0.2, fontFamily: "'Inter', 'Roboto', sans-serif" }}>Select {tabMeta?.label.toLowerCase()}s to filter your dashboard</Typography>
              </Box>
              <Box sx={{ background: selected.length === (options || []).length ? "linear-gradient(135deg, #2563eb, #3b82f6)" : "#f1f5f9", color: selected.length === (options || []).length ? "white" : "#475569", borderRadius: "20px", px: 1.5, py: 0.4, fontSize: "0.72rem", fontWeight: 600, whiteSpace: "nowrap", fontFamily: "'Inter', 'Roboto', sans-serif", transition: "all 0.2s ease", }}>{selected.length === (options || []).length ? "All" : selected.length} selected</Box>
            </Box>
            <Box sx={{ display: "flex", alignItems: "center", gap: 0.8, mt: 1.5 }}>
              <Button size="small" variant="outlined" onClick={selectAll} sx={{ textTransform: "none", borderRadius: "8px", fontSize: "0.72rem", fontWeight: 600, borderColor: "#e2e8f0", color: "#334155", px: 1.5, py: 0.3, fontFamily: "'Inter', 'Roboto', sans-serif", "&:hover": { borderColor: "#2563eb", color: "#2563eb", bgcolor: "#eff6ff" }, transition: "all 0.15s ease", }}>Select all</Button>
              <Button size="small" variant="outlined" onClick={clearAll} sx={{ textTransform: "none", borderRadius: "8px", fontSize: "0.72rem", fontWeight: 600, borderColor: "#e2e8f0", color: "#334155", px: 1.5, py: 0.3, fontFamily: "'Inter', 'Roboto', sans-serif", "&:hover": { borderColor: "#ef4444", color: "#ef4444", bgcolor: "#fef2f2" }, transition: "all 0.15s ease", }}>Clear</Button>
              <TextField size="small" placeholder="Search..." value={searchTerm} onChange={(e) => setSearchTerm(e.target.value)} InputProps={{ startAdornment: <Search size={14} style={{ marginRight: 6, color: "#94a3b8" }} />, sx: { borderRadius: "10px", bgcolor: "#f8fafc", height: "32px", fontSize: "0.78rem", fontFamily: "'Inter', 'Roboto', sans-serif", "& fieldset": { borderColor: "#e2e8f0" }, "&:hover fieldset": { borderColor: "#cbd5e1 !important" }, "&.Mui-focused fieldset": { borderColor: "#2563eb !important", borderWidth: "1.5px !important" }, }, }} sx={{ ml: "auto", width: 190 }} />
            </Box>
          </Box>
          <Divider sx={{ borderColor: "#f1f5f9" }} />
          <Box sx={{ flex: 1, overflowY: "auto", px: 1.5, py: 0.5, "&::-webkit-scrollbar": { width: "5px" }, "&::-webkit-scrollbar-track": { bgcolor: "transparent" }, "&::-webkit-scrollbar-thumb": { bgcolor: "#d1d5db", borderRadius: "10px" }, "&::-webkit-scrollbar-thumb:hover": { bgcolor: "#9ca3af" }, }}>
            {(filteredOptions || []).length === 0 ? (
              <Box sx={{ textAlign: "center", py: 6 }}><Search size={32} color="#cbd5e1" style={{ marginBottom: 8 }} /><Typography sx={{ color: "#94a3b8", fontSize: "0.85rem", fontFamily: "'Inter', 'Roboto', sans-serif" }}>No results found</Typography></Box>
            ) : (
              (filteredOptions || []).map((opt) => {
                const isChecked = selected.includes(opt);
                return (
                  <Box key={opt} onClick={() => toggle(opt)} sx={{ display: "flex", alignItems: "center", gap: 1.5, px: 1.5, py: 1, mx: 0.5, my: 0.3, cursor: "pointer", borderRadius: "10px", bgcolor: isChecked ? "#eff6ff" : "transparent", border: isChecked ? "1px solid #bfdbfe" : "1px solid transparent", transition: "all 0.15s cubic-bezier(0.4, 0, 0.2, 1)", "&:hover": { bgcolor: isChecked ? "#dbeafe" : "#f8fafc", transform: "translateX(2px)", }, }}>
                    <Checkbox size="small" checked={isChecked} sx={{ p: 0.3, color: "#cbd5e1", "&.Mui-checked": { color: "#2563eb" }, transition: "all 0.15s ease", }} />
                    <Typography sx={{ fontSize: "0.84rem", fontWeight: isChecked ? 600 : 450, color: isChecked ? "#1e40af" : "#475569", fontFamily: "'Inter', 'Roboto', sans-serif", transition: "all 0.15s ease", textTransform: activeTab === "msl" ? 'none' : 'capitalize' }}>{activeTab === "msl" ? (opt === "1" ? "Top SKUs" : (opt === "0" ? "All SKUs" : opt)) : opt}</Typography>
                  </Box>
                );
              })
            )}
          </Box>
        </Box>
      </Box>
      <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", borderTop: "1px solid #e2e8f0", px: 3, py: 1.8, background: "linear-gradient(180deg, #ffffff 0%, #fafbfc 100%)", }}>
        <Button variant="text" onClick={handleResetAll} startIcon={<X size={14} />} sx={{ textTransform: "none", borderRadius: "10px", fontWeight: 600, fontSize: "0.78rem", color: "#ef4444", px: 1.5, fontFamily: "'Inter', 'Roboto', sans-serif", "&:hover": { bgcolor: "#fef2f2" }, transition: "all 0.15s ease", }}>Reset All</Button>
        <Box sx={{ display: "flex", gap: 1.2 }}>
          <Button variant="outlined" onClick={handleCancel} sx={{ textTransform: "none", borderRadius: "10px", fontWeight: 600, fontSize: "0.78rem", borderColor: "#e2e8f0", color: "#64748b", px: 2.5, fontFamily: "'Inter', 'Roboto', sans-serif", "&:hover": { borderColor: "#cbd5e1", bgcolor: "#f8fafc" }, transition: "all 0.15s ease", }}>Cancel</Button>
          <Button variant="contained" onClick={handleApply} sx={{ textTransform: "none", borderRadius: "10px", fontWeight: 700, fontSize: "0.8rem", background: "linear-gradient(135deg, #2563eb 0%, #1d4ed8 100%)", color: "white", px: 3.5, py: 0.8, fontFamily: "'Inter', 'Roboto', sans-serif", boxShadow: "0 4px 14px rgba(37,99,235,0.35)", "&:hover": { background: "linear-gradient(135deg, #1d4ed8 0%, #1e40af 100%)", boxShadow: "0 6px 20px rgba(37,99,235,0.45)", transform: "translateY(-1px)", }, transition: "all 0.2s cubic-bezier(0.4, 0, 0.2, 1)", }}>Apply Filters</Button>
        </Box>
      </Box>
    </Dialog>
  );
}

const Header = ({ title = "Business Overview", onMenuClick, filters, onFiltersChange, hideFilters = false }) => {
  const [isExpanded, setIsExpanded] = React.useState(true);
  const [filterModalOpen, setFilterModalOpen] = React.useState(false);
  const [availFilterModalOpen, setAvailFilterModalOpen] = React.useState(false);
  const [visibilityFilterModalOpen, setVisibilityFilterModalOpen] = React.useState(false);
  const [pricingFilterModalOpen, setPricingFilterModalOpen] = React.useState(false);
  const [performanceFilterModalOpen, setPerformanceFilterModalOpen] = React.useState(false);
  const [marketShareFilterModalOpen, setMarketShareFilterModalOpen] = React.useState(false);
  const [contentFilterModalOpen, setContentFilterModalOpen] = React.useState(false);
  const [inventoryFilterModalOpen, setInventoryFilterModalOpen] = React.useState(false);
  const [osaFilterModalOpen, setOsaFilterModalOpen] = React.useState(false);
  const [priorityActionFilterModalOpen, setPriorityActionFilterModalOpen] = React.useState(false);
  const [darkStoreModalOpen, setDarkStoreModalOpen] = React.useState(false);
  const [darkStoreTotalCount, setDarkStoreTotalCount] = React.useState(null);
  const [osaBrands, setOsaBrands] = React.useState([]);

  React.useEffect(() => {
    if (title === "Business Overview") {
      axiosInstance
        .get("/watchtower/dark-store-count")
        .then((res) => {
          if (res.data && typeof res.data.totalCount === "number") {
            setDarkStoreTotalCount(res.data.totalCount);
          }
        })
        .catch((err) => {
          console.error("[Header] Error fetching dark store count:", err);
        });
    }
  }, [title]);

  const {
    channels,
    selectedChannel,
    setSelectedChannel,
    msls,
    selectedMsl,
    setSelectedMsl,
    sapCodes,
    selectedSapCode,
    setSelectedSapCode,
    productTypes,
    setProductTypes,
    selectedProductType,
    setSelectedProductType,
    subBrands,
    selectedSubBrand,
    setSelectedSubBrand,
    brands,
    selectedBrand,
    setSelectedBrand,
    keywords,
    selectedKeyword,
    setSelectedKeyword,
    keywordTypes,
    selectedKeywordType,
    setSelectedKeywordType,
    locations,
    selectedLocation,
    setSelectedLocation,
    states,
    selectedState,
    setSelectedState,
    platforms,
    platform,
    setPlatform,
    timeStart,
    setTimeStart,
    timeEnd,
    setTimeEnd,
    setUserSetDate,
    compareStart,
    setCompareStart,
    compareEnd,
    setCompareEnd,
    setComparisonLabel,
    categories,
    visibilityCategories,
    selectedCategory,
    setSelectedCategory,
    subCategories,
    selectedSubCategory,
    setSelectedSubCategory,
    availSubCategories,
    pricingSubCategories,
    selectedAvailSubCategory,
    setSelectedAvailSubCategory,
    maxDate,
    minDate,
    datesFetched,
    visibilityMode,
    setVisibilityMode,
    selectedRank,
    setSelectedRank,
    paPriority,
    setPaPriority,
    paStatus,
    setPaStatus,
    paPlatform,
    setPaPlatform,
    paBrand,
    setPaBrand,
    paCity,
    setPaCity,
    paFilters,
    setPaFilters,
    refreshDates,
    refreshFilters,
  } = React.useContext(FilterContext);

  const hasRestrictedPlatforms = React.useMemo(() => {
    try {
      const storedUser = JSON.parse(sessionStorage.getItem('user') || sessionStorage.getItem('kiryana_user') || '{}');
      const tabPerms = storedUser?.tabPermissions || {};
      return Object.keys(tabPerms).some(
        key => key.startsWith('platform_') && tabPerms[key] === false
      );
    } catch (_) {
      return false;
    }
  }, []);

  const isHayatna = React.useMemo(() => {
    try {
      const storedUser = JSON.parse(sessionStorage.getItem('user') || sessionStorage.getItem('kiryana_user') || '{}');
      return storedUser?.dbName?.toLowerCase()?.includes('hayatna') || false;
    } catch (_) {
      return false;
    }
  }, []);

  const { socketMaxDates } = useSocket();

  const currentChannel = filters?.channel || selectedChannel;
  const currentPlatform = filters?.platform || platform;
  const currentBrand = filters?.brand || selectedBrand;

  // ─── RESET ALL FILTERS TO DEFAULTS ───
  const handleResetFilters = React.useCallback(() => {
    // Reset data filter selections to "All" (defaults)
    setSelectedCategory("All");
    setSelectedBrand("All");
    setSelectedLocation("All");
    setSelectedMsl("All");
    setSelectedKeyword(["All"]);
    setSelectedKeywordType(["All"]);
    setSelectedRank("Top 10");
    setVisibilityMode("sos");
    if (setSelectedSubCategory) setSelectedSubCategory("All");
    if (setSelectedAvailSubCategory) setSelectedAvailSubCategory("All");
    if (setSelectedSubBrand) setSelectedSubBrand("All");
    if (setSelectedSapCode) setSelectedSapCode("All");

    // Also reset Channel and Platform to "All" (or defaults if restricted)
    setSelectedChannel("All");
    setPlatform(hasRestrictedPlatforms ? platforms.filter(p => p !== 'All') : "All");

    // Reset Priority Action filters
    setPaPriority("All");
    setPaStatus("All");
    setPaPlatform("All");
    setPaBrand("All");
    setPaCity("All");

    // Reset local page-level filters (brand, category, platform, channel)
    if (onFiltersChange) {
      onFiltersChange(prev => ({
        ...prev,
        brand: undefined,
        category: undefined,
        subCategory: undefined,
        subBrand: undefined,
        platform: hasRestrictedPlatforms ? platforms.filter(p => p !== 'All') : "All",
        channel: "All",
      }));
    }

    // Reset dates to server defaults by clearing userSetDate and re-fetching
    setUserSetDate(false);
    setComparisonLabel("VS PREV. PERIOD");

    // Re-fetch default dates from the backend
    if (refreshDates) refreshDates();
  }, [
    setSelectedCategory, setSelectedBrand,
    setSelectedLocation, setSelectedMsl, setSelectedKeyword, setSelectedKeywordType,
    setSelectedRank, setVisibilityMode, setSelectedSubCategory, setSelectedAvailSubCategory, setSelectedSubBrand, setSelectedSapCode,
    setSelectedChannel, setPlatform, hasRestrictedPlatforms, platforms,
    setPaPriority, setPaStatus, setPaPlatform, setPaBrand, setPaCity,
    onFiltersChange, setUserSetDate, setComparisonLabel,
    refreshDates,
  ]);

  const location = useLocation();

  React.useEffect(() => {
    if (location.pathname === "/market-coverage" || location.pathname === "/on-shelf-availability") {
      if (!datesFetched) return;
      const fetchOsaBrands = async () => {
        try {
          const { dateParams } = getModalDateParams(timeStart, timeEnd, datesFetched);
          const res = await axiosInstance.get('/availability-analysis/brand-options', {
            params: {
              platform: currentPlatform,
              channel: currentChannel,
              category: selectedCategory,
              ...dateParams
            }
          });
          setOsaBrands(["All", ...(res.data.brands || [])]);
        } catch (error) {
          console.error("Failed to fetch OSA Brands:", error);
          setOsaBrands(["All"]);
        }
      };
      fetchOsaBrands();
    }
  }, [location.pathname, currentPlatform, currentChannel, selectedCategory, datesFetched, timeStart, timeEnd]);

  const tableName = React.useMemo(() => getTableForRoute(location.pathname), [location.pathname]);

  const formattedDate = React.useMemo(() => {
    const socketDate = socketMaxDates?.[tableName] || (tableName === "rb_review_olap" && socketMaxDates?.["rb_reviews_olap"]);
    const dateToUse = socketDate || maxDate;
    if (!dateToUse) return "—";
    const d = dayjs(dateToUse);
    return d.isValid() ? d.format("DD MMM YYYY") : "—";
  }, [socketMaxDates, tableName, maxDate]);

  const localSetSelectedChannel = (val) => {
    if (onFiltersChange) {
      onFiltersChange(prev => ({ ...prev, channel: val }));
    } else {
      setSelectedChannel(val);
    }
  };

  const localSetPlatform = (val) => {
    let finalVal = val;
    if (hasRestrictedPlatforms && title !== "Business Overview" && (val === "All" || (Array.isArray(val) && val.includes("All")))) {
      finalVal = platforms.filter(p => p !== 'All');
    }
    if (onFiltersChange) {
      onFiltersChange(prev => ({ ...prev, platform: finalVal }));
    } else {
      setPlatform(finalVal);
    }
  };

  const localSetSelectedOsaBrand = (val) => {
    if (onFiltersChange) {
      onFiltersChange(prev => ({ ...prev, brand: val }));
    } else {
      setSelectedBrand(val);
    }
  };

  const localSetSelectedCategory = (val) => {
    if (onFiltersChange) {
      onFiltersChange(prev => ({ ...prev, category: val }));
    } else {
      setSelectedCategory(val);
    }
  };

  // 🌗 Dark/Light Mode

  const isGeoPage = location.pathname === "/geo-intelligence";

  if (isGeoPage) {
    return (
      <Box
        sx={{
          display: { xs: "flex", sm: "none" },
          bgcolor: (theme) => theme.palette.background.paper,
          borderBottom: "1px solid",
          borderColor: "#e5e7eb",
          px: 2,
          py: 0.8,
          position: "sticky",
          top: 0,
          zIndex: 1200,
          alignItems: "center"
        }}
      >
        <IconButton
          onClick={onMenuClick}
          sx={{ display: "block", p: 0.5 }}
        >
          <MenuIcon />
        </IconButton>
      </Box>
    );
  }

  return (
    <Box
      sx={{
        bgcolor: (theme) => theme.palette.background.paper,
        borderBottom: "1px solid",
        borderColor: "#e5e7eb",
        px: { xs: 2, sm: 3 },
        pt: { xs: 1, sm: 1.2 },
        pb: { xs: 1, sm: 1 },
        position: "sticky",
        top: 0,
        zIndex: 1200,
        transition: "all 0.3s ease",
      }}
    >
      {/* ---------------- FIRST ROW ---------------- */}
      <Box
        sx={{
          display: "flex",
          justifyContent: "space-between",
          flexWrap: { xs: "wrap", lg: "nowrap" },
          gap: 1.5,
          alignItems: { xs: "flex-start", md: "center" },
          pb: 0.2,
        }}
      >
        {/* LEFT SIDE */}
        <Box sx={{
          display: "flex",
          alignItems: "center",
          gap: 1,
          width: { xs: "100%", md: "auto" },
          justifyContent: { xs: "space-between", md: "flex-start" }
        }}>
          <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
            <IconButton
              onClick={onMenuClick}
              sx={{ display: { xs: "block", sm: "none" }, p: 0.5 }}
            >
              <MenuIcon />
            </IconButton>

            <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
              {!hideFilters && location.pathname !== "/scheduled-reports" && location.pathname !== "/download-report" && (
                <IconButton
                  size="small"
                  onClick={() => setIsExpanded(!isExpanded)}
                  sx={{
                    bgcolor: "#f1f5f9",
                    "&:hover": { bgcolor: "#e2e8f0" },
                    transform: isExpanded ? "rotate(180deg)" : "rotate(0deg)",
                    transition: "transform 0.3s ease",
                  }}
                >
                  <ChevronDown size={18} />
                </IconButton>
              )}

              {title && (
                <Box sx={{ display: "flex", flexDirection: "column" }}>
                  <Box sx={{ display: "flex", alignItems: "center", gap: 1.2 }}>
                    <Typography
                      fontWeight="600"
                      sx={{ whiteSpace: "nowrap", lineHeight: 1.2, fontSize: { xs: "0.9rem", sm: "1.0rem" }, color: "#1e3a5f" }}
                    >
                      {title}
                    </Typography>
                    {title === "Business Overview" && (
                      <Box
                        onClick={() => setDarkStoreModalOpen(true)}
                        sx={{
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 0.6,
                          px: 1.2,
                          py: 0.3,
                          borderRadius: "20px",
                          bgcolor: "#eff6ff",
                          border: "1px solid #bfdbfe",
                          color: "#2563eb",
                          fontSize: "0.72rem",
                          fontWeight: 600,
                          cursor: "pointer",
                          transition: "all 0.2s ease",
                          userSelect: "none",
                          "&:hover": {
                            bgcolor: "#dbeafe",
                            borderColor: "#93c5fd",
                            boxShadow: "0 2px 6px rgba(37,99,235,0.12)",
                          },
                        }}
                      >
                        <Store size={13} strokeWidth={2.2} />
                        <span>
                          Dark Store Count
                          {darkStoreTotalCount !== null
                            ? `: ${darkStoreTotalCount.toLocaleString("en-IN")}`
                            : ""}
                        </span>
                      </Box>
                    )}
                  </Box>
                  <Typography
                    sx={{
                      fontSize: "0.7rem",
                      fontWeight: 500,
                      color: "#64748b",
                      mt: 0.2,
                      fontFamily: "'Inter', sans-serif",
                    }}
                  >
                    Data Updated: <span style={{ color: "#2563eb", fontWeight: 700 }}>{formattedDate}</span>
                  </Typography>
                  {title === "Availability Analysis" || title === "Visibility Analysis" ? (
                    <>
                      {/* Channel Switch Removed as per user request */}                      {/* SOS / BSR Toggle below Channel Switch */}
                      {title === "Visibility Analysis" && !isHayatna && (['ecommerce', 'e-commerce', 'ecom'].includes((Array.isArray(selectedChannel) ? selectedChannel.join(',') : String(selectedChannel || '')).toLowerCase())) && (
                        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mt: 0.5 }}>
                          <Box sx={{ display: 'flex', bgcolor: '#f1f5f9', borderRadius: '8px', p: '3px', width: 'fit-content', border: '1px solid #e2e8f0' }}>
                            <Box
                              onClick={() => setVisibilityMode('sos')}
                              sx={{
                                px: 1.2, py: 0.2,
                                fontSize: '0.6rem',
                                fontWeight: visibilityMode === 'sos' ? 700 : 500,
                                color: visibilityMode === 'sos' ? '#ffffff' : '#64748b',
                                bgcolor: visibilityMode === 'sos' ? '#6366f1' : 'transparent',
                                borderRadius: '6px',
                                cursor: 'pointer',
                                transition: 'all 0.2s',
                                fontFamily: "'Inter', 'Roboto', sans-serif"
                              }}
                            >
                              Share of Shelf
                            </Box>
                            {(() => {
                              const isAmazon = platform === 'Amazon' || platform === 'amazon' || (Array.isArray(platform) && platform.some(p => p?.toLowerCase() === 'amazon'));
                              const isBsrDisabled = !isAmazon;

                              return (
                                <Box
                                  onClick={() => {
                                    if (isBsrDisabled) return;
                                    setVisibilityMode('bsr');
                                  }}
                                  sx={{
                                    px: 1.2, py: 0.2,
                                    fontSize: '0.6rem',
                                    fontWeight: visibilityMode === 'bsr' ? 700 : 500,
                                    color: visibilityMode === 'bsr' ? '#ffffff' : (isBsrDisabled ? '#94a3b8' : '#64748b'),
                                    bgcolor: visibilityMode === 'bsr' ? '#6366f1' : 'transparent',
                                    borderRadius: '6px',
                                    cursor: isBsrDisabled ? 'not-allowed' : 'pointer',
                                    opacity: isBsrDisabled ? 0.5 : 1,
                                    transition: 'all 0.2s',
                                    fontFamily: "'Inter', 'Roboto', sans-serif"
                                  }}
                                >
                                  BSR
                                </Box>
                              );
                            })()}
                          </Box>

                          <Tooltip title="BSR page contains only Amazon platform data" arrow placement="top">
                            <Box sx={{ display: 'flex', alignItems: 'center', cursor: 'pointer', opacity: 0.6, '&:hover': { opacity: 1 } }}>
                              <Info size={14} />
                            </Box>
                          </Tooltip>
                        </Box>
                      )}
                    </>
                  ) : null}
                </Box>
              )}
            </Box>
          </Box>

        </Box>

        {/* FILTERS CONTAINER */}
        <AnimatePresence>
          {!hideFilters && isExpanded && location.pathname !== "/scheduled-reports" && location.pathname !== "/download-report" && (
            <Box
              component={motion.div}
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: "auto" }}
              exit={{ opacity: 0, height: 0 }}
              sx={{
                display: "flex",
                gap: 1.5,
                flexWrap: { xs: "wrap", lg: "nowrap" },
                alignItems: "flex-end",
                width: { xs: "100%", md: "auto" },
                overflow: "visible",
              }}
            >

              {/* ============ WATCH TOWER / MARKET SHARE / PRICING ANALYSIS / INVENTORY ANALYSIS: SINGLE FILTER BUTTON ============ */}
              {(title === "Business Overview" || title === "Insights" || title === "Market Share" || title === "Market Coverage" || title === "Availability Analysis" || title === "Visibility Analysis" || title === "Pricing Analysis" || title === "Performance Marketing" || title === "Content Analysis" || title === "Inventory Analysis" || title === "Priority Action") ? (
                <>
                  <Box sx={{ display: "flex", alignItems: "flex-end", gap: 1 }}>
                    {/* RESET FILTERS BUTTON */}
                    <Tooltip title="Reset all filters to defaults" arrow placement="bottom">
                      <Button
                        onClick={handleResetFilters}
                        variant="outlined"
                        startIcon={<RotateCcw size={14} strokeWidth={2.5} />}
                        sx={{
                          height: "36px",
                          textTransform: "none",
                          borderRadius: "10px",
                          borderColor: "#e2e8f0",
                          color: "#64748b",
                          fontWeight: 600,
                          fontSize: "0.82rem",
                          fontFamily: "'Inter', 'Roboto', sans-serif",
                          px: 1.8,
                          gap: 0.3,
                          letterSpacing: "0.01em",
                          bgcolor: "white",
                          transition: "all 0.2s cubic-bezier(0.4, 0, 0.2, 1)",
                          "&:hover": {
                            borderColor: "#cbd5e1",
                            transform: "translateY(-2px)",
                            boxShadow: "0 4px 12px rgba(0,0,0,0.08)",
                            "& .reset-icon": {
                              transform: "rotate(-180deg)",
                            },
                          },
                        }}
                      >
                        <Box component="span" className="reset-icon" sx={{ display: "inline-flex", transition: "transform 0.4s ease" }}>
                        </Box>
                        Reset
                      </Button>
                    </Tooltip>

                    {/* FILTERS BUTTON */}
                    <Button
                      onClick={() => {
                        if (title === "Business Overview" || title === "Insights") setFilterModalOpen(true);
                        else if (title === "Market Share") setMarketShareFilterModalOpen(true);
                        else if (title === "Availability Analysis") setAvailFilterModalOpen(true);
                        else if (title === "Visibility Analysis") setVisibilityFilterModalOpen(true);
                        else if (title === "Pricing Analysis") setPricingFilterModalOpen(true);
                        else if (title === "Performance Marketing") setPerformanceFilterModalOpen(true);
                        else if (title === "Content Analysis") setContentFilterModalOpen(true);
                        else if (title === "Inventory Analysis") setInventoryFilterModalOpen(true);
                        else if (title === "Market Coverage") setOsaFilterModalOpen(true);
                        else if (title === "Priority Action") setPriorityActionFilterModalOpen(true);
                      }}
                      variant="contained"
                      startIcon={<SlidersHorizontal size={14} strokeWidth={2.5} />}
                      sx={{
                        height: "36px",
                        textTransform: "none",
                        borderRadius: "10px",
                        background: "linear-gradient(135deg, #1e3a5f 0%, #2563eb 100%)",
                        color: "white",
                        fontWeight: 600,
                        fontSize: "0.82rem",
                        fontFamily: "'Inter', 'Roboto', sans-serif",
                        px: 2.2,
                        gap: 0.5,
                        letterSpacing: "0.01em",
                        boxShadow: "0 2px 8px rgba(37,99,235,0.25), 0 1px 3px rgba(0,0,0,0.08)",
                        transition: "all 0.2s cubic-bezier(0.4, 0, 0.2, 1)",
                        "&:hover": {
                          background: "linear-gradient(135deg, #172e4f 0%, #1d4ed8 100%)",
                          boxShadow: "0 4px 14px rgba(37,99,235,0.35), 0 2px 6px rgba(0,0,0,0.1)",
                          transform: "translateY(-1px)",
                        },
                      }}
                    >
                      Filters
                      {(() => {
                        let count = 0;
                        if (title !== "Business Overview") {
                          if (currentChannel !== "All" && !(Array.isArray(currentChannel) && currentChannel.length === channels.length)) count++;
                          if (currentPlatform !== "All" && !(Array.isArray(currentPlatform) && currentPlatform.length === platforms.length)) count++;
                        }
                        if (selectedCategory !== "All" && !(Array.isArray(selectedCategory) && selectedCategory.length === categories.length)) count++;
                        if (title === "Availability Analysis") {
                          if (availSubCategories.length > 0 && selectedAvailSubCategory !== "All" && !(Array.isArray(selectedAvailSubCategory) && (selectedAvailSubCategory.includes("All") || selectedAvailSubCategory.length === availSubCategories.length))) count++;
                          if (selectedBrand !== "All" && !(Array.isArray(selectedBrand) && selectedBrand.includes("All"))) count++;
                          if (selectedLocation !== "All" && !(Array.isArray(selectedLocation) && selectedLocation.length === locations.length)) count++;
                          if (selectedMsl !== "All" && !(Array.isArray(selectedMsl) && selectedMsl.includes("All"))) count++;
                          if (selectedSapCode !== "All" && !(Array.isArray(selectedSapCode) && selectedSapCode.includes("All"))) count++;
                        } else if (title === "Visibility Analysis") {
                          if (selectedBrand !== "All" && !(Array.isArray(selectedBrand) && selectedBrand.includes("All"))) count++;
                          if (selectedKeywordType !== "All" && !(Array.isArray(selectedKeywordType) && selectedKeywordType.includes("All"))) count++;
                          if (selectedKeyword !== "All" && !(Array.isArray(selectedKeyword) && selectedKeyword.includes("All"))) count++;
                          if (selectedRank !== "All" && !(Array.isArray(selectedRank) && selectedRank.includes("All"))) count++;
                        } else if (title === "Pricing Analysis") {
                          if (pricingSubCategories.length > 0 && selectedAvailSubCategory !== "All" && !(Array.isArray(selectedAvailSubCategory) && (selectedAvailSubCategory.includes("All") || selectedAvailSubCategory.length === pricingSubCategories.length))) count++;
                          if (selectedBrand !== "All" && !(Array.isArray(selectedBrand) && selectedBrand.includes("All"))) count++;
                          if (selectedLocation !== "All" && !(Array.isArray(selectedLocation) && selectedLocation.length === locations.length)) count++;
                          if (selectedMsl !== "All" && !(Array.isArray(selectedMsl) && selectedMsl.includes("All"))) count++;
                          if (selectedSapCode !== "All" && !(Array.isArray(selectedSapCode) && selectedSapCode.includes("All"))) count++;
                          if (selectedProductType !== "All" && !(Array.isArray(selectedProductType) && selectedProductType.includes("All"))) count++;
                        } else if (title === "Performance Marketing" || title === "Content Analysis") {
                          if (selectedBrand !== "All" && !(Array.isArray(selectedBrand) && selectedBrand.includes("All"))) count++;
                          if (selectedLocation !== "All" && !(Array.isArray(selectedLocation) && selectedLocation.length === locations.length)) count++;
                        } else if (title === "Inventory Analysis") {
                          if (selectedBrand !== "All" && !(Array.isArray(selectedBrand) && selectedBrand.includes("All"))) count++;
                          if (selectedLocation !== "All" && !(Array.isArray(selectedLocation) && selectedLocation.length === locations.length)) count++;
                          if (selectedMsl !== "All" && !(Array.isArray(selectedMsl) && selectedMsl.includes("All"))) count++;
                        } else if (title === "Market Coverage") {
                          if (currentBrand !== "All" && !(Array.isArray(currentBrand) && currentBrand.includes("All"))) count++;
                        } else if (title === "Priority Action") {
                          if (paPriority !== "All") count++;
                          if (paStatus !== "All") count++;
                          if (paBrand !== "All") count++;
                          if (paCity !== "All") count++;
                        } else if (title !== "Market Share") {
                          if (selectedBrand !== "All" && !(Array.isArray(selectedBrand) && selectedBrand.length === brands.length)) count++;
                        }
                        return count > 0 ? (
                          <Box
                            component="span"
                            sx={{
                              ml: 0.5,
                              bgcolor: "rgba(255,255,255,0.25)",
                              backdropFilter: "blur(4px)",
                              color: "white",
                              borderRadius: "6px",
                              minWidth: 20,
                              height: 20,
                              display: "inline-flex",
                              alignItems: "center",
                              justifyContent: "center",
                              fontSize: "0.68rem",
                              fontWeight: 700,
                              border: "1px solid rgba(255,255,255,0.3)",
                            }}
                          >
                            {count}
                          </Box>
                        ) : null;
                      })()}
                    </Button>
                  </Box>

                  {/* DARK STORE COUNT MODAL */}
                  {title === "Business Overview" && (
                    <DarkStoreCountModal
                      open={darkStoreModalOpen}
                      onClose={() => setDarkStoreModalOpen(false)}
                      onDataFetched={setDarkStoreTotalCount}
                    />
                  )}

                  {/* WATCH TOWER FILTER MODAL */}
                  {(title === "Business Overview" || title === "Insights") && (
                    <WatchTowerFilterModal
                      open={filterModalOpen}
                      onClose={() => setFilterModalOpen(false)}
                      hideChannelPlatform={false}
                      channels={channels}
                      selectedChannel={currentChannel}
                      setSelectedChannel={localSetSelectedChannel}
                      platforms={platforms}
                      platform={currentPlatform}
                      setPlatform={localSetPlatform}
                      categories={categories}
                      selectedCategory={selectedCategory}
                      setSelectedCategory={setSelectedCategory}
                      brands={brands}
                      selectedBrand={selectedBrand}
                      setSelectedBrand={setSelectedBrand}
                      states={states}
                      selectedState={selectedState}
                      setSelectedState={setSelectedState}
                      locations={title === "Insights" ? ['Chandigarh', 'Delhi', 'Gurugram', 'Faridabad', 'Lucknow', 'Kolkata', 'Ahmedabad', 'Mumbai', 'Pune', 'Hyderabad', 'Bengaluru', 'Chennai'] : locations}
                      selectedLocation={selectedLocation}
                      setSelectedLocation={setSelectedLocation}
                      isBusinessOverview={title === "Business Overview"}
                      msls={msls}
                      selectedMsl={selectedMsl}
                      setSelectedMsl={setSelectedMsl}
                      sapCodes={sapCodes}
                      selectedSapCode={selectedSapCode}
                      setSelectedSapCode={setSelectedSapCode}
                      subBrands={subBrands}
                      selectedSubBrand={selectedSubBrand}
                      setSelectedSubBrand={setSelectedSubBrand}
                      timeStart={timeStart}
                      timeEnd={timeEnd}
                      datesFetched={datesFetched}
                    />
                  )}

                  {/* MARKET SHARE FILTER MODAL */}
                  {title === "Market Share" && (
                    <MarketShareFilterModal
                      open={marketShareFilterModalOpen}
                      onClose={() => setMarketShareFilterModalOpen(false)}
                      channels={channels}
                      selectedChannel={currentChannel}
                      setSelectedChannel={localSetSelectedChannel}
                      platforms={platforms}
                      platform={currentPlatform}
                      setPlatform={localSetPlatform}
                      categories={categories}
                      selectedCategory={selectedCategory}
                      setSelectedCategory={setSelectedCategory}
                      subCategories={subCategories}
                      selectedSubCategory={selectedSubCategory}
                      setSelectedSubCategory={setSelectedSubCategory}
                      subBrands={subBrands}
                      selectedSubBrand={selectedSubBrand}
                      setSelectedSubBrand={setSelectedSubBrand}
                      osaBrands={brands}
                      selectedOsaBrand={selectedBrand}
                      setSelectedOsaBrand={setSelectedBrand}
                      hideChannel={true}
                      isMarketShare={true}
                      timeStart={timeStart}
                      timeEnd={timeEnd}
                      datesFetched={datesFetched}
                    />
                  )}

                  {/* MARKET COVERAGE FILTER MODAL */}
                  {title === "Market Coverage" && (
                    <MarketShareFilterModal
                      open={osaFilterModalOpen}
                      onClose={() => setOsaFilterModalOpen(false)}
                      channels={channels}
                      selectedChannel={currentChannel}
                      setSelectedChannel={localSetSelectedChannel}
                      platforms={platforms}
                      platform={currentPlatform}
                      setPlatform={localSetPlatform}
                      categories={categories}
                      selectedCategory={selectedCategory}
                      setSelectedCategory={localSetSelectedCategory}
                      osaBrands={osaBrands}
                      selectedOsaBrand={currentBrand}
                      setSelectedOsaBrand={localSetSelectedOsaBrand}
                      isMarketShare={false}
                      timeStart={timeStart}
                      timeEnd={timeEnd}
                      datesFetched={datesFetched}
                    />
                  )}

                  {/* AVAILABILITY ANALYSIS FILTER MODAL */}
                  {title === "Availability Analysis" && (
                    <AvailabilityFilterModal
                      open={availFilterModalOpen}
                      onClose={() => setAvailFilterModalOpen(false)}
                      channels={channels}
                      selectedChannel={currentChannel}
                      setSelectedChannel={localSetSelectedChannel}
                      platforms={platforms}
                      platform={currentPlatform}
                      setPlatform={localSetPlatform}
                      categories={categories}
                      selectedCategory={selectedCategory}
                      setSelectedCategory={setSelectedCategory}
                      subCategories={availSubCategories}
                      selectedSubCategory={selectedAvailSubCategory}
                      setSelectedSubCategory={setSelectedAvailSubCategory}
                      locations={locations}
                      selectedLocation={selectedLocation}
                      setSelectedLocation={setSelectedLocation}
                      brands={brands}
                      selectedBrand={selectedBrand}
                      setSelectedBrand={setSelectedBrand}
                      subBrands={subBrands}
                      selectedSubBrand={selectedSubBrand}
                      setSelectedSubBrand={setSelectedSubBrand}
                      msls={msls}
                      selectedMsl={selectedMsl}
                      setSelectedMsl={setSelectedMsl}
                      sapCodes={sapCodes}
                      selectedSapCode={selectedSapCode}
                      setSelectedSapCode={setSelectedSapCode}
                      productTypes={productTypes}
                      selectedProductType={selectedProductType}
                      setSelectedProductType={setSelectedProductType}
                      hideChannel={true}
                      timeStart={timeStart}
                      timeEnd={timeEnd}
                      datesFetched={datesFetched}
                    />
                  )}

                  {/* VISIBILITY ANALYSIS FILTER MODAL */}
                  {title === "Visibility Analysis" && (
                    <VisibilityFilterModal
                      open={visibilityFilterModalOpen}
                      onClose={() => setVisibilityFilterModalOpen(false)}
                      selectedChannel={currentChannel}
                      timeStart={timeStart}
                      timeEnd={timeEnd}
                      datesFetched={datesFetched}
                      platforms={platforms}
                      platform={currentPlatform}
                      setPlatform={localSetPlatform}
                      categories={visibilityCategories}
                      selectedCategory={selectedCategory}
                      setSelectedCategory={setSelectedCategory}
                      brands={brands}
                      selectedBrand={selectedBrand}
                      setSelectedBrand={setSelectedBrand}
                      locations={locations}
                      selectedLocation={selectedLocation}
                      setSelectedLocation={setSelectedLocation}
                      keywordTypes={keywordTypes}
                      selectedKeywordType={selectedKeywordType}
                      setSelectedKeywordType={setSelectedKeywordType}
                      keywords={keywords}
                      selectedKeyword={selectedKeyword}
                      setSelectedKeyword={setSelectedKeyword}
                      selectedRank={selectedRank}
                      setSelectedRank={setSelectedRank}
                    />
                  )}

                  {/* PRICING ANALYSIS FILTER MODAL */}
                  {title === "Pricing Analysis" && (
                    <PricingFilterModal
                      open={pricingFilterModalOpen}
                      onClose={() => setPricingFilterModalOpen(false)}
                      channels={channels}
                      selectedChannel={currentChannel}
                      setSelectedChannel={localSetSelectedChannel}
                      platforms={platforms}
                      platform={currentPlatform}
                      setPlatform={localSetPlatform}
                      categories={categories}
                      selectedCategory={selectedCategory}
                      setSelectedCategory={setSelectedCategory}
                      subCategories={pricingSubCategories}
                      selectedSubCategory={selectedAvailSubCategory}
                      setSelectedSubCategory={setSelectedAvailSubCategory}
                      brands={brands}
                      selectedBrand={selectedBrand}
                      setSelectedBrand={setSelectedBrand}
                      subBrands={subBrands}
                      selectedSubBrand={selectedSubBrand}
                      setSelectedSubBrand={setSelectedSubBrand}
                      locations={locations}
                      selectedLocation={selectedLocation}
                      setSelectedLocation={setSelectedLocation}
                      msls={msls}
                      selectedMsl={selectedMsl}
                      setSelectedMsl={setSelectedMsl}
                      sapCodes={sapCodes}
                      selectedSapCode={selectedSapCode}
                      setSelectedSapCode={setSelectedSapCode}
                      productTypes={productTypes}
                      selectedProductType={selectedProductType}
                      setSelectedProductType={setSelectedProductType}
                      hideChannel={false}
                      timeStart={timeStart}
                      timeEnd={timeEnd}
                      datesFetched={datesFetched}
                    />
                  )}

                  {/* PERFORMANCE MARKETING FILTER MODAL */}
                  {title === "Performance Marketing" && (
                    <PerformanceFilterModal
                      open={performanceFilterModalOpen}
                      onClose={() => setPerformanceFilterModalOpen(false)}
                      channels={channels}
                      selectedChannel={currentChannel}
                      setSelectedChannel={localSetSelectedChannel}
                      platforms={platforms}
                      platform={currentPlatform}
                      setPlatform={localSetPlatform}
                      categories={categories}
                      selectedCategory={selectedCategory}
                      setSelectedCategory={setSelectedCategory}
                      brands={brands}
                      selectedBrand={selectedBrand}
                      setSelectedBrand={setSelectedBrand}
                      locations={locations}
                      selectedLocation={selectedLocation}
                      setSelectedLocation={setSelectedLocation}
                      hideChannel={true}
                      timeStart={timeStart}
                      timeEnd={timeEnd}
                      datesFetched={datesFetched}
                    />
                  )}

                  {/* CONTENT ANALYSIS FILTER MODAL */}
                  {title === "Content Analysis" && (
                    <ContentFilterModal
                      open={contentFilterModalOpen}
                      onClose={() => setContentFilterModalOpen(false)}
                      channels={channels}
                      selectedChannel={currentChannel}
                      setSelectedChannel={localSetSelectedChannel}
                      platforms={platforms}
                      platform={currentPlatform}
                      setPlatform={localSetPlatform}
                      categories={categories}
                      selectedCategory={selectedCategory}
                      setSelectedCategory={setSelectedCategory}
                      brands={brands}
                      selectedBrand={selectedBrand}
                      setSelectedBrand={setSelectedBrand}
                      locations={locations}
                      selectedLocation={selectedLocation}
                      setSelectedLocation={setSelectedLocation}
                      hideChannel={true}
                      timeStart={timeStart}
                      timeEnd={timeEnd}
                      datesFetched={datesFetched}
                    />
                  )}

                  {/* INVENTORY ANALYSIS FILTER MODAL */}
                  {title === "Inventory Analysis" && (
                    <InventoryFilterModal
                      open={inventoryFilterModalOpen}
                      onClose={() => setInventoryFilterModalOpen(false)}
                      channels={channels}
                      selectedChannel={currentChannel}
                      setSelectedChannel={localSetSelectedChannel}
                      platforms={platforms}
                      platform={currentPlatform}
                      setPlatform={localSetPlatform}
                      categories={categories}
                      selectedCategory={selectedCategory}
                      setSelectedCategory={setSelectedCategory}
                      brands={brands}
                      selectedBrand={selectedBrand}
                      setSelectedBrand={setSelectedBrand}
                      locations={locations}
                      selectedLocation={selectedLocation}
                      setSelectedLocation={setSelectedLocation}
                      msls={msls}
                      selectedMsl={selectedMsl}
                      setSelectedMsl={setSelectedMsl}
                      productTypes={productTypes}
                      selectedProductType={selectedProductType}
                      setSelectedProductType={setSelectedProductType}
                      hideChannel={true}
                      timeStart={timeStart}
                      timeEnd={timeEnd}
                      datesFetched={datesFetched}
                    />
                  )}

                  {/* PRIORITY ACTION FILTER MODAL */}
                  {title === "Priority Action" && (
                    <PriorityActionFilterModal
                      open={priorityActionFilterModalOpen}
                      onClose={() => setPriorityActionFilterModalOpen(false)}
                      paPriority={paPriority}
                      setPaPriority={setPaPriority}
                      paStatus={paStatus}
                      setPaStatus={setPaStatus}
                      paPlatform={paPlatform}
                      setPaPlatform={setPaPlatform}
                      paBrand={paBrand}
                      setPaBrand={setPaBrand}
                      paCity={paCity}
                      setPaCity={setPaCity}
                      paFilters={paFilters}
                    />
                  )}
                </>
              ) : title === "Cross Platform Pricing" || location.pathname.includes("cross-platform-pricing") || title === "MOP Analysis" || location.pathname.includes("mop-analysis") || title === "Report Studio" ? null : (
                /* ============ OTHER PAGES: ORIGINAL DROPDOWNS ============ */
                <>
                  {/* CHANNEL SELECTION */}
                  <CustomHeaderDropdown
                    label="CHANNEL"
                    options={channels}
                    value={currentChannel}
                    onChange={(newValue) => localSetSelectedChannel(newValue)}
                    width={{ xs: "calc(50% - 6px)", sm: 130 }}
                    multiSelect={true}
                  />


                  {/* CATEGORY SELECTION */}
                  <CustomHeaderDropdown
                    label="CATEGORY"
                    options={location.pathname.includes("visibility") ? visibilityCategories : categories}
                    value={selectedCategory}
                    onChange={(newValue) => setSelectedCategory(newValue)}
                    width={{ xs: "calc(50% - 6px)", sm: 115 }}
                    multiSelect={true}
                  />

                  {title !== "Business Overview" &&
                    !location.pathname.includes("market-share") &&
                    !location.pathname.includes("content-score") && (
                      <CustomHeaderDropdown
                        label="LOCATION"
                        options={locations}
                        value={selectedLocation}
                        onChange={(newValue) => setSelectedLocation(newValue)}
                        width={{ xs: "calc(50% - 6px)", sm: 115 }}
                        multiSelect={true}
                      />
                    )}

                  {location.pathname.includes("visibility") && (
                    <CustomHeaderDropdown
                      label="KEYWORD TYPE"
                      options={keywordTypes}
                      value={selectedKeywordType}
                      onChange={setSelectedKeywordType}
                      width={{ xs: "calc(100%)", sm: 140 }}
                      multiSelect={true}
                    />
                  )}

                  {location.pathname.includes("visibility") && (
                    <CustomHeaderDropdown
                      label="KEYWORD"
                      options={keywords}
                      value={selectedKeyword}
                      onChange={setSelectedKeyword}
                      width={{ xs: "calc(100%)", sm: 130 }}
                      multiSelect={true}
                    />
                  )}
                </>
              )}

              {/* TIME PERIOD & COMPARE WITH INTEGRATED */}
              <Box sx={{ width: { xs: "100%", sm: 200 }, flexShrink: 0 }}>
                <Typography
                  sx={{
                    fontSize: "0.65rem",
                    fontWeight: 600,
                    mb: 0.4,
                    opacity: 0.8,
                    textTransform: "uppercase",
                    letterSpacing: '0.05em',
                    fontFamily: 'Roboto, sans-serif',
                    color: '#64748b',
                    lineHeight: 1.2,
                  }}
                >
                  TIME PERIOD
                </Typography>
                {!datesFetched ? (
                  <Skeleton
                    variant="rounded"
                    width="100%"
                    height={36}
                    sx={{
                      borderRadius: "10px",
                      bgcolor: "rgba(0,0,0,0.05)"
                    }}
                  />
                ) : (
                  <DateRangeComparePicker
                    popoverAlign="right"
                    timeStart={timeStart}
                    timeEnd={timeEnd}
                    compareStart={compareStart}
                    compareEnd={compareEnd}
                    maxDate={maxDate}
                    minDate={minDate}
                    onApply={(start, end, cStart, cEnd, compareOn, label) => {
                      setTimeStart(start);
                      setTimeEnd(end);
                      setUserSetDate(true);

                      // Format label for KPI cards
                      let formattedLabel = "VS PREV. PERIOD";
                      if (label) {
                        const up = label.toUpperCase();
                        if (up === "TODAY") formattedLabel = "VS YESTERDAY";
                        else if (up === "YESTERDAY") formattedLabel = "VS DAY BEFORE";
                        else if (up === "THIS MONTH") formattedLabel = "VS PREV. MONTH";
                        else if (up.includes("LAST")) formattedLabel = up.replace("LAST", "VS PREV.");
                        else formattedLabel = `VS ${up}`;
                      }
                      setComparisonLabel(formattedLabel);

                      if (compareOn) {
                        setCompareStart(cStart);
                        setCompareEnd(cEnd);
                      } else {
                        setCompareStart(null);
                        setCompareEnd(null);
                      }
                    }}
                  />
                )}
              </Box>
            </Box>
          )}
        </AnimatePresence>
      </Box>

      {/* ---------------- SECOND ROW ---------------- */}
      <AnimatePresence>
        {!hideFilters && isExpanded && location.pathname !== "/scheduled-reports" && location.pathname !== "/download-report" && (
          <Box
            component={motion.div}
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: "auto" }}
            exit={{ opacity: 0, height: 0 }}
            sx={{
              display: "flex",
              gap: 2,
              justifyContent: "flex-end",
              flexWrap: "wrap",
              mt: 2,
              alignItems: "center",
              overflow: "visible",
            }}
          >
            {/* DATE INFO
            <Button
              variant="outlined"
              sx={{
                borderColor: "#d1d5db",
                textTransform: "none",
                fontSize: "0.75rem",
              }}
            >
              Data till {timeEnd.format("DD MMM YY")}
            </Button> */}

            {/* PRICE MODE SWITCH */}
            {/* <Box sx={{ display: "flex", gap: 1 }}>
              {["MRP", "SP"].map((label) => (
                <Button
                  key={label}
                  variant={priceMode === label ? "contained" : "outlined"}
                  onClick={() => setPriceMode(label)}
                  sx={{
                    textTransform: "none",
                    fontSize: "0.75rem",
                    background:
                      priceMode === label ? "#059669" : "transparent",
                    borderColor: "#d1d5db",
                  }}
                >
                  {label}
                </Button>
              ))}
            </Box> */}
          </Box>
        )}
      </AnimatePresence>

      {/* 🌗 THEME TOGGLE */}
      {/* 🌗 THEME TOGGLE REMOVED - Static Light Mode Enforced */}
    </Box>
  );
};

export default Header;
