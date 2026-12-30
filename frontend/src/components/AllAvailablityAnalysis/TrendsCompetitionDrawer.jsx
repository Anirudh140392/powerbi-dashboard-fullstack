// TrendsCompetitionDrawer.jsx
import React, {
  useState,
  useMemo,
  useEffect,
  useRef,
  useLayoutEffect,
  useCallback,
} from "react";
import ReactDOM from "react-dom";
import {
  Box,
  Typography,
  IconButton,
  Button,
  Chip,
  ToggleButtonGroup,
  ToggleButton,
  TextField,
  InputAdornment,
  Paper,
  Tabs,
  Tab,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Select,
  MenuItem,
  Popover,
  List,
  ListItem,
  ListItemText,
  ListItemIcon,
  Checkbox,
  Drawer as MuiDrawer,
} from "@mui/material";
import { ChevronDown, X, Search, Plus, Filter, BarChart3, SlidersHorizontal, Download, Layers } from "lucide-react";
import * as XLSX from "xlsx";
import dayjs from "dayjs";
import ReactECharts from "echarts-for-react";
import AddSkuDrawer, { SKU_DATA } from "./AddSkuDrawer";
import KpiTrendShowcase from "./KpiTrendShowcase";
import PlatformOverviewKpiShowcase from "../ControlTower/WatchTower/PlatformOverviewKpiShowcase";
import { AvailabilityCompetitionKpiShowcase } from "./AvailabilityCompetitionKpiShowcase";
import CrossPlatformMatrixModal, { PRICING_KPI_COLUMNS, VISIBILITY_KPI_COLUMNS, DEFAULT_KPI_COLUMNS } from "../ControlTower/WatchTower/CrossPlatformMatrixModal";
import axiosInstance from "../../api/axiosInstance";
import ErrorRetryOverlay from "../CommonLayout/ErrorRetryOverlay";
import { FilterContext } from "../../utils/FilterContext";
import { isPrestigeAccount, isPrestigeHiddenKpi, isPidiliteAccount, formatCurrencyInLacs } from "../../utils/tenantConfig";

/**
 * ---------------------------------------------------------------------------
 * MULTI-SELECT FILTER HELPERS
 * Normalize array / comma-separated / single values into a consistent string.
 * The backend's normalizeFilterArray already handles comma-separated strings.
 * ---------------------------------------------------------------------------
 */
const normalizeToString = (value) => {
  if (!value) return 'All';
  if (Array.isArray(value)) {
    const filtered = value.filter(v => v && v !== 'All');
    return filtered.length > 0 ? filtered.join(',') : 'All';
  }
  if (typeof value === 'string') return value;
  return 'All';
};

const toApiParam = (value) => {
  if (!value || value === 'All') return undefined;
  if (value === 'None') return '__NONE__';
  return value;
};

import CustomHeaderDropdown from "../CommonLayout/CustomHeaderDropdown";

/** Check if a filter value represents "active" (not All) */
const isFilterActive = (value) => {
  if (!value || value === 'All') return false;
  return true;
};

/** Get display text for a filter value (comma-separated → array for display) */
const getFilterDisplayValues = (value) => {
  if (!value || value === 'All') return ['All'];
  if (typeof value === 'string' && value.includes(',')) {
    return value.split(',').map(s => s.trim()).filter(Boolean);
  }
  return [value];
};

// Returns [] for 'All' / empty so CustomHeaderDropdown shows "nothing selected"
// and clicking adds items rather than removing from the full set.
const getArrayValue = (val) => {
  if (!val || val === 'All') return [];
  if (Array.isArray(val)) return val.filter(v => v && v !== 'All');
  if (typeof val === 'string') {
    return val.split(',').map(s => s.trim()).filter(Boolean);
  }
  return [];
};

// Convert an array from CustomHeaderDropdown back to comma-separated string for drawerFilters.
// Empty array → 'All'.
const arrayToFilter = (v) => {
  if (!v || v === 'All') return 'All';
  if (Array.isArray(v)) {
    const clean = v.filter(x => x && x !== 'All');
    return clean.length > 0 ? clean.join(',') : 'All';
  }
  return v || 'All';
};

/**
 * Parse month string (e.g. "Sep 2026", "September 2026", "2026-09", "Sep 26")
 * into start and end dates of that month in YYYY-MM-DD format.
 */
const parseMonthToDates = (monthStr) => {
  if (!monthStr || monthStr === "All") return null;
  const str = String(monthStr).trim();

  // Try direct dayjs
  let d = dayjs(str);
  if (d.isValid()) {
    return {
      start: d.startOf('month').format('YYYY-MM-DD'),
      end: d.endOf('month').format('YYYY-MM-DD')
    };
  }

  // Try JavaScript Date parser
  const nativeDate = new Date(str);
  if (!isNaN(nativeDate.getTime())) {
    d = dayjs(nativeDate);
    if (d.isValid()) {
      return {
        start: d.startOf('month').format('YYYY-MM-DD'),
        end: d.endOf('month').format('YYYY-MM-DD')
      };
    }
  }

  // Try "MMM YY" or "MMM YYYY" or "MMMM YY" etc.
  const parts = str.split(/[\s-]+/);
  if (parts.length === 2) {
    let [m, y] = parts;
    if (y.length === 2) y = "20" + y;
    const constructed = `${m} 1, ${y}`;
    const cd = new Date(constructed);
    if (!isNaN(cd.getTime())) {
      d = dayjs(cd);
      if (d.isValid()) {
        return {
          start: d.startOf('month').format('YYYY-MM-DD'),
          end: d.endOf('month').format('YYYY-MM-DD')
        };
      }
    }
  }

  return null;
};

/**
 * ---------------------------------------------------------------------------
 * DRAWER MULTI-SELECT DROPDOWN (MUI Native)
 * Uses standard MUI Select with multiple={true}.
 * ---------------------------------------------------------------------------
 */
const DrawerMultiSelect = ({ title, value, options, onChange }) => {
  const [searchQuery, setSearchQuery] = useState('');

  const selectedValues = useMemo(() => {
    if (!value || value === 'All' || (typeof value === 'string' && value.toLowerCase() === 'all')) return [];
    let vals = [];
    if (typeof value === 'string') vals = value.split(',').map(v => v.trim()).filter(Boolean);
    else if (Array.isArray(value)) vals = value.filter(Boolean);

    // MUI Select uses strict equality. If the parent passes 'blinkit' but the option is 'Blinkit',
    // MUI Select won't recognize it, and will discard it when a new option is clicked.
    // So we MUST normalize the casing to match the options.
    return vals.map(v => {
      const match = options.find(o => String(o).toLowerCase() === v.toLowerCase());
      return match || v;
    });
  }, [value, options]);

  const filteredOptions = useMemo(() => {
    if (!searchQuery.trim()) return options;
    return options.filter(opt => String(opt).toLowerCase().includes(searchQuery.toLowerCase().trim()));
  }, [options, searchQuery]);

  const handleChange = (event) => {
    const val = event.target.value; // Array of selected strings
    const cleanVals = Array.isArray(val) ? val.filter(v => v !== '__SEARCH_INPUT__') : [];
    if (cleanVals.length === 0) {
      onChange('All');
    } else {
      onChange(cleanVals.join(','));
    }
  };

  const isActive = selectedValues.length > 0;
  const displayText = selectedValues.length === 0 ? title
    : selectedValues.length === 1 ? selectedValues[0]
      : selectedValues.length === 2 ? selectedValues.join(', ')
        : `${selectedValues.length} Selected`;

  return (
    <Select
      multiple
      displayEmpty
      value={selectedValues}
      onChange={handleChange}
      onClose={() => setSearchQuery('')}
      renderValue={() => (
        <Box display="flex" alignItems="center" gap={0.5}>
          {isActive ? (
            <>
              <span style={{ color: '#1D4ED8' }}>{displayText}</span>
              <Box
                component="span"
                onMouseDown={(e) => { e.stopPropagation(); }}
                onClick={(e) => { e.stopPropagation(); onChange('All'); }}
                sx={{ display: 'flex', alignItems: 'center', ml: 0.5, color: '#94A3B8', '&:hover': { color: '#ef4444' } }}
              >
                <X size={14} />
              </Box>
            </>
          ) : (
            <Typography sx={{ color: '#64748B', fontSize: '13px', fontWeight: 500 }}>
              {title}
            </Typography>
          )}
        </Box>
      )}
      IconComponent={(props) => (
        <Box {...props} sx={{ display: 'flex', alignItems: 'center', color: isActive ? "#1D4ED8" : "#94A3B8", pr: 1, pointerEvents: 'none' }}>
          <ChevronDown size={14} />
        </Box>
      )}
      MenuProps={{
        disableScrollLock: true,
        PaperProps: {
          sx: {
            mt: 0.5,
            borderRadius: '12px',
            boxShadow: '0 8px 30px rgba(0,0,0,0.15)',
            border: '1px solid #E2E8F0',
            maxHeight: 360,
          }
        }
      }}
      sx={{
        borderRadius: '999px',
        border: '1px solid',
        borderColor: isActive ? '#3B82F6' : '#E2E8F0',
        backgroundColor: isActive ? '#EFF6FF' : 'white',
        '& .MuiSelect-select': {
          px: 1.5, py: 0.5, minHeight: '32px !important',
          display: 'flex', alignItems: 'center',
          fontSize: '13px', fontWeight: 600,
          paddingRight: '32px !important', // space for Chevron
        },
        '& fieldset': { display: 'none' }, // hide default outlined border
        '&:hover': { backgroundColor: '#F8FAFC', borderColor: isActive ? '#3B82F6' : '#CBD5E1' }
      }}
    >
      <Box
        sx={{
          p: 1,
          position: 'sticky',
          top: 0,
          bgcolor: 'background.paper',
          zIndex: 10,
          borderBottom: '1px solid #E2E8F0'
        }}
        onKeyDown={(e) => e.stopPropagation()}
      >
        <TextField
          size="small"
          placeholder={`Search ${title}...`}
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          fullWidth
          autoFocus
          InputProps={{
            startAdornment: (
              <InputAdornment position="start">
                <Search size={14} color="#94A3B8" />
              </InputAdornment>
            ),
            endAdornment: searchQuery ? (
              <InputAdornment position="end">
                <IconButton size="small" onClick={(e) => { e.stopPropagation(); setSearchQuery(''); }}>
                  <X size={12} color="#94A3B8" />
                </IconButton>
              </InputAdornment>
            ) : null,
            sx: { fontSize: '12px', height: '32px', borderRadius: '8px' }
          }}
        />
      </Box>

      {filteredOptions.length === 0 ? (
        <MenuItem disabled sx={{ fontSize: '13px', py: 1.5, fontStyle: 'italic', justifyContent: 'center' }}>
          No {title.toLowerCase()} found
        </MenuItem>
      ) : (
        filteredOptions.map((opt) => (
          <MenuItem key={opt} value={opt} sx={{ fontSize: '13px', py: 1 }}>
            <Checkbox
              checked={selectedValues.includes(opt)}
              size="small"
              sx={{ p: 0, mr: 1.5 }}
            />
            <ListItemText primary={opt} primaryTypographyProps={{ fontSize: '13px', fontWeight: selectedValues.includes(opt) ? 600 : 400 }} />
          </MenuItem>
        ))
      )}
    </Select>
  );
};

// Keep FilterDropdown alias for any legacy usage
const FilterDropdown = DrawerMultiSelect;


/**
 * ---------------------------------------------------------------------------
 * JSON DATA (mocked but realistic, drives the whole UI)
 * ---------------------------------------------------------------------------
 */

// brand colors for SKU pills
const BRAND_COLORS = {
  Colgate: "#EF4444",
  Sensodyne: "#8B5CF6",
  Dabur: "#22C55E",
  Pepsodent: "#0EA5E9",
  Closeup: "#F97316",
};

// base compare-SKU X axis + base trend (we'll offset per SKU)
const COMPARE_X = [
  "01 Sep",
  "02 Sep",
  "03 Sep",
  "04 Sep",
  "05 Sep",
  "06 Sep",
  "07 Sep",
  "08 Sep",
  "09 Sep",
  "10 Sep",
];

const BASE_COMPARE_TRENDS = {
  Osa: [100, 100, 100, 99, 99, 98, 98, 97, 97, 96],
  Doi: [80, 81, 79, 80, 79, 78, 78, 77, 76, 77],
  Fillrate: [92, 92, 91, 91, 90, 90, 89, 89, 88, 88],
  Assortment: [55, 55, 54, 54, 53, 53, 52, 52, 51, 51],
  Listing: [85, 86, 84, 85, 83, 84, 82, 83, 81, 82],
};

function makeSkuTrend(osaOffset, doiOffset, fillOffset, assOffset, listingOffset = 0) {
  return {
    Osa: BASE_COMPARE_TRENDS.Osa.map((v) => v + osaOffset),
    Doi: BASE_COMPARE_TRENDS.Doi.map((v) => v + doiOffset),
    Fillrate: BASE_COMPARE_TRENDS.Fillrate.map((v) => v + fillOffset),
    Assortment: BASE_COMPARE_TRENDS.Assortment.map((v) => v + assOffset),
    Listing: BASE_COMPARE_TRENDS.Listing.map((v) => v + listingOffset),
  };
}

// const DASHBOARD_DATA = {
//   trends: {
//     context: {
//       level: "MRP",
//       audience: "Platform",
//     },

//     rangeOptions: ["Custom", "1M", "3M", "6M", "1Y"],
//     defaultRange: "1M",

//     timeSteps: ["Daily", "Weekly", "Monthly"],
//     defaultTimeStep: "Daily",

//     metrics: [
//       {
//         id: "Osa",
//         label: "Osa",
//         color: "#F97316",
//         axis: "left",
//         default: true,
//       },
//       {
//         id: "Doi",
//         label: "Doi",
//         color: "#7C3AED",
//         axis: "right",
//         default: true,
//       },
//       {
//         id: "Fillrate",
//         label: "Fillrate",
//         color: "#6366F1",
//         axis: "left",
//         default: false,
//       },
//       {
//         id: "Assortment",
//         label: "Assortment",
//         color: "#22C55E",
//         axis: "left",
//         default: false,
//       },
//     ],

//     points: [
//       { date: "06 Sep'25", Osa: 57, Doi: 41, Fillrate: 72, Assortment: 65 },
//       { date: "07 Sep'25", Osa: 54, Doi: 42, Fillrate: 70, Assortment: 66 },
//       { date: "08 Sep'25", Osa: 53, Doi: 40, Fillrate: 69, Assortment: 64 },
//       { date: "09 Sep'25", Osa: 53, Doi: 39, Fillrate: 68, Assortment: 63 },
//       { date: "10 Sep'25", Osa: 52, Doi: 37, Fillrate: 66, Assortment: 62 },
//       { date: "11 Sep'25", Osa: 52, Doi: 36, Fillrate: 67, Assortment: 62 },
//       { date: "12 Sep'25", Osa: 52, Doi: 35, Fillrate: 68, Assortment: 61 },
//       { date: "13 Sep'25", Osa: 52, Doi: 34, Fillrate: 69, Assortment: 60 },
//       { date: "14 Sep'25", Osa: 52, Doi: 33, Fillrate: 70, Assortment: 60 },
//       { date: "15 Sep'25", Osa: 52, Doi: 32, Fillrate: 70, Assortment: 59 },
//       { date: "16 Sep'25", Osa: 52, Doi: 32, Fillrate: 69, Assortment: 59 },
//       { date: "17 Sep'25", Osa: 51, Doi: 31, Fillrate: 68, Assortment: 58 },
//       { date: "18 Sep'25", Osa: 51, Doi: 31, Fillrate: 67, Assortment: 58 },
//       { date: "19 Sep'25", Osa: 51, Doi: 32, Fillrate: 66, Assortment: 57 },
//       { date: "20 Sep'25", Osa: 56, Doi: 50, Fillrate: 75, Assortment: 68 },
//       { date: "21 Sep'25", Osa: 50, Doi: 34, Fillrate: 67, Assortment: 55 },
//       { date: "22 Sep'25", Osa: 49, Doi: 33, Fillrate: 66, Assortment: 54 },
//       { date: "23 Sep'25", Osa: 48, Doi: 32, Fillrate: 65, Assortment: 54 },
//       { date: "24 Sep'25", Osa: 47, Doi: 31, Fillrate: 64, Assortment: 53 },
//       { date: "25 Sep'25", Osa: 46, Doi: 30, Fillrate: 63, Assortment: 52 },
//       { date: "26 Sep'25", Osa: 45, Doi: 30, Fillrate: 62, Assortment: 52 },
//       { date: "27 Sep'25", Osa: 44, Doi: 31, Fillrate: 63, Assortment: 51 },
//       { date: "28 Sep'25", Osa: 44, Doi: 31, Fillrate: 62, Assortment: 51 },
//       { date: "29 Sep'25", Osa: 43, Doi: 32, Fillrate: 61, Assortment: 50 },
//       { date: "30 Sep'25", Osa: 43, Doi: 34, Fillrate: 60, Assortment: 49 },
//       { date: "01 Oct'25", Osa: 44, Doi: 36, Fillrate: 61, Assortment: 50 },
//       { date: "02 Oct'25", Osa: 45, Doi: 37, Fillrate: 62, Assortment: 51 },
//       { date: "03 Oct'25", Osa: 46, Doi: 39, Fillrate: 63, Assortment: 52 },
//       { date: "04 Oct'25", Osa: 46, Doi: 40, Fillrate: 65, Assortment: 53 },
//     ],
//   },

//   // compare SKUs with per-SKU trend
//   compareSkus: {
//     context: {
//       level: "MRP",
//     },
//     rangeOptions: ["Custom", "1M", "3M", "6M", "1Y"],
//     defaultRange: "1M",
//     timeSteps: ["Daily", "Weekly", "Monthly"],
//     defaultTimeStep: "Daily",

//     metrics: [
//       { id: "Osa", label: "Osa", color: "#F97316", default: true },
//       { id: "Doi", label: "Doi", color: "#7C3AED", default: true },
//       { id: "Fillrate", label: "Fillrate", color: "#6366F1", default: false },
//       {
//         id: "Assortment",
//         label: "Assortment",
//         color: "#22C55E",
//         default: false,
//       },
//     ],

//     x: COMPARE_X,

//     // keyed by SKU_DATA IDs (1..8)
//     trendsBySku: {
//       1: makeSkuTrend(0, 0, 0, 0),
//       2: makeSkuTrend(-2, -1, -1, 0),
//       3: makeSkuTrend(-3, -2, -2, -1),
//       4: makeSkuTrend(-4, -3, -3, -1),
//       5: makeSkuTrend(+2, +3, +2, +2),
//       6: makeSkuTrend(+1, +2, +1, +1),
//       7: makeSkuTrend(-1, -2, -1, -1),
//       8: makeSkuTrend(+3, +1, +2, +1),
//     },
//   },

//   competition: {
//     context: {
//       level: "MRP",
//       region: "All × Chennai",
//     },

//     tabs: ["Brands", "SKUs"],

//     periodToggle: {
//       primary: "MTD",
//       compare: "Previous Month",
//     },

//     columns: [
//       { id: "brand", label: "Brand", type: "text" },
//       { id: "Osa", label: "Osa", type: "metric" },
//       { id: "Doi", label: "Doi", type: "metric" },
//       { id: "Fillrate", label: "Fillrate", type: "metric" },
//       { id: "Assortment", label: "Assortment", type: "metric" },
//     ],

//     brands: [
//       {
//         brand: "Colgate",
//         Osa: { value: 32.9, delta: -4.5 },
//         Doi: { value: 74.6, delta: -16.3 },
//         Fillrate: { value: 20.0, delta: -8.5 },
//         Assortment: { value: 18.8, delta: 0.4 },
//       },
//       {
//         brand: "Sensodyne",
//         Osa: { value: 19.6, delta: 2.2 },
//         Doi: { value: 94.2, delta: 3.9 },
//         Fillrate: { value: 19.3, delta: 2.7 },
//         Assortment: { value: 18.5, delta: -3.1 },
//       },
//       {
//         brand: "Oral-B",
//         Osa: { value: 11.7, delta: -0.9 },
//         Doi: { value: 86.7, delta: -4.2 },
//         Fillrate: { value: 16.2, delta: -2.9 },
//         Assortment: { value: 20.8, delta: -5.6 },
//       },
//       {
//         brand: "Dabur",
//         Osa: { value: 8.6, delta: 0.2 },
//         Doi: { value: 90.6, delta: -1.2 },
//         Fillrate: { value: 7.2, delta: 0.3 },
//         Assortment: { value: 7.4, delta: 2.9 },
//       },
//     ],

//     skus: [
//       {
//         brand: "Colgate Strong Teeth 100g",
//         Osa: { value: 8.2, delta: -1.0 },
//         Doi: { value: 76.1, delta: -8.0 },
//         Fillrate: { value: 4.5, delta: -0.9 },
//         Assortment: { value: 3.2, delta: 0.2 },
//       },
//       {
//         brand: "Sensodyne Rapid Relief 40g",
//         Osa: { value: 4.4, delta: 0.7 },
//         Doi: { value: 95.0, delta: 2.0 },
//         Fillrate: { value: 5.1, delta: 1.3 },
//         Assortment: { value: 4.9, delta: -0.5 },
//       },
//     ],
//   },
// };

/**
 * ---------------------------------------------------------------------------
 * HELPERS
 * ---------------------------------------------------------------------------
 */

const MONTH_MAP = {
  Jan: 0,
  Feb: 1,
  Mar: 2,
  Apr: 3,
  May: 4,
  Jun: 5,
  Jul: 6,
  Aug: 7,
  Sep: 8,
  Oct: 9,
  Nov: 10,
  Dec: 11,
};

const RANGE_TO_DAYS = {
  "1M": 30,
  "3M": 90,
  "6M": 180,
  "1Y": 365,
};

const parseTrendDate = (label) => {
  try {
    const [dayStr, monthYear] = label.split(" ");
    const day = parseInt(dayStr, 10);
    const [monthStr, yearStr] = monthYear.split("'");
    const month = MONTH_MAP[monthStr];
    const year = 2000 + parseInt(yearStr, 10);
    return new Date(year, month, day);
  } catch {
    return new Date();
  }
};

const PillToggleGroup = ({ value, onChange, options }) => (
  <ToggleButtonGroup
    exclusive
    value={value}
    onChange={(_, val) => val && onChange(val)}
    sx={{
      backgroundColor: "#F3F4F6",
      borderRadius: "999px",
      p: "2px",
      "& .MuiToggleButton-root": {
        textTransform: "none",
        border: "none",
        px: 2.5,
        py: 0.5,
        borderRadius: "999px",
        "&.Mui-selected": {
          backgroundColor: "#ffffff",
          boxShadow: "0 1px 3px rgba(15,23,42,0.15)",
        },
      },
    }}
  >
    {options.map((opt) => (
      <ToggleButton key={opt} value={opt}>
        <Typography variant="body2">{opt}</Typography>
      </ToggleButton>
    ))}
  </ToggleButtonGroup>
);

const MetricChip = ({ label, color, active, onClick, isNA }) => {
  return (
    <Box
      onClick={isNA ? undefined : onClick}
      sx={{
        display: "flex",
        alignItems: "center",
        gap: 0.8,
        px: 2,
        py: 0.8,
        borderRadius: "999px",
        cursor: isNA ? "not-allowed" : "pointer",
        border: `1px solid ${isNA ? "#E5E7EB" : active ? color : "#E2E8F0"}`,
        backgroundColor: isNA ? "#F8FAFC" : active ? color : "white",
        color: isNA ? "#94A3B8" : active ? "white" : "#475569",
        fontSize: "13px",
        fontWeight: 600,
        userSelect: "none",
        transition: "all 0.15s ease",
        opacity: isNA ? 0.7 : 1,
        whiteSpace: "nowrap",
        "&:hover": {
          backgroundColor: isNA ? "#F8FAFC" : active ? color : "#F8FAFC",
        }
      }}
    >
      {label}
      {isNA && (
        <Box
          component="span"
          sx={{
            ml: 0.5,
            px: 0.8,
            py: 0.1,
            borderRadius: "4px",
            backgroundColor: "#FEF3C7",
            color: "#92400E",
            fontSize: "9px",
            fontWeight: 700,
            letterSpacing: "0.05em",
          }}
        >
          N/A
        </Box>
      )}
    </Box>
  );
};

// Map metric IDs to their data source group for N/A detection
const KPI_SOURCE_MAP = {
  // PDP table KPIs
  Availability: 'pdp', Osa: 'pdp', osa: 'pdp',
  'Promo-My': 'pdp', PromoMyBrand: 'pdp',
  Assortment: 'pdp', Listing: 'pdp',
  Offtakes: 'pdp', offtake: 'pdp', Offtake: 'pdp',
  QuantitySold: 'pdp', Quantity_Sold: 'pdp', quantitySold: 'pdp', Quantity: 'pdp', QtySold: 'pdp',
  // PM table KPIs
  InorganicSales: 'pm', InorgSales: 'pm',
  Conversion: 'pm', Roas: 'pm', ROAS: 'pm',
  BmiSalesRatio: 'pm', Spend: 'pm',
  CPM: 'pm', CPC: 'pm',
  // KW table KPIs
  ShareOfSearch: 'kw', SOS: 'kw', Sos: 'kw',
  // MS table KPIs
  MarketShare: 'ms', CategoryShare: 'ms',
  marketShare: 'ms', categoryShare: 'ms',
  // Pricing-specific KPIs (per-KPI granularity from pricing backend)
  Discount: 'Discount', discount: 'Discount',
  PricePerUnit: 'PPU',
  PPU: 'PPU', ppu: 'PPU',
  PPG: 'PPG', ppg: 'PPG',
  ASP: 'ASP',
  MRP: 'MRP', mrp: 'MRP',
  RPI: 'ASP',  // RPI depends on ASP (selling price) data
};


const SelectedFilterChip = ({ label, value, color = "#3B82F6" }) => {
  const displayVal = useMemo(() => {
    if (!value || value === 'All') return 'All';
    const arr = typeof value === 'string' && value.includes(',')
      ? value.split(',').map(s => s.trim()).filter(Boolean)
      : (Array.isArray(value) ? value : [value]);
    if (arr.length <= 2) return arr.join(', ');
    return `${arr[0]}, ${arr[1]} + ${arr.length - 2}`;
  }, [value]);

  return (
    <Box
      sx={{
        display: "inline-flex",
        alignItems: "center",
        gap: 1,
        px: 1.5,
        py: 0.5,
        borderRadius: "999px",
        border: "1px solid #E2E8F0",
        backgroundColor: "#F8FAFC",
        fontSize: "12px",
        fontWeight: 500,
      }}
    >
      <Typography variant="caption" sx={{ color: "#64748B", fontWeight: 600 }}>
        {label}:
      </Typography>
      <Typography variant="caption" sx={{ color: color, fontWeight: 700 }}>
        {displayVal}
      </Typography>
    </Box>
  );
};

/**
 * ---------------------------------------------------------------------------
 * MAIN COMPONENT
 * ---------------------------------------------------------------------------
 */

export default function TrendsCompetitionDrawer({
  dynamicKey,
  open = true,
  onClose = () => { },
  selectedColumn,
  selectedLevel,
  dimensionType,
  brandOptions,
  initialPlatform,
  defaultView = "Trends",
  initialAudience = "Platform",
  showResellerFilter = true,
  drlSource = 'rk',
}) {
  const isHayatna = useMemo(() => {
    try {
      const u = JSON.parse(sessionStorage.getItem('user'));
      return u?.dbName?.toLowerCase().includes('hayatna');
    } catch {
      return false;
    }
  }, []);
  const currencySymbol = isHayatna ? 'AED' : '₹';

  const [allTrendMeta, allSetTrendMeta] = useState({
    context: {
      audience: initialAudience, // default value
    },
  });

  useLayoutEffect(() => {
    if (open) {
      allSetTrendMeta((prev) => ({
        ...prev,
        context: { ...prev.context, audience: initialAudience },
      }));
      setShowPlatformPills(true);
    }
  }, [open, initialAudience]);

  const { maxDate, platform: globalPlatform, selectedBrand: globalBrand, selectedLocation: globalLocation, selectedCategory: globalCategory, selectedSubCategory, selectedAvailSubCategory, selectedMsl, subBrands, selectedSubBrand, msls: contextMsls } = React.useContext(FilterContext);
  const maxDateStr = useMemo(() => maxDate?.format('YYYY-MM-DD'), [maxDate]);

  const [view, setView] = useState(defaultView);

  const [range, setRange] = useState("1M");
  const [timeStep, setTimeStep] = useState("Daily");
  const [activeMetrics, setActiveMetrics] = useState([]);
  const [compTab, setCompTab] = useState("Brands");
  const [search, setSearch] = useState("");
  const [isMoreFiltersOpen, setIsMoreFiltersOpen] = useState(false);
  const [skuSearchTerm, setSkuSearchTerm] = useState("");
  const [sapPopoverAnchor, setSapPopoverAnchor] = useState(null);
  const [sapSearchTerm, setSapSearchTerm] = useState("");
  const [periodMode, setPeriodMode] = useState("primary");
  const [customStart, setCustomStart] = useState("");
  const [customEnd, setCustomEnd] = useState("");
  const dateFilterParams = useMemo(() => {
    if (range === "Custom") {
      return (customStart && customEnd)
        ? { period: "Custom", startDate: customStart, endDate: customEnd }
        : {};
    }
    return { period: range };
  }, [range, customStart, customEnd]);
  const [isCrossPlatformOpen, setIsCrossPlatformOpen] = useState(false);

  // shared Add SKU drawer + selected SKUs (used by Compare SKUs + Competition)
  const [addSkuOpen, setAddSkuOpen] = useState(false);
  const [selectedPlatform, setSelectedPlatform] = useState(initialPlatform || "");
  const [showPlatformPills, setShowPlatformPills] = useState(true);
  const [showAllPills, setShowAllPills] = useState(false);
  const [selectedCompareSkus, setSelectedCompareSkus] = useState([]);
  const [compareInitialized, setCompareInitialized] = useState(false);


  const [drawerFilters, setDrawerFilters] = useState({
    Platform: "All",
    Format: "All",
    SubCategory: "All",
    Brand: "All",
    SubBrand: "All",
    City: "All",
    SKU: "All",
    SKUWebPid: "All",
    SapCode: "All",
    ResellerName: "All",
    Msl: "All"
  });

  // ===================== DYNAMIC FILTER OPTIONS STATE =====================
  const [filterOptions, setFilterOptions] = useState({
    platforms: [],
    formats: [],
    subCategories: [],
    cities: [],
    brands: [],
    subBrands: [],
    skus: [],
    skuDetails: [],
    msls: [],
    loading: true
  });

  // Dynamic MSL Filter options based on DB values:
  // - If DB has only 1s: show "Top SKUs"
  // - If DB has only 0s (e.g. Emami): show "All SKUs"
  // - If DB has both 0 and 1: show "All SKUs" and "Top SKUs"
  const mslOptions = useMemo(() => {
    const rawMsls = (filterOptions?.msls && filterOptions.msls.length > 0)
      ? filterOptions.msls
      : (contextMsls && contextMsls.length > 0 ? contextMsls : []);

    const hasZero = rawMsls.some(m => String(m).trim() === '0');
    const hasOne = rawMsls.some(m => String(m).trim() === '1');

    if (hasZero && hasOne) {
      return ["All SKUs", "Top SKUs"];
    } else if (hasOne && !hasZero) {
      return ["Top SKUs"];
    } else if (hasZero && !hasOne) {
      return ["All SKUs"];
    }
    return ["All SKUs"];
  }, [filterOptions?.msls, contextMsls]);

  const getMslDisplayValue = (val) => {
    if (!val || val === 'All' || val === 'all' || val === '1,0' || val === '0,1') {
      if (mslOptions.length === 1 && mslOptions[0] === 'Top SKUs') return 'Top SKUs';
      return 'All SKUs';
    }
    if (val === '1') return 'Top SKUs';
    if (val === '0') return 'All SKUs';
    return val;
  };

  const handleMslChange = (v) => {
    if (!v || v === 'All' || v === 'All SKUs') {
      setDrawerFilters(prev => ({ ...prev, Msl: 'All' }));
      return;
    }
    const items = typeof v === 'string' ? v.split(',').map(s => s.trim()) : (Array.isArray(v) ? v : [v]);
    if (items.includes('Top SKUs') && drawerFilters.Msl !== '1') {
      setDrawerFilters(prev => ({ ...prev, Msl: '1' }));
    } else if (items.includes('All SKUs') && drawerFilters.Msl === '1') {
      setDrawerFilters(prev => ({ ...prev, Msl: 'All' }));
    } else if (items.includes('Top SKUs')) {
      setDrawerFilters(prev => ({ ...prev, Msl: '1' }));
    } else {
      setDrawerFilters(prev => ({ ...prev, Msl: 'All' }));
    }
  };

  // Keep drawerFilters.Msl in sync if available options change
  useEffect(() => {
    if (mslOptions.length === 1) {
      if (mslOptions[0] === "Top SKUs" && drawerFilters.Msl !== '1') {
        setDrawerFilters(prev => ({ ...prev, Msl: '1' }));
      } else if (mslOptions[0] === "All SKUs" && drawerFilters.Msl !== 'All') {
        setDrawerFilters(prev => ({ ...prev, Msl: 'All' }));
      }
    } else if (mslOptions.length > 1) {
      if (drawerFilters.Msl !== '1' && drawerFilters.Msl !== 'All') {
        setDrawerFilters(prev => ({ ...prev, Msl: 'All' }));
      }
    }
  }, [mslOptions, drawerFilters.Msl]);

  // --- Reseller Name filter (DRL only) ---
  const drlUser = useMemo(() => {
    try {
      return JSON.parse(sessionStorage.getItem('user') || sessionStorage.getItem('kiryana_user') || localStorage.getItem('user') || '{}');
    } catch { return null; }
  }, []);
  const isDrl = (() => {
    const db = (sessionStorage.getItem('activeWorkspaceDb') || drlUser?.dbName || drlUser?.db_name || drlUser?.database || '').toLowerCase();
    return db === 'drl';
  })();
  const isDrlUser = isDrl;
  const userManuallyChangedResellerRef = useRef(false);

  const isBuymoreOption = (opt) => {
    if (!opt) return false;
    const s = String(opt).toLowerCase().trim();
    return (s.includes('buy') && s.includes('more')) || s === 'buymore' || s.includes('3p');
  };

  const getDefaultResellerValue = useCallback((options, source) => {
    if (!options || options.length === 0) return 'All';
    const mode = String(source || 'rk').toLowerCase().trim();
    if (mode === 'rk' || mode === 'portal') {
      const nonBuymore = options.filter(o => !isBuymoreOption(o));
      return nonBuymore.length > 0 ? nonBuymore.join(',') : 'All';
    } else if (mode === 'buymore') {
      const buymoreOpts = options.filter(o => isBuymoreOption(o));
      return buymoreOpts.length > 0 ? buymoreOpts.join(',') : 'All';
    } else {
      return options.join(',');
    }
  }, []);

  const [resellerOptions, setResellerOptions] = useState([]);
  const selectedPlatformLower = (drawerFilters.Platform || '').toLowerCase();
  const isEcommPlatform = selectedPlatformLower === 'amazon' || selectedPlatformLower === 'flipkart';
  const shouldShowResellerFilter = showResellerFilter && isDrlUser && isEcommPlatform;

  // Fetch reseller name options dynamically from ClickHouse for Amazon/Flipkart (DRL only)
  useEffect(() => {
    if (!open || !shouldShowResellerFilter) {
      setResellerOptions([]);
      return;
    }
    const fetchResellerOptions = async () => {
      try {
        const res = await axiosInstance.get('/watchtower/trends-filter-options', {
          params: { filterType: 'resellerNames', platform: selectedPlatformLower, ...dateFilterParams }
        });
        if (res.data?.options) {
          const opts = res.data.options;
          setResellerOptions(opts);
          if (!userManuallyChangedResellerRef.current) {
            const defaultReseller = getDefaultResellerValue(opts, drlSource);
            setDrawerFilters(prev => {
              if (prev.ResellerName !== defaultReseller) {
                return { ...prev, ResellerName: defaultReseller };
              }
              return prev;
            });
          }
        }
      } catch (err) {
        console.error('[TrendsDrawer] Error fetching reseller names:', err);
      }
    };
    fetchResellerOptions();
  }, [open, shouldShowResellerFilter, selectedPlatformLower, drlSource, getDefaultResellerValue, dateFilterParams]);

  // Reset user manual reseller tracking when drawer closes
  useEffect(() => {
    if (!open) {
      userManuallyChangedResellerRef.current = false;
    }
  }, [open]);

  const prevPropsRef = useRef({
    open: false,
    selectedColumn: undefined,
    selectedLevel: undefined,
    dynamicKey: undefined,
  });

  console.log('[TrendsDrawer] Render with drawerFilters:', drawerFilters);

  const getEffectivePlatform = () => {
    if (drawerFilters?.Platform && drawerFilters.Platform !== "All") return drawerFilters.Platform;
    if (selectedLevel?.toLowerCase() === "platform" && selectedColumn) return normalizeToString(selectedColumn);
    return normalizeToString(selectedPlatform) !== 'All' ? normalizeToString(selectedPlatform) : normalizeToString(initialPlatform);
  };

  // platName: for multi-value, join all values for ecom/qcom detection
  const platName = (() => {
    const eff = getEffectivePlatform();
    if (!eff || eff === 'All') return '';
    return String(eff).toLowerCase();
  })();
  const ECOM_PLATFORMS = ['amazon', 'flipkart', 'myntra', 'nykaa', 'jiomart'];
  const QCOM_PLATFORMS = ['blinkit', 'zepto', 'swiggy', 'instamart', 'bbnow'];

  const isEcom = ECOM_PLATFORMS.some(p => platName.includes(p));
  const isQcom = QCOM_PLATFORMS.some(p => platName.includes(p));
  // ===================== BASELINE & CONSOLIDATED DRAWER FILTER INITIALIZATION =====================
  const getBaselineFilters = useCallback(() => {
    let targetDimensionKey = "Platform";
    const lvl = selectedLevel ? String(selectedLevel).toLowerCase() : "";
    if (lvl.includes("sub-category") || lvl.includes("subcategory") || lvl.includes("sub_category")) {
      targetDimensionKey = "SubCategory";
    } else if (lvl.includes("category") || lvl.includes("format")) {
      targetDimensionKey = "Format";
    } else if (lvl.includes("brand")) {
      targetDimensionKey = "Brand";
    } else if (lvl.includes("city") || lvl.includes("location") || lvl.includes("region")) {
      targetDimensionKey = "City";
    } else if (lvl.includes("sku")) {
      targetDimensionKey = "SKU";
    } else if (lvl.includes("platform")) {
      targetDimensionKey = "Platform";
    } else if (lvl.includes("month")) {
      targetDimensionKey = "Month";
    } else {
      const aud = (initialAudience || allTrendMeta?.context?.audience || "Platform").toLowerCase();
      if (aud.includes("sub-category") || aud.includes("subcategory") || aud.includes("sub_category")) {
        targetDimensionKey = "SubCategory";
      } else if (aud.includes("category") || aud.includes("format")) {
        targetDimensionKey = "Format";
      } else if (aud.includes("brand")) {
        targetDimensionKey = "Brand";
      } else if (aud.includes("city") || aud.includes("location") || aud.includes("region")) {
        targetDimensionKey = "City";
      } else if (aud.includes("sku")) {
        targetDimensionKey = "SKU";
      } else {
        targetDimensionKey = "Platform";
      }
    }

    const baseline = {
      Platform: "All",
      City: "All",
      Brand: "All",
      Format: "All",
      SubCategory: "All",
      SKU: "All",
      SKUWebPid: "All",
      SapCode: "All",
      ResellerName: "All",
      Msl: "All",
    };

    const normInitPlat = normalizeToString(initialPlatform);
    if (normInitPlat !== 'All') {
      baseline.Platform = normInitPlat;
    }

    const normGlobalPlat = normalizeToString(globalPlatform);
    if (normGlobalPlat !== 'All' && normInitPlat === 'All') {
      baseline.Platform = normGlobalPlat;
    }
    const normGlobalBrand = normalizeToString(globalBrand);
    if (normGlobalBrand !== 'All') {
      baseline.Brand = normGlobalBrand;
    }
    const normGlobalLoc = normalizeToString(globalLocation);
    if (normGlobalLoc !== 'All') {
      baseline.City = normGlobalLoc;
    }
    const normGlobalCat = normalizeToString(globalCategory);
    if (normGlobalCat !== 'All') {
      baseline.Format = normGlobalCat;
    }
    const normGlobalSubCat = normalizeToString(dynamicKey === 'availability' ? selectedAvailSubCategory : selectedSubCategory);
    if (normGlobalSubCat !== 'All') {
      baseline.SubCategory = normGlobalSubCat;
    }
    const normGlobalSubBrand = normalizeToString(selectedSubBrand);
    if (normGlobalSubBrand !== 'All') {
      baseline.SubBrand = normGlobalSubBrand;
    }
    const normGlobalMsl = normalizeToString(selectedMsl);
    if (normGlobalMsl !== 'All') {
      baseline.Msl = normGlobalMsl;
    }

    if (selectedColumn && targetDimensionKey && targetDimensionKey !== "Month") {
      baseline[targetDimensionKey] = normalizeToString(selectedColumn);
    }

    const effectivePlat = normInitPlat !== 'All' 
      ? normInitPlat 
      : (targetDimensionKey === 'Platform' && selectedColumn ? normalizeToString(selectedColumn) : (normGlobalPlat !== 'All' ? normGlobalPlat : 'All'));
    const isEcomm = ['amazon', 'flipkart'].includes(String(effectivePlat).toLowerCase());
    if (isDrlUser && isEcomm) {
      if (resellerOptions.length > 0) {
        baseline.ResellerName = getDefaultResellerValue(resellerOptions, drlSource);
      } else if (String(effectivePlat).toLowerCase() === 'amazon' && (drlSource === 'rk' || drlSource === 'portal')) {
        baseline.ResellerName = 'rk world';
      } else if (String(effectivePlat).toLowerCase() === 'amazon' && drlSource === 'buymore') {
        baseline.ResellerName = 'buy more';
      }
    }

    return { baseline, targetDimensionKey };
  }, [selectedLevel, initialAudience, allTrendMeta?.context?.audience, initialPlatform, globalPlatform, globalBrand, globalLocation, globalCategory, dynamicKey, selectedAvailSubCategory, selectedSubCategory, selectedSubBrand, selectedMsl, selectedColumn, isDrlUser, drlSource, resellerOptions, getDefaultResellerValue]);

  const handleClearDrawerFilters = useCallback(() => {
    userManuallyChangedResellerRef.current = false;
    const { baseline } = getBaselineFilters();
    setDrawerFilters(baseline);
  }, [getBaselineFilters]);

  const hasActiveDrawerFilters = useMemo(() => {
    const { baseline } = getBaselineFilters();
    return Object.keys(baseline).some(key => {
      const currentVal = String(drawerFilters[key] || 'All').trim().toLowerCase();
      const baselineVal = String(baseline[key] || 'All').trim().toLowerCase();
      return currentVal !== baselineVal;
    });
  }, [drawerFilters, getBaselineFilters]);

  // All filter initialization happens in ONE atomic state update to prevent
  // race conditions where multiple effects override each other.
  useEffect(() => {
    if (!open) return;

    const justOpened = open && !prevPropsRef.current.open;
    const drilldownChanged = open && prevPropsRef.current.open && (
      JSON.stringify(selectedColumn) !== JSON.stringify(prevPropsRef.current.selectedColumn) ||
      JSON.stringify(selectedLevel) !== JSON.stringify(prevPropsRef.current.selectedLevel) ||
      dynamicKey !== prevPropsRef.current.dynamicKey
    );

    if (!justOpened && !drilldownChanged) {
      return;
    }

    console.log('[TrendsDrawer] Bypassed guard - initializing drawer filters. Drilldown changed:', drilldownChanged);

    // Set view
    setView(defaultView || "Trends");

    const lvl = selectedLevel ? String(selectedLevel).toLowerCase() : "";
    const { baseline: newFilters, targetDimensionKey } = getBaselineFilters();

    // 3b. If drilling down on a Month card/level, set Date filter range to Custom with month dates
    if ((targetDimensionKey === "Month" || lvl.includes("month")) && selectedColumn) {
      const monthStr = normalizeToString(selectedColumn);
      if (monthStr && monthStr !== "All") {
        const dateRange = parseMonthToDates(monthStr);
        if (dateRange) {
          setRange("Custom");
          setCustomStart(dateRange.start);
          setCustomEnd(dateRange.end);
        }
      }
    }

    // 3c. If drilling down on an SKU card/level, auto-select the first platform where the SKU is present
    if ((targetDimensionKey === "SKU" || lvl.includes("sku")) && selectedColumn) {
      const skuStr = normalizeToString(selectedColumn);
      if (skuStr && skuStr !== "All") {
        axiosInstance.get('/watchtower/trends-filter-options', {
          params: { filterType: 'platforms', sku: skuStr }
        }).then(res => {
          const opts = (res.data?.options || []).filter(p => p && p !== 'All' && String(p).trim());
          if (opts.length > 0) {
            setDrawerFilters(prev => {
              const currentPlats = prev.Platform && prev.Platform !== 'All'
                ? prev.Platform.split(',').map(s => s.trim()).filter(Boolean)
                : [];
              const isValid = currentPlats.length > 0 && currentPlats.every(p => opts.includes(p));
              if (!isValid || prev.Platform === 'All') {
                const firstPlat = opts[0];
                console.log(`[TrendsDrawer] SKU "${skuStr}" auto-selected first available platform: ${firstPlat}`);
                setSelectedPlatform(firstPlat);
                return { ...prev, Platform: firstPlat };
              }
              return prev;
            });
          }
        }).catch(err => {
          console.error('[TrendsDrawer] Error fetching platforms for SKU:', err);
        });
      }
    }

    // Set platform pill selection (first value for pill display)
    const normInitPlat = normalizeToString(initialPlatform);
    const platForPill = newFilters.Platform !== 'All'
      ? newFilters.Platform.split(',')[0].trim()
      : (normInitPlat !== 'All'
        ? normInitPlat.split(',')[0].trim()
        : (normalizeToString(selectedColumn) !== 'All' && targetDimensionKey === 'Platform'
          ? normalizeToString(selectedColumn).split(',')[0].trim()
          : "Blinkit"));
    setSelectedPlatform(platForPill);

    setDrawerFilters(newFilters);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedColumn, selectedLevel, open, dynamicKey, initialPlatform, defaultView, globalPlatform, globalBrand, globalLocation, globalCategory, selectedMsl, selectedSubBrand]);

  useEffect(() => {
    prevPropsRef.current = {
      open,
      selectedColumn,
      selectedLevel,
      dynamicKey,
    };
  }, [open, selectedColumn, selectedLevel, dynamicKey]);

  // ===================== API STATE =====================
  const [chartData, setChartData] = useState([]);
  const [competitionData, setCompetitionData] = useState([]);
  const [kpiAvailability, setKpiAvailability] = useState(null); // { pdp, pm, kw, ms } from backend
  const [loading, setLoading] = useState(true);
  const [compLoading, setCompLoading] = useState(false);

  const handleDownloadCompetition = () => {
    try {
      const wb = XLSX.utils.book_new();

      if (Array.isArray(competitionData) && competitionData.length > 0) {
        const hideRestricted = isPrestigeAccount();
        const compRows = competitionData.map((item, idx) => {
          const row = {
            "S.No": idx + 1,
            "Brand": item.brand || item.name || item.brand_name || "N/A",
            "OSA %": item.osa !== undefined ? `${Number(item.osa).toFixed(1)}%` : "N/A",
            "Listing %": item.listing !== undefined ? `${Number(item.listing).toFixed(1)}%` : "N/A",
          };
          if (!hideRestricted) {
            row["Market Share %"] = item.marketShare !== undefined ? `${Number(item.marketShare).toFixed(1)}%` : "N/A";
          }
          row["Assortment"] = item.assortment || 0;
          if (!hideRestricted) {
            row["DOI"] = item.doi || 0;
          }
          row["Fillrate %"] = item.fillrate !== undefined ? `${Number(item.fillrate).toFixed(1)}%` : "N/A";
          return row;
        });
        const sheet = XLSX.utils.json_to_sheet(compRows);
        XLSX.utils.book_append_sheet(wb, sheet, "Competition Data");
      } else {
        const sheet = XLSX.utils.json_to_sheet([{ "Note": "Exporting competition data..." }]);
        XLSX.utils.book_append_sheet(wb, sheet, "Competition Data");
      }

      const fileName = `Competition_Export_${selectedColumn || 'Data'}_${dayjs().format('YYYYMMDD_HHmmss')}.xlsx`;
      XLSX.writeFile(wb, fileName);
    } catch (err) {
      console.error("[TrendsCompetitionDrawer] Download competition error:", err);
    }
  };



  // ===================== PLATFORM → CHANNEL MAPPING =====================
  const [platformChannelMap, setPlatformChannelMap] = useState({});

  // Derive channel from the currently selected platform
  // For multi-platform (comma-separated), try the first platform for channel derivation
  const derivedChannel = useMemo(() => {
    const plat = drawerFilters.Platform;
    if (!plat || plat === 'All') return '';
    // For multi-value, take the first platform's channel
    const firstPlat = plat.includes(',') ? plat.split(',')[0].trim() : plat;
    return platformChannelMap[firstPlat] || '';
  }, [drawerFilters.Platform, platformChannelMap]);

  // PM metrics (Spend, Conversion, ROAS, CPC) are always visible.
  // When SKU is selected, backend sources these from rb_pdp_olap instead of rb_pm_olap.

  const PLATFORM_OPTIONS = filterOptions.platforms.length > 0 ? filterOptions.platforms : [
    "Blinkit",
    "Zepto",
    "Instamart",
    "Swiggy",
    "Amazon",
  ];
  const FORMAT_OPTIONS = filterOptions.formats.length > 0 ? filterOptions.formats : [];
  const CITY_OPTIONS = filterOptions.cities.length > 0 ? filterOptions.cities : ["Delhi", "Mumbai", "Bangalore", "Chennai"];
  const BRAND_OPTIONS = filterOptions.brands.length > 0 ? filterOptions.brands : (brandOptions || []);
  const SUB_BRAND_OPTIONS = filterOptions.subBrands.length > 0 ? filterOptions.subBrands : (subBrands || []);
  const supportsSubCategoryDrawer = ['availability', 'platform_overview_tower', 'performance_dashboard_tower'].includes(dynamicKey);
  const SUB_CATEGORY_OPTIONS = supportsSubCategoryDrawer ? (filterOptions.subCategories || []) : [];
  const SKU_OPTIONS = filterOptions.skus.length > 0 ? filterOptions.skus : [];

  // Derive unique SAP Code options for DRL users
  const sapCodeOptions = useMemo(() => {
    if (!filterOptions.skuDetails || !filterOptions.skuDetails.length) return [];
    const set = new Set();
    filterOptions.skuDetails.forEach(d => {
      const code = d.sapCode || d.sap_code;
      if (code && String(code).trim() !== '' && String(code).trim() !== 'null' && String(code).trim() !== 'undefined') {
        set.add(String(code).trim());
      }
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  }, [filterOptions.skuDetails]);

  // ===================== FETCH FILTER OPTIONS (CASCADING) =====================
  const TIER_1_CITIES = useMemo(() => [
    "Ahmedabad", "Bangalore", "Chennai", "Delhi", "Hyderabad",
    "Kolkata", "Mumbai", "Lucknow", "Gurugram", "Chandigarh",
    "Faridabad", "Pune"
  ], []);

  // Effect 1: Fetch platforms and platform-channels (static — only on drawer open)
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const fetchStaticOptions = async () => {
      try {
        console.log("[TrendsDrawer] Fetching platform options and channels");
        const platParams = { filterType: 'platforms' };
        if (selectedLevel && String(selectedLevel).toLowerCase().includes('sku') && selectedColumn && selectedColumn !== 'All') {
          platParams.sku = selectedColumn;
        }
        const [platformsRes, platformChannelsRes] = await Promise.all([
          axiosInstance.get('/watchtower/trends-filter-options', { params: platParams }),
          axiosInstance.get('/watchtower/platform-channels')
        ]);
        if (cancelled) return;
        const channelMap = {};
        (platformChannelsRes.data || []).forEach(item => {
          if (item.platform && item.channel) channelMap[item.platform] = item.channel;
        });
        setPlatformChannelMap(channelMap);
        console.log('[TrendsDrawer] Platform→Channel map:', channelMap);
        const rawOptions = platformsRes.data?.options || [];
        const platforms = rawOptions.filter(p => p !== 'All' && p.trim());
        if (!platParams.sku) {
          platforms.sort();
        }
        setFilterOptions(prev => ({ ...prev, platforms, loading: false }));

        if (platParams.sku && platforms.length > 0) {
          setDrawerFilters(prev => {
            const currentPlat = prev.Platform;
            const currentPlatsArr = currentPlat && currentPlat !== 'All'
              ? currentPlat.split(',').map(s => s.trim()).filter(Boolean)
              : [];
            const isValid = currentPlatsArr.length > 0 && currentPlatsArr.every(p => platforms.includes(p));
            if (!isValid || currentPlat === 'All') {
              const firstPlat = platforms[0];
              console.log(`[TrendsDrawer] Auto-selecting top platform for SKU (${platParams.sku}): ${firstPlat}`);
              setSelectedPlatform(firstPlat);
              return { ...prev, Platform: firstPlat };
            }
            return prev;
          });
        }
      } catch (error) {
        console.error("[TrendsDrawer] Error fetching static filter options:", error);
        if (!cancelled) setFilterOptions(prev => ({ ...prev, loading: false }));
      }
    };
    fetchStaticOptions();
    return () => { cancelled = true; };
  }, [open, selectedLevel, selectedColumn]);

  // Effect 2: Fetch categories + brands when platform + category + subCategory + brand + subBrand + resellerName changes (cascading)
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const platformParam = toApiParam(drawerFilters.Platform);
    const categoryParam = toApiParam(drawerFilters.Format);
    const subCatParam = supportsSubCategoryDrawer ? toApiParam(drawerFilters.SubCategory) : undefined;
    const brandParam = toApiParam(drawerFilters.Brand);
    const subBrandParam = toApiParam(drawerFilters.SubBrand);
    const resellerParam = isDrl ? toApiParam(drawerFilters.ResellerName) : undefined;
    const fetchCascaded = async () => {
      try {
        console.log("[TrendsDrawer] Cascading: fetching categories/brands for platform:", platformParam || 'All', "category:", categoryParam || 'All', "subCategory:", subCatParam || 'All', "brand:", brandParam || 'All', "subBrand:", subBrandParam || 'All', "resellerName:", resellerParam || 'All');
        const [formatsRes, brandsRes] = await Promise.all([
          axiosInstance.get('/watchtower/trends-filter-options', {
            params: { filterType: 'categories', platform: platformParam, subCategory: subCatParam, brand: brandParam, subBrand: subBrandParam, resellerName: resellerParam, ...dateFilterParams }
          }),
          axiosInstance.get('/watchtower/trends-filter-options', {
            params: { filterType: 'brands', platform: platformParam, category: categoryParam, subCategory: subCatParam, subBrand: subBrandParam, resellerName: resellerParam, ...dateFilterParams }
          }),
        ]);
        if (cancelled) return;
        const formats = (formatsRes.data?.options || []).filter(f => f !== 'All' && f !== 'Others' && f.trim()).sort();
        const brands = (brandsRes.data?.options || []).filter(b => b !== 'All' && b.trim()).sort();
        setFilterOptions(prev => ({ ...prev, formats, brands }));
      } catch (error) {
        console.error("[TrendsDrawer] Error fetching cascaded categories/brands:", error);
      }
    };
    fetchCascaded();
    return () => { cancelled = true; };
  }, [open, dynamicKey, supportsSubCategoryDrawer, drawerFilters.Platform, drawerFilters.Format, drawerFilters.SubCategory, drawerFilters.Brand, drawerFilters.SubBrand, drawerFilters.ResellerName, isDrl, dateFilterParams]);

  // Effect 2b (Availability & Business Overview): Fetch strict DB sub-categories when platform + category + brand + subBrand + city + resellerName changes
  useEffect(() => {
    if (!open || !supportsSubCategoryDrawer) {
      setFilterOptions(prev => (prev.subCategories.length > 0 ? { ...prev, subCategories: [] } : prev));
      return;
    }
    let cancelled = false;
    const platformParam = toApiParam(drawerFilters.Platform);
    const categoryParam = toApiParam(drawerFilters.Format);
    const brandParam = toApiParam(drawerFilters.Brand);
    const subBrandParam = toApiParam(drawerFilters.SubBrand);
    const cityParam = toApiParam(drawerFilters.City);
    const resellerParam = isDrl ? toApiParam(drawerFilters.ResellerName) : undefined;
    const fetchAvailSubCategories = async () => {
      try {
        const res = await axiosInstance.get('/availability-analysis/sub-categories', {
          params: {
            platform: platformParam,
            category: categoryParam,
            brand: brandParam,
            subBrand: subBrandParam,
            location: cityParam,
            resellerName: resellerParam,
          }
        });
        if (cancelled) return;
        const list = Array.isArray(res.data)
          ? res.data.filter(s => s && s !== 'All' && String(s).trim()).sort()
          : [];
        setFilterOptions(prev => ({ ...prev, subCategories: list }));
      } catch (error) {
        console.error("[TrendsDrawer] Error fetching availability subCategories:", error);
        if (!cancelled) setFilterOptions(prev => ({ ...prev, subCategories: [] }));
      }
    };
    fetchAvailSubCategories();
    return () => { cancelled = true; };
  }, [open, supportsSubCategoryDrawer, drawerFilters.Platform, drawerFilters.Format, drawerFilters.Brand, drawerFilters.SubBrand, drawerFilters.City, drawerFilters.ResellerName, isDrl]);

  // Effect: Fetch sub-brands when platform + category + brand + resellerName changes (cascading)
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const platformParam = toApiParam(drawerFilters.Platform);
    const categoryParam = toApiParam(drawerFilters.Format);
    const brandParam = toApiParam(drawerFilters.Brand);
    const resellerParam = isDrl ? toApiParam(drawerFilters.ResellerName) : undefined;
    const fetchSubBrands = async () => {
      try {
        const res = await axiosInstance.get('/watchtower/sub-brands', {
          params: { platform: platformParam, category: categoryParam, brand: brandParam, resellerName: resellerParam, ...dateFilterParams }
        });
        if (cancelled) return;
        if (res.data && Array.isArray(res.data)) {
          const list = res.data.filter(s => s !== 'All' && String(s).trim()).sort();
          setFilterOptions(prev => ({ ...prev, subBrands: list }));

          // Validate current SubBrand selection
          setDrawerFilters(prev => {
            if (prev.SubBrand && prev.SubBrand !== 'All' && list.length > 0 && !list.some(s => s.toLowerCase() === prev.SubBrand.toLowerCase())) {
              return { ...prev, SubBrand: 'All' };
            }
            return prev;
          });
        }
      } catch (error) {
        console.error("[TrendsDrawer] Error fetching subBrands:", error);
      }
    };
    fetchSubBrands();
    return () => { cancelled = true; };
  }, [open, drawerFilters.Platform, drawerFilters.Format, drawerFilters.Brand, drawerFilters.ResellerName, isDrl, dateFilterParams]);

  // Effect 3: Fetch cities when platform + brand + category + subCategory + subBrand + resellerName changes (cascading)
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const platformParam = toApiParam(drawerFilters.Platform);
    const brandParam = toApiParam(drawerFilters.Brand);
    const categoryParam = toApiParam(drawerFilters.Format);
    const subCatParam = supportsSubCategoryDrawer ? toApiParam(drawerFilters.SubCategory) : undefined;
    const subBrandParam = toApiParam(drawerFilters.SubBrand);
    const resellerParam = isDrl ? toApiParam(drawerFilters.ResellerName) : undefined;
    const fetchCities = async () => {
      try {
        const citiesRes = await axiosInstance.get('/watchtower/trends-filter-options', {
          params: { filterType: 'cities', platform: platformParam, brand: brandParam, category: categoryParam, subCategory: subCatParam, subBrand: subBrandParam, resellerName: resellerParam, ...dateFilterParams }
        });
        if (cancelled) return;
        const cities = (citiesRes.data?.options || [])
          .filter(c => c && c !== 'All');
        setFilterOptions(prev => ({ ...prev, cities }));
      } catch (error) {
        console.error("[TrendsDrawer] Error fetching cascaded cities:", error);
      }
    };
    fetchCities();
    return () => { cancelled = true; };
  }, [open, dynamicKey, supportsSubCategoryDrawer, drawerFilters.Platform, drawerFilters.Brand, drawerFilters.Format, drawerFilters.SubCategory, drawerFilters.SubBrand, drawerFilters.ResellerName, isDrl, dateFilterParams]);

  // Effect: Fetch MSL options when platform + brand + category + subCategory + subBrand + resellerName changes (cascading)
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const platformParam = toApiParam(drawerFilters.Platform);
    const categoryParam = toApiParam(drawerFilters.Format);
    const subCatParam = supportsSubCategoryDrawer ? toApiParam(drawerFilters.SubCategory) : undefined;
    const brandParam = toApiParam(drawerFilters.Brand);
    const subBrandParam = toApiParam(drawerFilters.SubBrand);
    const resellerParam = isDrl ? toApiParam(drawerFilters.ResellerName) : undefined;
    const fetchMslOptions = async () => {
      try {
        const mslRes = await axiosInstance.get('/watchtower/trends-filter-options', {
          params: { filterType: 'msls', platform: platformParam, brand: brandParam, category: categoryParam, subCategory: subCatParam, subBrand: subBrandParam, resellerName: resellerParam, ...dateFilterParams }
        });
        if (cancelled) return;
        const msls = (mslRes.data?.options || []).filter(m => m !== null && m !== undefined);
        setFilterOptions(prev => ({ ...prev, msls }));
      } catch (error) {
        console.warn("[TrendsDrawer] Error fetching cascaded MSLs:", error);
      }
    };
    fetchMslOptions();
    return () => { cancelled = true; };
  }, [open, dynamicKey, supportsSubCategoryDrawer, drawerFilters.Platform, drawerFilters.Brand, drawerFilters.Format, drawerFilters.SubCategory, drawerFilters.SubBrand, drawerFilters.ResellerName, isDrl, dateFilterParams]);

  // Effect 4: Fetch SKUs when platform + brand + category + subCategory + subBrand + resellerName + msl changes (cascading)
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const platformParam = toApiParam(drawerFilters.Platform);
    const brandParam = toApiParam(drawerFilters.Brand);
    const categoryParam = toApiParam(drawerFilters.Format);
    const subCatParam = supportsSubCategoryDrawer ? toApiParam(drawerFilters.SubCategory) : undefined;
    const subBrandParam = toApiParam(drawerFilters.SubBrand);
    const resellerParam = isDrl ? toApiParam(drawerFilters.ResellerName) : undefined;
    const mslParam = toApiParam(drawerFilters.Msl);
    const fetchSkus = async () => {
      try {
        const skusRes = await axiosInstance.get('/watchtower/trends-filter-options', {
          params: { filterType: 'skus', platform: platformParam, brand: brandParam, category: categoryParam, subCategory: subCatParam, subBrand: subBrandParam, resellerName: resellerParam, msl: mslParam, ...dateFilterParams }
        });
        if (cancelled) return;
        const skus = (skusRes.data?.options || []).filter(s => s !== 'All' && s.trim()).sort();
        let skuDetails = skusRes.data?.skuDetails || [];

        // Fallback: fetch shared product identifiers when the trends endpoint has no details.
        if (!skuDetails || skuDetails.length === 0) {
          try {
            const sapRes = await axiosInstance.get('/watchtower/products-with-sap', {
              params: { platform: platformParam, brand: brandParam, category: categoryParam, subBrand: subBrandParam, msl: mslParam, ...dateFilterParams }
            });
            if (!cancelled && sapRes.data && Array.isArray(sapRes.data)) {
              skuDetails = sapRes.data;
            }
          } catch (err) {
            console.warn("[TrendsDrawer] Fallback products-with-sap error:", err);
          }
        }

        setFilterOptions(prev => ({ ...prev, skus, skuDetails }));
      } catch (error) {
        console.error("[TrendsDrawer] Error fetching cascaded SKUs:", error);
      }
    };
    fetchSkus();
    return () => { cancelled = true; };
  }, [open, dynamicKey, supportsSubCategoryDrawer, drawerFilters.Platform, drawerFilters.Brand, drawerFilters.Format, drawerFilters.SubCategory, drawerFilters.SubBrand, drawerFilters.ResellerName, drawerFilters.Msl, isDrl, isDrlUser, dateFilterParams]);

  const [trendError, setTrendError] = useState(null);

  // ===================== FETCH TREND DATA =====================
  const fetchTrendData = useCallback(async () => {
    if (view !== "Trends" || !open) return;
    setLoading(true);
    setTrendError(null);
    try {
      const isFormatFiltered = drawerFilters.Format && drawerFilters.Format !== 'All';
      const isSubCategoryFiltered = drawerFilters.SubCategory && drawerFilters.SubCategory !== 'All';
      const isBrandFiltered = drawerFilters.Brand && drawerFilters.Brand !== 'All';
      const isPlatformFiltered = drawerFilters.Platform && drawerFilters.Platform !== 'All';
      const isCityFiltered = drawerFilters.City && drawerFilters.City !== 'All';
      const isSkuFiltered = drawerFilters.SKU && drawerFilters.SKU !== 'All';

      // We should only send the dimensionValue (which locks the query to the single clicked card/row)
      // if the user has NOT set a custom filter for that specific dimension in the drawer.
      let shouldSendDimensionValue = true;
      const lvl = selectedLevel ? String(selectedLevel).toLowerCase() : '';

      if (lvl.includes('sub-category') || lvl.includes('subcategory') || lvl.includes('sub_category')) {
        if (isSubCategoryFiltered) shouldSendDimensionValue = false;
      } else if (lvl.includes('category') || lvl.includes('format')) {
        if (isFormatFiltered) shouldSendDimensionValue = false;
      } else if (lvl.includes('city') || lvl.includes('location') || lvl.includes('region')) {
        if (isCityFiltered) shouldSendDimensionValue = false;
      } else if (lvl.includes('brand')) {
        if (isBrandFiltered) shouldSendDimensionValue = false;
      } else if (lvl.includes('platform')) {
        if (isPlatformFiltered) shouldSendDimensionValue = false;
      } else if (lvl.includes('sku')) {
        if (isSkuFiltered) shouldSendDimensionValue = false;
      } else if (lvl.includes('month')) {
        shouldSendDimensionValue = false;
      }

      if (dynamicKey === "pricing") {
        // Use pricing-specific API
        const params = {
          period: range,
          timeStep: timeStep,
          dimension: selectedLevel?.toLowerCase(),
          dimensionValue: shouldSendDimensionValue ? (selectedColumn || undefined) : undefined,
          startDate: range === "Custom" && customStart ? customStart : undefined,
          endDate: range === "Custom" && customEnd ? customEnd : undefined,
          platform: toApiParam(drawerFilters.Platform),
          location: toApiParam(drawerFilters.City !== 'All India' ? drawerFilters.City : undefined),
          brand: toApiParam(drawerFilters.Brand),
          subBrand: toApiParam(drawerFilters.SubBrand),
          category: toApiParam(drawerFilters.Format),
          subCategory: toApiParam(drawerFilters.SubCategory),
          sku: toApiParam(drawerFilters.SKU),
          skuName: toApiParam(drawerFilters.SKU),
          skuCode: toApiParam(drawerFilters.SKUWebPid === 'All' ? undefined : drawerFilters.SKUWebPid),
          resellerName: isDrl ? toApiParam(drawerFilters.ResellerName) : undefined,
          msl: toApiParam(drawerFilters.Msl),
        };

        console.log('[TrendsDrawer] Fetching PRICING trends with params:', params);
        const response = await axiosInstance.post('/pricing-analysis/dimension-trends', params);

        if (response.data?.timeSeries?.length > 0) {
          setChartData(response.data.timeSeries);
        } else {
          setChartData([]);
        }
        // Store KPI availability from pricing backend response
        if (response.data?.kpiAvailability) {
          setKpiAvailability(response.data.kpiAvailability);
          console.log('[TrendsDrawer] Pricing KPI Availability:', response.data.kpiAvailability);
        } else {
          setKpiAvailability(null);
        }
      } else if (dynamicKey === "marketshare") {
        const params = {
          period: range,
          timeStep: timeStep,
          dimension: selectedLevel?.toLowerCase(),
          dimensionValue: shouldSendDimensionValue ? (selectedColumn || undefined) : undefined,
          startDate: range === "Custom" && customStart ? customStart : undefined,
          endDate: range === "Custom" && customEnd ? customEnd : undefined,
          platform: toApiParam(drawerFilters.Platform),
          location: toApiParam(drawerFilters.City !== 'All India' ? drawerFilters.City : undefined),
          brand: toApiParam(drawerFilters.Brand),
          subBrand: toApiParam(drawerFilters.SubBrand),
          category: toApiParam(drawerFilters.Format),
          sku: toApiParam(drawerFilters.SKU),
          skuName: toApiParam(drawerFilters.SKU),
          skuCode: toApiParam(drawerFilters.SKUWebPid === 'All' ? undefined : drawerFilters.SKUWebPid),
          resellerName: isDrl ? toApiParam(drawerFilters.ResellerName) : undefined,
          subCategory: selectedSubCategory === 'All' ? undefined : (Array.isArray(selectedSubCategory) ? selectedSubCategory.join(",") : selectedSubCategory),
        };

        const response = await axiosInstance.get('/market-share/trends', { params });

        if (response.data?.timeSeries?.length > 0) {
          setChartData(response.data.timeSeries);
        } else {
          setChartData([]);
        }
        setKpiAvailability(null); // Market share doesn't use kpiAvailability
      } else if (dynamicKey === "availability") {
        // Use availability-specific API (includes PSL)
        const isAvailabilityContext = typeof window !== 'undefined' && (window.location.pathname + window.location.hash).includes('availability');
        const params = {
          period: range,
          timeStep: timeStep,
          dimension: selectedLevel?.toLowerCase(),
          dimensionValue: shouldSendDimensionValue ? (selectedColumn || undefined) : undefined,
          startDate: range === "Custom" && customStart ? customStart : undefined,
          endDate: range === "Custom" && customEnd ? customEnd : undefined,
          platform: toApiParam(drawerFilters.Platform),
          location: toApiParam(drawerFilters.City !== 'All India' ? drawerFilters.City : undefined),
          brand: toApiParam(drawerFilters.Brand),
          subBrand: toApiParam(drawerFilters.SubBrand),
          category: toApiParam(drawerFilters.Format),
          subCategory: toApiParam(drawerFilters.SubCategory) || (isAvailabilityContext && selectedAvailSubCategory && selectedAvailSubCategory !== 'All'
            ? (Array.isArray(selectedAvailSubCategory) ? selectedAvailSubCategory.join(",") : selectedAvailSubCategory)
            : undefined),
          sku: toApiParam(drawerFilters.SKU),
          skuName: toApiParam(drawerFilters.SKU),
          skuCode: toApiParam(drawerFilters.SKUWebPid === 'All' ? undefined : drawerFilters.SKUWebPid),
          sapCode: (isDrlUser && drawerFilters.SapCode && drawerFilters.SapCode !== 'All') ? toApiParam(drawerFilters.SapCode) : undefined,
          ownBrandsOnly: 'true',
          resellerName: isDrl ? toApiParam(drawerFilters.ResellerName) : undefined,
          msl: toApiParam(drawerFilters.Msl),
        };

        const response = await axiosInstance.post('/availability-analysis/kpi-trends', params);

        if (response.data?.timeSeries?.length > 0) {
          setChartData(response.data.timeSeries);
        } else {
          setChartData([]);
        }
        setKpiAvailability(null); // Availability doesn't use kpiAvailability
      } else {
        // Use watchtower API for visibility/performance
        const params = {
          period: range,
          timeStep: timeStep,
          dimension: selectedLevel?.toLowerCase(),
          dimensionValue: shouldSendDimensionValue ? (selectedColumn || undefined) : undefined,
          startDate: range === "Custom" && customStart ? customStart : undefined,
          endDate: range === "Custom" && customEnd ? customEnd : undefined,
          platform: toApiParam(drawerFilters.Platform),
          location: toApiParam(drawerFilters.City !== 'All India' ? drawerFilters.City : undefined),
          brand: toApiParam(drawerFilters.Brand),
          subBrand: toApiParam(drawerFilters.SubBrand),
          category: toApiParam(drawerFilters.Format),
          subCategory: toApiParam(drawerFilters.SubCategory),
          sku: toApiParam(drawerFilters.SKU),
          skuName: toApiParam(drawerFilters.SKU),
          skuCode: toApiParam(drawerFilters.SKUWebPid === 'All' ? undefined : drawerFilters.SKUWebPid),
          sapCode: (isDrlUser && drawerFilters.SapCode && drawerFilters.SapCode !== 'All') ? toApiParam(drawerFilters.SapCode) : undefined,
          channel: derivedChannel || undefined,
          resellerName: isDrl ? toApiParam(drawerFilters.ResellerName) : undefined,
          drlSource: isDrl ? (drlSource || 'rk') : undefined,
          msl: toApiParam(drawerFilters.Msl),
        };

        const response = await axiosInstance.post('/watchtower/kpi-trends', params);

        if (response.data?.timeSeries?.length > 0) {
          setChartData(response.data.timeSeries);
        } else {
          setChartData([]);
        }
        // Store KPI availability from backend response
        if (response.data?.kpiAvailability) {
          setKpiAvailability(response.data.kpiAvailability);
          console.log('[TrendsDrawer] KPI Availability:', response.data.kpiAvailability);
        } else {
          setKpiAvailability(null);
        }
      }
    } catch (error) {
      console.error("[TrendsDrawer] Error fetching trends:", error);
      setTrendError(error.message || "Failed to load trend data");
      setChartData([]);
      setKpiAvailability(null);
    } finally {
      setLoading(false);
    }
  }, [view, range, drawerFilters, timeStep, customStart, customEnd, open, dynamicKey, selectedColumn, selectedLevel, allTrendMeta, derivedChannel, selectedSubCategory, selectedAvailSubCategory, isDrl, drlSource]);

  useEffect(() => {
    if (view !== "Trends" || !open) return;
    const timeoutId = setTimeout(fetchTrendData, 300);
    return () => clearTimeout(timeoutId);
  }, [fetchTrendData]);

  // ===================== FETCH COMPETITION DATA =====================
  const fetchCompetitionData = useCallback(async () => {
    if (view !== "Competition" || !open) return;
    if (['pricing', 'marketshare', 'platform_overview_tower'].includes(dynamicKey)) return;
    setCompLoading(true);
    try {
      const params = {
        period: range,
        platform: toApiParam(drawerFilters.Platform),
        location: toApiParam(drawerFilters.City),
        brand: toApiParam(drawerFilters.Brand),
        subBrand: toApiParam(drawerFilters.SubBrand),
        category: toApiParam(drawerFilters.Format),
        sku: toApiParam(drawerFilters.SKU),
        resellerName: isDrl ? toApiParam(drawerFilters.ResellerName) : undefined,
        msl: toApiParam(drawerFilters.Msl),
      };

      const response = await axiosInstance.get('/watchtower/competition', { params });
      if (response.data?.brands) {
        setCompetitionData(response.data.brands);
      } else {
        setCompetitionData([]);
      }
    } catch (error) {
      console.error("[TrendsDrawer] Error fetching competition data:", error);
      setCompetitionData([]);
    } finally {
      setCompLoading(false);
    }
  }, [view, open, range, drawerFilters]);

  const handleRowTrendClick = useCallback((target, type) => {
    setView("Trends");
    if (type === 'brand') {
      setDrawerFilters(prev => ({ ...prev, Brand: target, SKU: 'All' }));
    } else if (type === 'sku') {
      setDrawerFilters(prev => ({ ...prev, SKU: target }));
    }
  }, []);

  useEffect(() => {
    if (view !== "Competition" || !open) return;
    const timeoutId = setTimeout(fetchCompetitionData, 300);
    return () => clearTimeout(timeoutId);
  }, [fetchCompetitionData]);

  /* ---------------------------------------------------------------------------
   * HELPERS FOR DYNAMIC DATA
   * ---------------------------------------------------------------------------
   */
  const getSeedFromStr = (str) => {
    let h = 0xdeadbeef;
    for (let i = 0; i < str.length; i++) {
      h = Math.imul(h ^ str.charCodeAt(i), 2654435761);
    }
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  };

  const getVariance = (seedStr, pointSeed = "") => {
    const val = getSeedFromStr((seedStr || "default") + pointSeed);
    // More dramatic range: 0.5 to 1.5
    return 0.5 + val * 1.0;
  };


  const DASHBOARD_DATA = useMemo(() => {
    const applyVar = (val, pointSeed = "") => (typeof val === "number" ? val * getVariance(selectedPlatform, pointSeed) : val);

    if (dynamicKey === "performance_dashboard_tower") {
      return {
        trends: {
          context: {
            level: "MRP",
            audience: "Platform",
          },

          rangeOptions: ["Custom", "1M", "3M", "6M", "1Y"],
          defaultRange: "1M",

          timeSteps: ["Daily", "Weekly", "Monthly"],
          defaultTimeStep: "Daily",

          metrics: [
            {
              id: "ShareOfSearch",
              label: "Share of Search",
              color: "#2563EB",
              axis: "right",
              default: true,
            },
            {
              id: "InorganicSales",
              label: "Inorganic Sales",
              color: "#16A34A",
              axis: "left",
              default: true,
            },
            {
              id: "QuantitySold",
              label: "Quantity Sold",
              color: "#0EA5E9",
              axis: "quantity",
              default: false,
            },
            {
              id: "Conversion",
              label: "Conversion",
              color: "#F97316",
              axis: "right",
              default: false,
            },
            {
              id: "Roas",
              label: "ROAS",
              color: "#7C3AED",
              axis: "right",
              default: false,
            },
            {
              id: "BmiSalesRatio",
              label: "BMI / Sales Ratio",
              color: "#DC2626",
              axis: "right",
              default: false,
            },
          ],

          points: [
            {
              date: "06 Sep'25",
              ShareOfSearch: 42,
              InorganicSales: 18,
              Conversion: 2.8,
              Roas: 3.4,
              BmiSalesRatio: 0.62,
            },
            {
              date: "10 Sep'25",
              ShareOfSearch: 40,
              InorganicSales: 17,
              Conversion: 2.6,
              Roas: 3.2,
              BmiSalesRatio: 0.6,
            },
            {
              date: "15 Sep'25",
              ShareOfSearch: 39,
              InorganicSales: 16,
              Conversion: 2.5,
              Roas: 3.1,
              BmiSalesRatio: 0.58,
            },
            {
              date: "20 Sep'25",
              ShareOfSearch: 45,
              InorganicSales: 22,
              Conversion: 3.1,
              Roas: 3.8,
              BmiSalesRatio: 0.67,
            },
            {
              date: "25 Sep'25",
              ShareOfSearch: 41,
              InorganicSales: 19,
              Conversion: 2.7,
              Roas: 3.3,
              BmiSalesRatio: 0.61,
            },
            {
              date: "30 Sep'25",
              ShareOfSearch: 38,
              InorganicSales: 15,
              Conversion: 2.4,
              Roas: 3.0,
              BmiSalesRatio: 0.56,
            },
            {
              date: "04 Oct'25",
              ShareOfSearch: 43,
              InorganicSales: 20,
              Conversion: 2.9,
              Roas: 3.6,
              BmiSalesRatio: 0.65,
            },
          ].map((p, idx) => ({
            ...p,
            ShareOfSearch: applyVar(p.ShareOfSearch, idx),
            InorganicSales: applyVar(p.InorganicSales, idx),
            Conversion: applyVar(p.Conversion, idx),
            Roas: applyVar(p.Roas, idx),
          })),
        },

        compareSkus: {
          context: {
            level: "MRP",
          },

          rangeOptions: ["Custom", "1M", "3M", "6M", "1Y"],
          defaultRange: "1M",

          timeSteps: ["Daily", "Weekly", "Monthly"],
          defaultTimeStep: "Daily",

          metrics: [
            {
              id: "ShareOfSearch",
              label: "Share of Search",
              color: "#2563EB",
              default: true,
            },
            {
              id: "InorganicSales",
              label: "Inorganic Sales",
              color: "#16A34A",
              default: true,
            },
            {
              id: "Conversion",
              label: "Conversion",
              color: "#F97316",
              default: false,
            },
            { id: "Roas", label: "ROAS", color: "#7C3AED", default: false },
            {
              id: "BmiSalesRatio",
              label: "BMI / Sales Ratio",
              color: "#DC2626",
              default: false,
            },
          ],

          x: ["P1", "P2", "P3", "P4"],

          trendsBySku: {
            1: [
              {
                x: "P1",
                ShareOfSearch: 40,
                InorganicSales: 18,
                Conversion: 2.6,
                Roas: 3.2,
                BmiSalesRatio: 0.6,
              },
              {
                x: "P2",
                ShareOfSearch: 42,
                InorganicSales: 19,
                Conversion: 2.7,
                Roas: 3.3,
                BmiSalesRatio: 0.61,
              },
              {
                x: "P3",
                ShareOfSearch: 44,
                InorganicSales: 21,
                Conversion: 2.9,
                Roas: 3.5,
                BmiSalesRatio: 0.64,
              },
              {
                x: "P4",
                ShareOfSearch: 45,
                InorganicSales: 22,
                Conversion: 3.0,
                Roas: 3.7,
                BmiSalesRatio: 0.66,
              },
            ].map(p => ({
              ...p,
              ShareOfSearch: applyVar(p.ShareOfSearch),
              InorganicSales: applyVar(p.InorganicSales),
            })),
          },
        },

        competition: {
          context: {
            level: "MRP",
            region: "All × Chennai",
          },

          tabs: ["Brands", "SKUs"],

          periodToggle: {
            primary: "MTD",
            compare: "Previous Month",
          },

          columns: [
            { id: "brand", label: "Brand", type: "text" },
            { id: "ShareOfSearch", label: "Share of Search", type: "metric" },
            { id: "InorganicSales", label: "Inorganic Sales", type: "metric" },
            { id: "Conversion", label: "Conversion", type: "metric" },
            { id: "Roas", label: "ROAS", type: "metric" },
            { id: "BmiSalesRatio", label: "BMI / Sales Ratio", type: "metric" },
          ],

          brands: BRAND_OPTIONS.map((b, i) => ({
            brand: b,
            ShareOfSearch: { value: applyVar(30 + i * 2), delta: i % 2 === 0 ? 1.5 : -1.2 },
            InorganicSales: { value: applyVar(20 + i), delta: i % 2 === 0 ? 2.1 : -0.8 },
            Conversion: { value: applyVar(2.5 + i * 0.1), delta: 0.2 },
            Roas: { value: applyVar(3.5 + i * 0.2), delta: 0.4 },
            BmiSalesRatio: { value: 0.6 + i * 0.01, delta: -0.05 },
          })),
        },
      };
    } else if (dynamicKey === "availability") {
      return {
        trends: {
          context: {
            level: "MRP",
            audience: "Platform",
          },

          rangeOptions: ["Custom", "1M", "3M", "6M", "1Y"],
          defaultRange: "1M",

          timeSteps: ["Daily", "Weekly", "Monthly"],
          defaultTimeStep: "Daily",

          metrics: [
            {
              id: "Osa",
              label: "Osa",
              color: "#F97316",
              axis: "right",
              default: true,
            },
            {
              id: "Listing",
              label: "Listing %",
              color: "#0EA5E9",
              axis: "right",
              default: true,
            },
            {
              id: "Assortment",
              label: "Assortment",
              color: "#22C55E",
              axis: "assortment",
              default: false,
            },
            {
              id: "Psl",
              label: `PSL (${currencySymbol})`,
              color: "#8B5CF6",
              axis: "left",
              default: false,
            },
          ],

          points: [
            { date: "06 Sep'25", Osa: 57, Doi: 41, Fillrate: 72, Assortment: 65, Listing: 88 },
            { date: "07 Sep'25", Osa: 54, Doi: 42, Fillrate: 70, Assortment: 66, Listing: 87 },
            { date: "08 Sep'25", Osa: 53, Doi: 40, Fillrate: 69, Assortment: 64, Listing: 86 },
            { date: "09 Sep'25", Osa: 53, Doi: 39, Fillrate: 68, Assortment: 63, Listing: 85 },
            { date: "10 Sep'25", Osa: 52, Doi: 37, Fillrate: 66, Assortment: 62, Listing: 84 },
            { date: "11 Sep'25", Osa: 52, Doi: 36, Fillrate: 67, Assortment: 62, Listing: 84 },
            { date: "12 Sep'25", Osa: 52, Doi: 35, Fillrate: 68, Assortment: 61, Listing: 83 },
            { date: "13 Sep'25", Osa: 52, Doi: 34, Fillrate: 69, Assortment: 60, Listing: 82 },
            { date: "14 Sep'25", Osa: 52, Doi: 33, Fillrate: 70, Assortment: 60, Listing: 81 },
            { date: "15 Sep'25", Osa: 52, Doi: 32, Fillrate: 70, Assortment: 59, Listing: 80 },
            { date: "16 Sep'25", Osa: 52, Doi: 32, Fillrate: 69, Assortment: 59, Listing: 79 },
            { date: "17 Sep'25", Osa: 51, Doi: 31, Fillrate: 68, Assortment: 58, Listing: 78 },
            { date: "18 Sep'25", Osa: 51, Doi: 31, Fillrate: 67, Assortment: 58, Listing: 77 },
            { date: "19 Sep'25", Osa: 51, Doi: 32, Fillrate: 66, Assortment: 57, Listing: 76 },
            { date: "20 Sep'25", Osa: 56, Doi: 50, Fillrate: 75, Assortment: 68, Listing: 85 },
            { date: "21 Sep'25", Osa: 50, Doi: 34, Fillrate: 67, Assortment: 55, Listing: 75 },
            { date: "22 Sep'25", Osa: 49, Doi: 33, Fillrate: 66, Assortment: 54, Listing: 74 },
            { date: "23 Sep'25", Osa: 48, Doi: 32, Fillrate: 65, Assortment: 54, Listing: 73 },
            { date: "24 Sep'25", Osa: 47, Doi: 31, Fillrate: 64, Assortment: 53, Listing: 72 },
            { date: "25 Sep'25", Osa: 46, Doi: 30, Fillrate: 63, Assortment: 52, Listing: 71 },
            { date: "26 Sep'25", Osa: 45, Doi: 30, Fillrate: 62, Assortment: 52, Listing: 70 },
            { date: "27 Sep'25", Osa: 44, Doi: 31, Fillrate: 63, Assortment: 51, Listing: 69 },
            { date: "28 Sep'25", Osa: 44, Doi: 31, Fillrate: 62, Assortment: 51, Listing: 68 },
            { date: "29 Sep'25", Osa: 43, Doi: 32, Fillrate: 61, Assortment: 50, Listing: 67 },
            { date: "30 Sep'25", Osa: 43, Doi: 34, Fillrate: 60, Assortment: 49, Listing: 66 },
            { date: "01 Oct'25", Osa: 44, Doi: 36, Fillrate: 61, Assortment: 50, Listing: 68 },
            { date: "02 Oct'25", Osa: 45, Doi: 37, Fillrate: 62, Assortment: 51, Listing: 69 },
            { date: "03 Oct'25", Osa: 46, Doi: 39, Fillrate: 63, Assortment: 52, Listing: 70 },
            { date: "04 Oct'25", Osa: 46, Doi: 40, Fillrate: 65, Assortment: 53, Listing: 71 },
          ].map((p, idx) => ({
            ...p,
            Osa: applyVar(p.Osa, idx),
            Listing: applyVar(p.Listing, idx),
            Assortment: applyVar(p.Assortment, idx),
          })),
        },

        // compare SKUs with per-SKU trend
        compareSkus: {
          context: {
            level: "MRP",
          },
          rangeOptions: ["Custom", "1M", "3M", "6M", "1Y"],
          defaultRange: "1M",
          timeSteps: ["Daily", "Weekly", "Monthly"],
          defaultTimeStep: "Daily",

          metrics: [
            {
              id: "Listing",
              label: "Listing %",
              color: "#0EA5E9",
              default: true,
            },
            {
              id: "Assortment",
              label: "Assortment",
              color: "#22C55E",
              default: false,
            },
          ],

          x: COMPARE_X,

          // keyed by SKU_DATA IDs (1..8)
          trendsBySku: {
            1: makeSkuTrend(0, 0, 0, 0, 0),
            2: makeSkuTrend(-2, -1, -1, 0, 1),
            3: makeSkuTrend(-3, -2, -2, -1, 2),
            4: makeSkuTrend(-4, -3, -3, -1, 3),
            5: makeSkuTrend(+2, +3, +2, +2, 4),
            6: makeSkuTrend(+1, +2, +1, +1, 5),
            7: makeSkuTrend(-1, -2, -1, -1, 6),
            8: makeSkuTrend(+3, +1, +2, +1, 7),
          },
        },

        competition: {
          context: {
            level: "MRP",
            region: "All × Chennai",
          },

          tabs: ["Brands", "SKUs"],

          periodToggle: {
            primary: "MTD",
            compare: "Previous Month",
          },

          columns: [
            { id: "brand", label: "Brand", type: "text" },
            { id: "Osa", label: "Osa", type: "metric" },
            { id: "Listing", label: "Listing %", type: "metric" },
            { id: "Assortment", label: "Assortment", type: "metric" },
          ],

          brands: BRAND_OPTIONS.map((b, i) => ({
            brand: b,
            Osa: { value: applyVar(20 + i * 5), delta: i % 2 === 0 ? 2.5 : -1.5 },
            Doi: { value: applyVar(80 + i), delta: 5 },
            Fillrate: { value: applyVar(15 + i), delta: 2 },
            Listing: { value: applyVar(90 + i), delta: 1.5 },
            Assortment: { value: applyVar(15 + i * 2), delta: 0.5 },
          })),

          skus: [
            {
              brand: "Colgate Strong Teeth 100g",
              Osa: { value: 8.2, delta: -1.0 },
              Doi: { value: 76.1, delta: -8.0 },
              Fillrate: { value: 4.5, delta: -0.9 },
              Listing: { value: 88.0, delta: 0.5 },
              Assortment: { value: 3.2, delta: 0.2 },
            },
            {
              brand: "Sensodyne Rapid Relief 40g",
              Osa: { value: 4.4, delta: 0.7 },
              Doi: { value: 95.0, delta: 2.0 },
              Fillrate: { value: 5.1, delta: 1.3 },
              Assortment: { value: 4.9, delta: -0.5 },
            },
          ],
        },
      };

    } else if (dynamicKey === "pricing") {
      return {
        trends: {
          context: {
            level: "MRP",
            audience: "Platform",
          },
          rangeOptions: ["Custom", "1M", "3M", "6M", "1Y"],
          defaultRange: "1M",
          timeSteps: ["Daily", "Weekly", "Monthly"],
          defaultTimeStep: "Daily",
          metrics: [
            {
              id: "Discount",
              label: "Discount",
              color: "#6366F1",
              axis: "right",
              default: true,
            },
            {
              id: "PPU",
              label: `PPU (${currencySymbol})`,
              color: "#14B8A6",
              axis: "left",
              default: true,
            },
            {
              id: "PPG",
              label: `PPG (${currencySymbol})`,
              color: "#06B6D4",
              axis: "left",
              default: true,
            },
            {
              id: "ASP",
              label: `Avg Selling Price (${currencySymbol})`,
              color: "#8B5CF6",
              axis: "left",
              default: false,
            },
            {
              id: "MRP",
              label: `MRP (${currencySymbol})`,
              color: "#F59E0B",
              axis: "left",
              default: false,
            },
          ],
          points: [
            { date: "06 Sep'25", Discount: 10.2, PPU: 178, PPG: 1.78, PricePerUnit: 178, ASP: 190, MRP: 205 },
            { date: "10 Sep'25", Discount: 11.4, PPU: 175, PPG: 1.75, PricePerUnit: 175, ASP: 188, MRP: 205 },
            { date: "15 Sep'25", Discount: 12.8, PPU: 172, PPG: 1.72, PricePerUnit: 172, ASP: 186, MRP: 205 },
            { date: "20 Sep'25", Discount: 14.5, PPU: 169, PPG: 1.69, PricePerUnit: 169, ASP: 182, MRP: 205 },
            { date: "25 Sep'25", Discount: 13.2, PPU: 174, PPG: 1.74, PricePerUnit: 174, ASP: 185, MRP: 205 },
            { date: "30 Sep'25", Discount: 11.9, PPU: 177, PPG: 1.77, PricePerUnit: 177, ASP: 189, MRP: 205 },
            { date: "04 Oct'25", Discount: 12.4, PPU: 185, PPG: 1.85, PricePerUnit: 185, ASP: 198, MRP: 215 },
          ].map((p, idx) => ({
            ...p,
            Discount: applyVar(p.Discount, idx),
            PPU: applyVar(p.PPU, idx),
            PPG: applyVar(p.PPG, idx),
            PricePerUnit: applyVar(p.PricePerUnit, idx),
            ASP: applyVar(p.ASP, idx),
            MRP: applyVar(p.MRP, idx),
          })),
        },

        compareSkus: {
          context: { level: "MRP" },
          rangeOptions: ["Custom", "1M", "3M", "6M", "1Y"],
          defaultRange: "1M",
          timeSteps: ["Daily", "Weekly", "Monthly"],
          defaultTimeStep: "Daily",
          metrics: [
            { id: "Discount", label: "Discount", color: "#6366F1", default: true },
            { id: "PPU", label: "PPU", color: "#14B8A6", default: true },
            { id: "PPG", label: "PPG", color: "#06B6D4", default: true },
            { id: "ASP", label: "ASP", color: "#8B5CF6", default: false },
            { id: "MRP", label: "MRP", color: "#F59E0B", default: false },
          ],
          x: COMPARE_X,
          trendsBySku: {
            1: COMPARE_X.map(x => ({ x, Discount: applyVar(12, x), PPU: applyVar(180, x), PPG: applyVar(1.8, x), PricePerUnit: applyVar(180, x), ASP: applyVar(195, x), MRP: applyVar(210, x) })),
            2: COMPARE_X.map(x => ({ x, Discount: applyVar(14, x), PPU: applyVar(172, x), PPG: applyVar(1.72, x), PricePerUnit: applyVar(172, x), ASP: applyVar(188, x), MRP: applyVar(205, x) })),
            3: COMPARE_X.map(x => ({ x, Discount: applyVar(10, x), PPU: applyVar(190, x), PPG: applyVar(1.9, x), PricePerUnit: applyVar(190, x), ASP: applyVar(200, x), MRP: applyVar(220, x) })),
          },
        },

        competition: {
          context: { level: "MRP", region: "All × Cities" },
          tabs: ["Brands", "SKUs"],
          periodToggle: { primary: "MTD", compare: "Previous Month" },
          columns: [
            { id: "brand", label: "Brand", type: "text" },
            { id: "Discount", label: "Discount", type: "metric" },
            { id: "PPU", label: "PPU", type: "metric" },
            { id: "PPG", label: "PPG", type: "metric" },
            { id: "ASP", label: "ASP", type: "metric" },
            { id: "MRP", label: "MRP", type: "metric" },
          ],
          brands: BRAND_OPTIONS.map((b, i) => ({
            brand: b,
            Discount: { value: applyVar(10 + i * 1.5), delta: i % 2 === 0 ? 1.2 : -0.8 },
            PPU: { value: applyVar(175 + i * 5), delta: i % 2 === 0 ? 2.5 : -3.0 },
            PPG: { value: applyVar(1.75 + i * 0.05), delta: i % 2 === 0 ? 0.02 : -0.03 },
            PricePerUnit: { value: applyVar(175 + i * 5), delta: i % 2 === 0 ? 2.5 : -3.0 },
            ASP: { value: applyVar(190 + i * 8), delta: i % 2 === 0 ? 3.5 : -2.1 },
            MRP: { value: applyVar(210 + i * 10), delta: i % 2 === 0 ? 1.5 : -1.0 },
          })),
        },
      };
    } else if (dynamicKey === "marketshare") {
      return {
        trends: {
          context: {
            level: "MRP",
            audience: "Platform",
          },
          rangeOptions: ["Custom", "1M", "3M", "6M", "1Y"],
          defaultRange: "1M",
          timeSteps: ["Daily", "Weekly", "Monthly"],
          defaultTimeStep: "Daily",
          metrics: [
            {
              id: "MWMarketShare",
              label: "MW Market Share%",
              color: "#14B8A6",
              axis: "right",
              default: true,
            },
            {
              id: "MWSales",
              label: "MW Estimated Sales",
              color: "#F43F5E",
              axis: "left",
              default: false,
            },
            {
              id: "MLMarketShare",
              label: "ML Market Share%",
              color: "#8B5CF6",
              axis: "right",
              default: false,
            },
            {
              id: "MLSales",
              label: "ML Sales (Cr)",
              color: "#F97316",
              axis: "left",
              default: false,
            },
          ],
          points: [
            { date: "06 Sep'25", CategorySize: 210, MWMarketShare: 3.2, MWSales: 6.7, MLMarketShare: 35.0, MLSales: 73.5 },
            { date: "10 Sep'25", CategorySize: 215, MWMarketShare: 3.1, MWSales: 6.5, MLMarketShare: 34.5, MLSales: 74.2 },
            { date: "15 Sep'25", CategorySize: 218, MWMarketShare: 3.3, MWSales: 7.2, MLMarketShare: 35.2, MLSales: 76.8 },
            { date: "20 Sep'25", CategorySize: 220, MWMarketShare: 3.1, MWSales: 6.9, MLMarketShare: 35.1, MLSales: 77.5 },
            { date: "25 Sep'25", CategorySize: 225, MWMarketShare: 3.4, MWSales: 7.6, MLMarketShare: 34.8, MLSales: 78.4 },
            { date: "30 Sep'25", CategorySize: 228, MWMarketShare: 3.2, MWSales: 7.3, MLMarketShare: 35.5, MLSales: 80.9 },
            { date: "04 Oct'25", CategorySize: 232, MWMarketShare: 3.5, MWSales: 8.1, MLMarketShare: 36.0, MLSales: 83.5 },
          ].map((p, idx) => ({
            ...p,
            MWMarketShare: applyVar(p.MWMarketShare, idx),
            MWSales: applyVar(p.MWSales, idx),
            MLMarketShare: applyVar(p.MLMarketShare, idx),
            MLSales: applyVar(p.MLSales, idx),
          })),
        },

        compareSkus: {
          context: { level: "MRP" },
          rangeOptions: ["Custom", "1M", "3M", "6M", "1Y"],
          defaultRange: "1M",
          timeSteps: ["Daily", "Weekly", "Monthly"],
          defaultTimeStep: "Daily",
          metrics: [
            { id: "MWMarketShare", label: "MW Market Share%", color: "#14B8A6", default: true },
            { id: "MWSales", label: "MW Estimated Sales", color: "#F43F5E", default: false },
            { id: "MLMarketShare", label: "ML Market Share%", color: "#8B5CF6", default: false },
            { id: "MLSales", label: "ML Sales (Cr)", color: "#F97316", default: false },
          ],
          x: COMPARE_X,
          trendsBySku: {
            1: COMPARE_X.map(x => ({ x, MWMarketShare: applyVar(3.1, x), MWSales: applyVar(6.9, x), MLMarketShare: applyVar(35.2, x), MLSales: applyVar(77.5, x) })),
            2: COMPARE_X.map(x => ({ x, MWMarketShare: applyVar(2.8, x), MWSales: applyVar(5.3, x), MLMarketShare: applyVar(33.8, x), MLSales: applyVar(64.2, x) })),
            3: COMPARE_X.map(x => ({ x, MWMarketShare: applyVar(3.6, x), MWSales: applyVar(9.0, x), MLMarketShare: applyVar(36.1, x), MLSales: applyVar(90.2, x) })),
          },
        },

        competition: {
          context: { level: "MRP", region: "All × Platforms" },
          tabs: ["Brands", "SKUs"],
          periodToggle: { primary: "MTD", compare: "Previous Month" },
          columns: [
            { id: "brand", label: "Brand", type: "text" },
            { id: "MWMarketShare", label: "MW Market Share%", type: "metric" },
            { id: "MWSales", label: "MW Estimated Sales", type: "metric" },
            { id: "MLMarketShare", label: "ML Market Share%", type: "metric" },
            { id: "MLSales", label: "ML Sales (Cr)", type: "metric" },
          ],
          brands: BRAND_OPTIONS.map((b, i) => ({
            brand: b,
            CategorySize: { value: applyVar(180 + i * 20), delta: i % 2 === 0 ? 12.5 : -8.3 },
            MWMarketShare: { value: applyVar(2.5 + i * 0.4), delta: i % 2 === 0 ? 0.3 : -0.5 },
            MWSales: { value: applyVar(5.0 + i * 1.2), delta: i % 2 === 0 ? 1.8 : -1.1 },
            MLMarketShare: { value: applyVar(30 + i * 2), delta: i % 2 === 0 ? 2.1 : -1.6 },
            MLSales: { value: applyVar(60 + i * 10), delta: i % 2 === 0 ? 8.5 : -5.2 },
          })),
        },
      };
    } else {
      return {
        /* =====================================================================
       TRENDS (MAIN LINE CHART)
    ===================================================================== */
        trends: {
          context: {
            level: "MRP",
            audience: "Platform",
          },

          rangeOptions: ["Custom", "1M", "3M", "6M", "1Y"],
          defaultRange: "1M",

          timeSteps: ["Daily", "Weekly", "Monthly"],
          defaultTimeStep: "Daily",

          metrics: [
            { id: "Offtake", label: "Offtake", color: "#0891B2", axis: "left", default: true },
            {
              id: "Spend",
              label: "Spend",
              color: "#DC2626",
              axis: "left",
              default: true,
            },
            {
              id: "ROAS",
              label: "ROAS",
              color: "#16A34A",
              axis: "right",
              default: true,
            },
            {
              id: "InorgSales",
              label: "Inorg Sales",
              color: "#7C3AED",
              axis: "left",
            },
            {
              id: "QuantitySold",
              label: "Quantity Sold",
              color: "#0EA5E9",
              axis: "quantity",
            },
            {
              id: "Conversion",
              label: "Conversion",
              color: "#F97316",
              axis: "right",
            },
            {
              id: "Availability",
              label: "Availability",
              color: "#22C55E",
              axis: "right",
            },
            { id: "SOS", label: "SOS", color: "#A855F7", axis: "right" },
            { id: "MarketShare", label: "Market Share", color: "#9333EA", axis: "right" },
            { id: "Discount", label: "Discount", color: "#06B6D4", axis: "right" },
            { id: "CPM", label: "CPM", color: "#64748B", axis: "left" },
            { id: "CPC", label: "CPC", color: "#475569", axis: "left" },
          ],

          points: [
            {
              date: "06 Sep'25",
              Discount: 12.5,
              Offtake: 57,
              Spend: 18.4,
              ROAS: 7.1,
              InorgSales: 21,
              Conversion: 3.4,
              Availability: 84,
              SOS: 42,
              CPM: 146,
              CPC: 9.6,
            },
            {
              date: "08 Sep'25",
              Offtake: 49,
              Spend: 20.1,
              ROAS: 6.2,
              InorgSales: 17,
              Conversion: 2.9,
              Availability: 79,
              SOS: 38,
              CategorySize: 22.8,
              MarketShare: 16.9,
              PromoMyBrand: 14.8,
              PromoCompete: 11.2,
              CPM: 162,
              CPC: 10.8,
            },
            {
              date: "10 Sep'25",
              Offtake: 52,
              Spend: 17.8,
              ROAS: 6.9,
              InorgSales: 19,
              Conversion: 3.2,
              Availability: 78,
              SOS: 40,
              CategorySize: 23.5,
              MarketShare: 17.2,
              PromoMyBrand: 11.9,
              PromoCompete: 9.3,
              CPM: 142,
              CPC: 9.2,
            },
            {
              date: "13 Sep'25",
              Offtake: 44,
              Spend: 21.4,
              ROAS: 5.8,
              InorgSales: 15,
              Conversion: 2.6,
              Availability: 72,
              SOS: 35,
              CategorySize: 21.7,
              MarketShare: 16.1,
              PromoMyBrand: 15.6,
              PromoCompete: 12.9,
              CPM: 171,
              CPC: 11.6,
            },
            {
              date: "16 Sep'25",
              Offtake: 51,
              Spend: 16.9,
              ROAS: 7.3,
              InorgSales: 22,
              Conversion: 3.5,
              Availability: 82,
              SOS: 43,
              CategorySize: 24.8,
              MarketShare: 18.0,
              PromoMyBrand: 10.8,
              PromoCompete: 8.6,
              CPM: 138,
              CPC: 8.9,
            },
            {
              date: "18 Sep'25",
              Offtake: 47,
              Spend: 19.7,
              ROAS: 6.4,
              InorgSales: 18,
              Conversion: 3.0,
              Availability: 76,
              SOS: 39,
              CategorySize: 23.1,
              MarketShare: 16.8,
              PromoMyBrand: 13.9,
              PromoCompete: 10.7,
              CPM: 155,
              CPC: 10.3,
            },
            {
              date: "20 Sep'25",
              Offtake: 56,
              Spend: 19.6,
              ROAS: 7.4,
              InorgSales: 24,
              Conversion: 3.6,
              Availability: 85,
              SOS: 45,
              CategorySize: 25.6,
              MarketShare: 18.9,
              PromoMyBrand: 14.6,
              PromoCompete: 10.5,
              CPM: 151,
              CPC: 10.1,
            },
            {
              date: "23 Sep'25",
              Offtake: 42,
              Spend: 22.8,
              ROAS: 5.5,
              InorgSales: 14,
              Conversion: 2.4,
              Availability: 70,
              SOS: 33,
              CategorySize: 21.2,
              MarketShare: 15.6,
              PromoMyBrand: 16.8,
              PromoCompete: 13.5,
              CPM: 178,
              CPC: 12.2,
            },
            {
              date: "26 Sep'25",
              Offtake: 50,
              Spend: 17.2,
              ROAS: 7.0,
              InorgSales: 20,
              Conversion: 3.3,
              Availability: 81,
              SOS: 41,
              CategorySize: 24.1,
              MarketShare: 17.7,
              PromoMyBrand: 11.6,
              PromoCompete: 9.1,
              CPM: 144,
              CPC: 9.4,
            },
            {
              date: "30 Sep'25",
              Offtake: 58,
              Spend: 18.9,
              ROAS: 7.8,
              InorgSales: 26,
              Conversion: 3.9,
              Availability: 87,
              SOS: 47,
              CategorySize: 26.2,
              MarketShare: 19.4,
              PromoMyBrand: 13.2,
              PromoCompete: 9.7,
              CPM: 148,
              CPC: 9.0,
            },
          ].map((p, idx) => ({
            ...p,
            Discount: applyVar(p.Discount || p.PromoMyBrand || 10, idx),
            Spend: applyVar(p.Spend, idx),
            ROAS: applyVar(p.ROAS, idx),
            InorgSales: applyVar(p.InorgSales, idx),
            DspSales: applyVar(p.DspSales, idx),
            Conversion: applyVar(p.Conversion, idx),
            Availability: applyVar(p.Availability, idx),
            SOS: applyVar(p.SOS, idx),
            MarketShare: applyVar(p.MarketShare, idx),
          })),
        },

        /* =====================================================================
        COMPARE SKUs
        ===================================================================== */
        compareSkus: {
          context: { level: "MRP" },

          rangeOptions: ["Custom", "1M", "3M", "6M", "1Y"],
          defaultRange: "1M",

          timeSteps: ["Daily", "Weekly", "Monthly"],
          defaultTimeStep: "Weekly",

          metrics: [
            { id: "Spend", label: "Spend", color: "#DC2626", default: true },
            { id: "ROAS", label: "ROAS", color: "#16A34A", default: true },
            { id: "CategoryShare", label: "Category Share", color: "#EC4899" },
            { id: "MarketShare", label: "Market Share", color: "#9333EA" },
            { id: "Discount", label: "Discount", color: "#06B6D4" },
            { id: "Conversion", label: "Conversion", color: "#F97316" },
          ],

          x: ["W1", "W2", "W3", "W4"],

          trendsBySku: {
            1: [
              {
                x: "W1",
                Offtake: 54,
                Spend: 4.2,
                ROAS: 6.8,
                CategoryShare: 23.8,
                MarketShare: 17.6,
                Conversion: 3.2,
              },
              {
                x: "W2",
                Offtake: 55,
                Spend: 4.5,
                ROAS: 7.0,
                CategoryShare: 24.2,
                MarketShare: 17.9,
                Conversion: 3.3,
              },
              {
                x: "W3",
                Offtake: 56,
                Spend: 4.8,
                ROAS: 7.2,
                CategoryShare: 24.5,
                MarketShare: 18.1,
                Conversion: 3.4,
              },
              {
                x: "W4",
                Offtake: 57,
                Spend: 5.0,
                ROAS: 7.4,
                CategoryShare: 24.9,
                MarketShare: 18.4,
                Conversion: 3.5,
              },
            ].map(p => ({
              ...p,
              Spend: applyVar(p.Spend),
              ROAS: applyVar(p.ROAS),
              CategoryShare: applyVar(p.CategoryShare),
              MarketShare: applyVar(p.MarketShare),
              Conversion: applyVar(p.Conversion),
            })),
          },
        },

        /* =====================================================================
        COMPETITION TABLE
        ===================================================================== */
        competition: {
          context: {
            level: "MRP",
            region: "All × Chennai",
          },

          tabs: ["Brands", "SKUs"],

          periodToggle: {
            primary: "MTD",
            compare: "Previous Month",
          },

          columns: [
            { id: "brand", label: "Brand / SKU", type: "text" },
            { id: "SOS", label: "SOS", type: "metric" },
            { id: "CategoryShare", label: "Category Share", type: "metric" },
            { id: "MarketShare", label: "Market Share", type: "metric" },
            { id: "OSA", label: "OSA", type: "metric" },
            { id: "Discount", label: "Discount", type: "metric" },
            { id: "PPU", label: "PPU", type: "metric" },
            { id: "PPG", label: "PPG", type: "metric" },
            { id: "ASP", label: "ASP", type: "metric" },
            { id: "MRP", label: "MRP", type: "metric" },
            { id: "RPI", label: "RPI", type: "metric" },
          ],

          brands: BRAND_OPTIONS.map((b, i) => ({
            brand: b,
            SOS: { value: applyVar(40 + i * 2, b), delta: 1.5 },
            CategoryShare: { value: applyVar(20 + i, b), delta: 1.2 },
            MarketShare: { value: applyVar(15 + i, b), delta: 0.8 },
            OSA: { value: applyVar(85 + i * 0.5, b), delta: 0.3 },
            Discount: { value: applyVar(10 + i * 0.2, b), delta: -0.5 },
            PPU: { value: applyVar(50 + i * 2, b), delta: 1.0 },
            PPG: { value: applyVar(0.5 + i * 0.02, b), delta: 0.01 },
            PricePerUnit: { value: applyVar(50 + i * 2, b), delta: 1.0 },
            ASP: { value: applyVar(45 + i * 1.5, b), delta: 0.8 },
            MRP: { value: applyVar(55 + i * 2, b), delta: 1.0 },
            RPI: { value: applyVar(1.2 + i * 0.05, b), delta: 0.02 },
          })),
        },
      };
    }
    return { trends: {}, compareSkus: {}, competition: {} };
  }, [dynamicKey, selectedPlatform, brandOptions]); // end useMemo

  useLayoutEffect(() => {
    allSetTrendMeta((prev) => ({
      ...prev,
      context: { ...prev.context, audience: "Platform" },
    }));
    setShowPlatformPills(true);
  }, []);

  // Update starting states once DASHBOARD_DATA is ready
  useEffect(() => {
    if (DASHBOARD_DATA.trends?.defaultRange && range === "1M") {
      setRange(DASHBOARD_DATA.trends.defaultRange);
    }
    if (DASHBOARD_DATA.trends?.defaultTimeStep && timeStep === "Daily") {
      setTimeStep(DASHBOARD_DATA.trends.defaultTimeStep);
    }

    // Set default active metrics based on dynamicKey and the DASHBOARD_DATA config
    if (activeMetrics.length === 0) {
      if (dynamicKey === 'availability') {
        setActiveMetrics(isEcom ? ['Osa'] : ['Osa', 'Listing']);
      } else if (DASHBOARD_DATA.trends?.metrics) {
        const hidePricingPpuPpg = dynamicKey === 'pricing' && isPrestigeAccount();
        setActiveMetrics(
          DASHBOARD_DATA.trends.metrics
            .filter(m => m.default && !(hidePricingPpuPpg && (m.id === 'PPU' || m.id === 'PPG')))
            .map(m => m.id)
        );
      }
    }
  }, [DASHBOARD_DATA, dynamicKey, open, isEcom]);

  // Sync active metrics: remove Listing/CPM/CPC based on platform and PPU/PPG for Prestige pricing
  useEffect(() => {
    const hidePricingPpuPpg = dynamicKey === 'pricing' && isPrestigeAccount();
    setActiveMetrics(prev => {
      let newMetrics = [...prev];
      if (isEcom && newMetrics.includes('Listing')) newMetrics = newMetrics.filter(m => m !== 'Listing');
      if (isEcom && newMetrics.includes('CPM')) newMetrics = newMetrics.filter(m => m !== 'CPM');
      if (isQcom && newMetrics.includes('CPC')) newMetrics = newMetrics.filter(m => m !== 'CPC');
      if (hidePricingPpuPpg) newMetrics = newMetrics.filter(m => m !== 'PPU' && m !== 'PPG');
      if (newMetrics.length !== prev.length) return newMetrics;
      return prev;
    });
  }, [isEcom, isQcom, dynamicKey]);

  // Note: PM metrics (Spend, Conversion, ROAS, CPC) are now always visible.
  // When SKU is selected, the backend sources these from rb_pdp_olap instead of rb_pm_olap.


  const platformRef = useRef(null);

  useEffect(() => {
    function handleClickOutside(e) {
      // do nothing
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  const trendMetaRaw = DASHBOARD_DATA.trends || { metrics: [], points: [] };

  // PM metrics are always visible - backend routes SKU-level data from rb_pdp_olap
  const isPrestige = isPrestigeAccount();
  const isPricingPrestigeHidden = useCallback(
    (m) => dynamicKey === "pricing" && isPrestige && (m?.id === "PPU" || m?.id === "PPG"),
    [dynamicKey, isPrestige]
  );
  const trendMeta = trendMetaRaw;

  // ===================== SORT TREND METRICS BY AVAILABILITY =====================
  // Available metrics (based on table availability) come FIRST;
  // Unavailable metrics (N/A) come LAST.
  const sortedTrendMetrics = useMemo(() => {
    if (!trendMeta?.metrics) return [];

    const filtered = trendMeta.metrics.filter((m) => {
      if (isPrestige && (isPrestigeHiddenKpi(m.id) || isPrestigeHiddenKpi(m.label))) return false;
      if (isPricingPrestigeHidden(m)) return false;
      if (isEcom && m.id === "Listing") return false;
      if (isEcom && m.id === "CPM") return false;
      if (isQcom && m.id === "CPC") return false;
      return true;
    });

    const PER_KPI_AVAILABILITY_KEY = {
      Offtake: 'Offtake', Offtakes: 'Offtake', offtake: 'Offtake',
      QuantitySold: 'QuantitySold', Quantity_Sold: 'QuantitySold', quantitySold: 'QuantitySold', Quantity: 'QuantitySold', QtySold: 'QuantitySold',
      Availability: 'Availability', Osa: 'Availability', osa: 'Availability',
      Discount: 'Discount', discount: 'Discount', 'Promo-My': 'Discount', PromoMyBrand: 'Discount',
      Assortment: 'Assortment', Listing: 'Assortment',
    };

    const mapped = filtered.map((m) => {
      let sourceGroup = KPI_SOURCE_MAP[m.id];
      if (dynamicKey !== "pricing" && (m.id === "Discount" || m.id === "discount")) {
        sourceGroup = "pdp";
      }
      const perKpiKey = dynamicKey !== "pricing" ? PER_KPI_AVAILABILITY_KEY[m.id] : undefined;
      const availVal = perKpiKey && kpiAvailability && kpiAvailability[perKpiKey] !== undefined
        ? kpiAvailability[perKpiKey]
        : (kpiAvailability && sourceGroup ? kpiAvailability[sourceGroup] : undefined);
      const isMetricNA = availVal !== undefined ? !availVal : false;
      return { ...m, isMetricNA };
    });

    const available = mapped.filter((m) => !m.isMetricNA);
    const unavailable = mapped.filter((m) => m.isMetricNA);

    return [...available, ...unavailable];
  }, [trendMeta?.metrics, isEcom, isQcom, dynamicKey, kpiAvailability, isPrestige, isPricingPrestigeHidden]);

  // Auto-sync active metrics: ensure unavailable (N/A) metrics are removed from active selection
  // and at least one available metric is active so the chart does not open blank
  useEffect(() => {
    if (!kpiAvailability || !sortedTrendMetrics || sortedTrendMetrics.length === 0) return;
    const available = sortedTrendMetrics.filter((m) => !m.isMetricNA);
    if (available.length === 0) return;

    setActiveMetrics((prev) => {
      if (prev.length === 0) return [available[0].id];
      const validActive = prev.filter((id) => available.some((m) => m.id === id));
      if (validActive.length === 0) {
        return [available[0].id];
      }
      return validActive;
    });
  }, [kpiAvailability, sortedTrendMetrics]);

  const compMeta = DASHBOARD_DATA.competition || {};
  const rawCompareMeta = DASHBOARD_DATA.compareSkus || {};
  const compareMeta = useMemo(() => {
    if (!rawCompareMeta.metrics) return rawCompareMeta;
    if (!isPrestige) return rawCompareMeta;
    return {
      ...rawCompareMeta,
      metrics: rawCompareMeta.metrics.filter(m => !isPrestigeHiddenKpi(m.id) && !isPrestigeHiddenKpi(m.label) && !isPricingPrestigeHidden(m))
    };
  }, [rawCompareMeta, isPrestige, isPricingPrestigeHidden]);

  // ⭐ Auto-select first SKU + only Osa when opening Compare SKUs first time
  useEffect(() => {
    if (view === "compare skus" && !compareInitialized) {
      const firstSku = SKU_DATA && SKU_DATA.length > 0 ? SKU_DATA[0] : null;
      if (firstSku) {
        setSelectedCompareSkus([firstSku]);
      }
      setActiveMetrics(["Osa"]);
      setCompareInitialized(true);
    }
  }, [view, compareInitialized]);

  // Sync active metrics when drawer opens from a specific RCA block
  useEffect(() => {
    if (open && selectedColumn && trendMeta?.metrics) {
      const normalizedQuery = selectedColumn.toLowerCase().trim();
      // Try to find a metric that matches
      const targetMetric = trendMeta.metrics.find(m =>
        !isPricingPrestigeHidden(m) &&
        (m.label.toLowerCase().includes(normalizedQuery) ||
        m.id.toLowerCase().includes(normalizedQuery))
      );

      if (targetMetric) {
        setActiveMetrics([targetMetric.id]);
      }
    }
  }, [open, selectedColumn, trendMeta?.metrics, isPricingPrestigeHidden]);

  const trendPoints = useMemo(() => {
    if (!trendMeta.points || trendMeta.points.length === 0) return [];
    const enriched = trendMeta.points.map((p) => ({
      ...p,
      _dateObj: parseTrendDate(p.date),
    }));
    const sorted = [...enriched].sort(
      (a, b) => a._dateObj.getTime() - b._dateObj.getTime()
    );

    if (range === "Custom" || !RANGE_TO_DAYS[range]) {
      return sorted.map(({ _dateObj, ...rest }) => rest);
    }

    const maxDate = sorted[sorted.length - 1]?._dateObj;
    if (!maxDate) return sorted.map(({ _dateObj, ...rest }) => rest);

    const days = RANGE_TO_DAYS[range];
    const filtered = sorted.filter((p) => {
      const diffMs = maxDate.getTime() - p._dateObj.getTime();
      const diffDays = diffMs / (1000 * 60 * 60 * 24);
      return diffDays <= days;
    });

    return filtered.map(({ _dateObj, ...rest }) => rest);
  }, [trendMeta, range]);

  const isPidiliteLacsScope = isPidiliteAccount() && (dynamicKey === "platform_overview_tower" || dynamicKey === "availability");
  const isLacsTargetMetric = (nameOrId) => {
    const s = String(nameOrId || '').toLowerCase();
    if (dynamicKey === "availability") {
      return s.includes('offtake') || s.includes('sales') || s.includes('psl');
    }
    return s.includes('offtake') || s.includes('spend') || s.includes('inorg') || s.includes('ad sales') || s.includes('adsales');
  };

  const formatTooltipValue = (val, seriesName) => {
    if (val === undefined || val === null) return 'N/A';

    let formatted = val;
    if (typeof val === 'number') {
      const absVal = Math.abs(val);
      if (isPidiliteLacsScope && isLacsTargetMetric(seriesName)) {
        formatted = formatCurrencyInLacs(val, { prefix: '', trimTrailingZeros: true });
      } else if (absVal >= 10000000) {
        formatted = `${(val / 10000000).toFixed(2).replace(/\.00$/, '')} Cr`;
      } else if (absVal >= 100000) {
        formatted = `${(val / 100000).toFixed(2).replace(/\.00$/, '')} lac`;
      } else if (absVal >= 1000) {
        formatted = `${(val / 1000).toFixed(2).replace(/\.00$/, '')} K`;
      } else {
        formatted = val === 0 ? '0' : val.toFixed(2).replace(/\.00$/, '');
      }
    } else if (val === 0 || val === '0') {
      formatted = '0';
    }

    const sName = (seriesName || '').toLowerCase();
    if (sName.includes('%') || sName.includes('rate') || sName.includes('promo') || sName.includes('discount') || sName.includes('share') || sName.includes('osa') || sName.includes('availability') || sName.includes('sos') || sName.includes('conversion')) {
      return `${formatted}%`;
    }
    if (sName.includes('₹') || sName.includes('aed') || sName.includes('price') || sName.includes('sales') || sName.includes('offtake') || sName.includes('spend') || sName.includes('psl') || sName.includes('cpc') || sName.includes('cpm') || sName.includes('mrp') || sName.includes('asp') || sName.includes('ppu') || sName.includes('ppg')) {
      return `${currencySymbol} ${formatted}`;
    }
    return formatted;
  };

  const createTooltipFormatter = (params) => {
    if (!params || !params.length) return '';
    const validParams = params.filter(param => {
      if (param.value === null || param.value === undefined) return false;
      const formattedValue = formatTooltipValue(param.value, param.seriesName);
      return formattedValue !== 'N/A';
    });
    if (!validParams.length) return '';

    let html = `<div style="font-weight:600;margin-bottom:4px;font-size:13px;color:#374151;">${params[0].axisValue}</div>`;
    validParams.forEach(param => {
      const formattedValue = formatTooltipValue(param.value, param.seriesName);
      html += `
        <div style="display:flex;align-items:center;justify-content:space-between;gap:16px;margin-bottom:4px;">
          <div style="display:flex;align-items:center;gap:6px;">
            <span style="display:inline-block;width:8px;height:8px;border-radius:50%;background-color:${param.color};"></span>
            <span style="font-size:12px;color:#6B7280;">${param.seriesName}</span>
          </div>
          <span style="font-size:13px;font-weight:600;color:#111827;">${formattedValue}</span>
        </div>
      `;
    });
    return html;
  };

  const cleanSeriesData = (arr) => {
    if (!arr || !arr.length) return [];
    const result = [...arr];
    let i = result.length - 1;
    while (i >= 0 && (result[i] === null || result[i] === undefined)) {
      result[i] = null;
      i--;
    }
    return result;
  };

  const trendOption = useMemo(() => {
    const dataSource = (chartData && chartData.length > 0) ? chartData : (['availability', 'pricing', 'marketshare', 'performance_dashboard_tower'].includes(dynamicKey) ? [] : trendPoints);
    const xData = dataSource.map((p) => p.date);

    const metrics = sortedTrendMetrics.length > 0 ? sortedTrendMetrics : (trendMeta.metrics || []);
    // Map active metrics in user selection order so the first chosen KPI always leads
    const activeMetricObjs = activeMetrics
      .map((id) => metrics.find((m) => m.id === id))
      .filter(Boolean)
      .filter((m) => !m.isMetricNA);

    const isQuantityMetric = (m) => {
      if (!m) return false;
      const id = (m.id || "").toLowerCase();
      const label = (m.label || "").toLowerCase();
      return (
        m.axis === "quantity" ||
        id === "quantitysold" ||
        id === "quantity_sold" ||
        id === "qtysold" ||
        id === "quantity" ||
        id === "units" ||
        id === "orders" ||
        label.includes("quantity")
      );
    };

    const isAssortmentMetric = (m) => {
      if (!m) return false;
      const id = (m.id || "").toLowerCase();
      const label = (m.label || "").toLowerCase();
      return m.axis === "assortment" || id === "assortment" || label.includes("assortment");
    };

    const isPercentageMetric = (m) => {
      if (!m) return false;
      if (isQuantityMetric(m) || isAssortmentMetric(m)) return false;
      const id = (m.id || "").toLowerCase();
      const label = (m.label || "").toLowerCase();
      return (
        m.axis === "right" ||
        id.includes("osa") ||
        id.includes("availability") ||
        id.includes("sos") ||
        id.includes("share") ||
        id.includes("discount") ||
        id.includes("conversion") ||
        id.includes("roas") ||
        id.includes("listing") ||
        id.includes("fillrate") ||
        id.includes("promo") ||
        id.includes("rate") ||
        id.includes("bmi") ||
        label.includes("%") ||
        label.includes("share") ||
        label.includes("rate")
      );
    };

    const isCurrencyMetric = (m) => {
      if (!m) return false;
      if (isQuantityMetric(m) || isAssortmentMetric(m) || isPercentageMetric(m)) return false;
      const id = (m.id || "").toLowerCase();
      const label = (m.label || "").toLowerCase();
      return (
        m.axis === "left" ||
        id.includes("sales") ||
        id.includes("offtake") ||
        id.includes("spend") ||
        id.includes("price") ||
        id.includes("ppu") ||
        id.includes("ppg") ||
        id.includes("asp") ||
        id.includes("cpc") ||
        id.includes("cpm") ||
        id.includes("ecp") ||
        id.includes("mrp") ||
        id.includes("psl") ||
        id.includes("revenue") ||
        label.includes("₹") ||
        label.includes("aed") ||
        label.includes("price") ||
        label.includes("ppu") ||
        label.includes("ppg") ||
        label.includes("sales") ||
        label.includes("spend") ||
        label.includes("offtake")
      );
    };

    const getMetricCategory = (m) => {
      if (!m) return "number";
      if (isQuantityMetric(m)) return "quantity";
      if (isAssortmentMetric(m)) return "assortment";
      if (isPercentageMetric(m)) return "percentage";
      if (isCurrencyMetric(m)) {
        if (isPidiliteLacsScope && (isLacsTargetMetric(m.id) || isLacsTargetMetric(m.label))) {
          return "currency_lacs";
        }
        return "currency";
      }
      return "number";
    };

    const getAxisFormatter = (cat) => {
      if (cat === "percentage") {
        return (value) => `${parseFloat(Number(value).toFixed(2))} %`;
      }
      if (cat === "currency_lacs") {
        return (value) => {
          const prefix = currencySymbol ? `${currencySymbol} ` : "₹ ";
          const val = Number(value);
          if (isNaN(val)) return value;
          return `${prefix}${formatCurrencyInLacs(val, { prefix: '', trimTrailingZeros: true })}`;
        };
      }
      if (cat === "currency") {
        return (value) => {
          const prefix = currencySymbol ? `${currencySymbol} ` : "₹ ";
          const val = Number(value);
          if (isNaN(val)) return value;
          const absVal = Math.abs(val);
          if (absVal >= 10000000) return `${prefix}${(val / 10000000).toFixed(2).replace(/\.?0+$/, '')} Cr`;
          if (absVal >= 100000) return `${prefix}${(val / 100000).toFixed(2).replace(/\.?0+$/, '')} lac`;
          if (absVal >= 1000) return `${prefix}${(val / 1000).toFixed(2).replace(/\.?0+$/, '')} K`;
          return `${prefix}${parseFloat(val.toFixed(2))}`;
        };
      }
      if (cat === "quantity" || cat === "assortment") {
        return (value) => {
          const val = Number(value);
          if (isNaN(val)) return value;
          const absVal = Math.abs(val);
          if (absVal >= 10000000) return `${(val / 10000000).toFixed(2).replace(/\.?0+$/, '')} Cr`;
          if (absVal >= 1000000) return `${(val / 1000000).toFixed(2).replace(/\.?0+$/, '')} M`;
          if (absVal >= 1000) return `${(val / 1000).toFixed(2).replace(/\.?0+$/, '')} K`;
          return `${parseFloat(val.toFixed(2))}`;
        };
      }
      return (value) => `${parseFloat(Number(value).toFixed(2))}`;
    };

    // Determine Y-Axes dynamically:
    // 1 KPI: Left axis for metric 0
    // 2 KPIs: Left axis for metric 0, Right axis for metric 1 (each independent)
    // 3+ KPIs: Each distinct category (Quantity, Currency, Percentage, Assortment) gets its own axis
    let yAxis = [];
    let getMetricAxisIndex;

    if (activeMetricObjs.length === 0) {
      yAxis = [
        {
          type: "value",
          position: "left",
          show: true,
          axisLine: { show: false },
          axisTick: { show: false },
          splitLine: { show: true, lineStyle: { color: "#F3F4F6" } },
          axisLabel: { color: "#000000", fontSize: 11 }
        }
      ];
      getMetricAxisIndex = () => 0;
    } else if (activeMetricObjs.length === 1) {
      const cat = getMetricCategory(activeMetricObjs[0]);
      yAxis = [
        {
          type: "value",
          position: "left",
          show: true,
          axisLine: { show: false },
          axisTick: { show: false },
          splitLine: { show: true, lineStyle: { color: "#F3F4F6" } },
          min: (value) => (value.min < 0 ? Math.floor(value.min * 1.1) : 0),
          axisLabel: {
            color: "#000000",
            fontSize: 11,
            formatter: getAxisFormatter(cat)
          }
        }
      ];
      getMetricAxisIndex = () => 0;
    } else if (activeMetricObjs.length === 2) {
      const cat0 = getMetricCategory(activeMetricObjs[0]);
      const cat1 = getMetricCategory(activeMetricObjs[1]);
      yAxis = [
        {
          type: "value",
          position: "left",
          show: true,
          axisLine: { show: false },
          axisTick: { show: false },
          splitLine: { show: true, lineStyle: { color: "#F3F4F6" } },
          min: (value) => (value.min < 0 ? Math.floor(value.min * 1.1) : 0),
          axisLabel: {
            color: "#000000",
            fontSize: 11,
            formatter: getAxisFormatter(cat0)
          }
        },
        {
          type: "value",
          position: "right",
          show: true,
          axisLine: { show: false },
          axisTick: { show: false },
          splitLine: { show: false },
          min: (value) => (value.min < 0 ? Math.floor(value.min * 1.1) : 0),
          axisLabel: {
            color: "#000000",
            fontSize: 11,
            formatter: getAxisFormatter(cat1)
          }
        }
      ];
      getMetricAxisIndex = (m, idx) => idx;
    } else {
      // 3 or more metrics selected:
      // Group distinct categories in order of appearance
      const activeCats = [];
      activeMetricObjs.forEach((m) => {
        const c = getMetricCategory(m);
        if (!activeCats.includes(c)) activeCats.push(c);
      });

      // Assign axes for each distinct category:
      // Cat 0: Left (offset 0)
      // Cat 1: Right (offset 0)
      // Cat 2: Right (offset 70)
      // Cat 3: Left (offset 60)
      yAxis = activeCats.map((cat, idx) => {
        const isLeft = idx === 0 || idx === 3;
        const offset = idx === 2 ? 70 : idx === 3 ? 60 : 0;
        return {
          type: "value",
          position: isLeft ? "left" : "right",
          offset: offset,
          show: true,
          axisLine: { show: offset > 0, lineStyle: { color: "#CBD5E1" } },
          axisTick: { show: offset > 0, lineStyle: { color: "#CBD5E1" } },
          splitLine: { show: idx === 0, lineStyle: { color: "#F3F4F6" } },
          min: (value) => (value.min < 0 ? Math.floor(value.min * 1.1) : 0),
          axisLabel: {
            color: "#000000",
            fontSize: 11,
            formatter: getAxisFormatter(cat)
          }
        };
      });

      getMetricAxisIndex = (m) => {
        const c = getMetricCategory(m);
        const idx = activeCats.indexOf(c);
        return idx >= 0 ? idx : 0;
      };
    }

    // Grid margins based on active axes on left & right:
    const leftAxesCount = yAxis.filter((ax) => ax.position === "left").length;
    const rightAxesCount = yAxis.filter((ax) => ax.position === "right").length;
    const isCatCurrency = (cat) => cat === "currency" || cat === "currency_lacs";

    let hasCurrencyLeft = false;
    let hasCurrencyRight = false;
    if (activeMetricObjs.length === 1) {
      hasCurrencyLeft = isCatCurrency(getMetricCategory(activeMetricObjs[0]));
    } else if (activeMetricObjs.length === 2) {
      hasCurrencyLeft = isCatCurrency(getMetricCategory(activeMetricObjs[0]));
      hasCurrencyRight = isCatCurrency(getMetricCategory(activeMetricObjs[1]));
    } else {
      const activeCats = [];
      activeMetricObjs.forEach((m) => {
        const c = getMetricCategory(m);
        if (!activeCats.includes(c)) activeCats.push(c);
      });
      hasCurrencyLeft = isCatCurrency(activeCats[0]) || (activeCats.length >= 4 && isCatCurrency(activeCats[3]));
      hasCurrencyRight = (activeCats.length >= 2 && isCatCurrency(activeCats[1])) || (activeCats.length >= 3 && isCatCurrency(activeCats[2]));
    }

    let gridLeft = leftAxesCount > 1 ? 120 : (hasCurrencyLeft ? 70 : 55);
    let gridRight = rightAxesCount > 1 ? 140 : rightAxesCount === 1 ? (hasCurrencyRight ? 75 : 60) : 25;

    const series = [];
    activeMetricObjs.forEach((m, idx) => {
      const yAxisIndex = getMetricAxisIndex(m, idx);

      series.push({
        name: m.label,
        type: "line",
        smooth: true,
        symbol: "circle",
        symbolSize: 6,
        showSymbol: true,
        yAxisIndex: yAxisIndex,
        lineStyle: { width: 2 },
        emphasis: { focus: "series" },
        data: cleanSeriesData(
          dataSource.map(
            (p) =>
              p[m.id] ??
              (isQuantityMetric(m)
                ? (p.QuantitySold ?? p.quantitySold ?? p.Quantity_Sold ?? p.QtySold ?? p.Quantity)
                : null) ??
              null
          )
        ),
        itemStyle: { color: m.color },
      });
    });

    return {
      grid: { left: gridLeft, right: gridRight, top: 32, bottom: 40 },
      tooltip: { trigger: "axis", formatter: createTooltipFormatter },
      xAxis: {
        type: "category",
        data: xData,
        boundaryGap: false,
        axisLine: { lineStyle: { color: "#E5E7EB" } },
        axisLabel: { fontSize: 11 },
      },
      yAxis,
      legend: { show: false },
      series,
    };
  }, [trendMeta, activeMetrics, trendPoints, chartData, currencySymbol, dynamicKey, sortedTrendMetrics]);
  // Compare SKUs chart option (multi-KPI, multi-SKU)
  const compareOption = useMemo(() => {
    const x = compareMeta.x;
    const series = [];

    selectedCompareSkus.forEach((sku) => {
      const trend = compareMeta.trendsBySku[sku.id];
      if (!trend) return;

      compareMeta.metrics
        .filter((m) => activeMetrics.includes(m.id))
        .forEach((m) => {
          series.push({
            name: `${sku.name} · ${m.label}`,
            type: "line",
            smooth: true,
            symbol: "circle",
            symbolSize: 6,
            lineStyle: { width: 1 },
            itemStyle: { color: m.color },
            data: trend.map((pt) => pt[m.id]) || [],
          });
        });
    });

    return {
      tooltip: { trigger: "axis", formatter: createTooltipFormatter },
      grid: { left: 40, right: 20, top: 20, bottom: 40 },
      xAxis: { type: "category", data: x },
      yAxis: {
        type: "value",
        min: 0,
        max: 120,
        axisLabel: { formatter: "{value}%" },
      },
      series,
    };
  }, [compareMeta, activeMetrics, selectedCompareSkus]);

  // keep selection fully in sync with drawer & deletion
  const handleSkuApply = (ids, skus) => {
    const mapById = Object.fromEntries(SKU_DATA.map((s) => [s.id, s]));
    const finalList = ids.map((id) => mapById[id]).filter(Boolean);
    setSelectedCompareSkus(finalList);
    setAddSkuOpen(false);
  };

  const handleAudienceChange = (e) => {
    const newAudience = e.target.value;
    allSetTrendMeta((prev) => ({
      ...prev,
      context: { ...prev.context, audience: newAudience },
    }));

    // Auto-select first item of the new group
    let firstOption = "";
    if (newAudience === "Platform") firstOption = PLATFORM_OPTIONS[0];
    else if (newAudience === "Format") firstOption = FORMAT_OPTIONS[0];
    else if (newAudience === "City") firstOption = CITY_OPTIONS[0];
    else if (newAudience === "Brand") firstOption = BRAND_OPTIONS[0];
    else if (newAudience === "SKU") firstOption = SKU_OPTIONS[0];

    const existingFilter = drawerFilters[newAudience];
    const newSelectedPill = (existingFilter && existingFilter !== "All") ? existingFilter : firstOption;

    setSelectedPlatform(newSelectedPill);

    // Sync with drawerFilters without resetting others
    setDrawerFilters(prev => ({
      ...prev,
      [newAudience]: newSelectedPill
    }));

    setShowPlatformPills(true);
    setShowAllPills(false); // Reset expand state when switching audiences
  };

  const isBackdropMouseDownRef = useRef(false);

  const handleBackdropMouseDown = (e) => {
    if (e.target === e.currentTarget) {
      isBackdropMouseDownRef.current = true;
    } else {
      isBackdropMouseDownRef.current = false;
    }
  };

  const handleBackdropClick = (e) => {
    if (isBackdropMouseDownRef.current && e.target === e.currentTarget) {
      const isScrollbar =
        e.clientX >= e.currentTarget.clientWidth ||
        e.clientY >= e.currentTarget.clientHeight;
      if (!isScrollbar) {
        onClose?.();
      }
    }
    isBackdropMouseDownRef.current = false;
  };

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e) => {
      if (e.key === "Escape") {
        onClose?.();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <Box
      onMouseDown={handleBackdropMouseDown}
      onClick={handleBackdropClick}
      sx={{
        position: "fixed",
        inset: 0,
        bgcolor: "rgba(15,23,42,0.32)",
        display: "flex",
        justifyContent: "center",
        alignItems: "flex-start",
        p: 2,
        zIndex: 1300,
        overflow: "auto",
      }}
    >
      <Box
        onMouseDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
        sx={{
          mt: 4,
          width: "min(1200px, 100%)",
          bgcolor: "white",
          borderRadius: 3,
          boxShadow: "0 24px 60px rgba(15,23,42,0.35)",
          p: 3,
          display: "flex",
          flexDirection: "column",
          gap: 2,
          position: "relative",
          overflow: "hidden",
        }}
      >
        {/* Header row */}
        <Box display="flex" justifyContent="space-between" alignItems="center">
          <ToggleButtonGroup
            exclusive
            value={view}
            onChange={(_, v) => v && setView(v)}
            sx={{
              backgroundColor: "#F3F4F6",
              borderRadius: "999px",
              p: "3px",
              "& .MuiToggleButton-root": {
                textTransform: "none",
                border: "none",
                borderRadius: "999px",
                px: 2.5,
                py: 0.75,
                fontSize: 14,
                "&.Mui-selected": {
                  backgroundColor: "#0F172A",
                  color: "#fff",
                },
              },
            }}
          >
            <ToggleButton value="Trends">Trends</ToggleButton>
            {dynamicKey !== "Performance_marketing" &&
              dynamicKey !== "performance_dashboard_tower" && (
                <ToggleButton value="Competition">Competition</ToggleButton>
              )}
            {/* <ToggleButton value="compare skus">Compare SKUs</ToggleButton> */}
          </ToggleButtonGroup>

          <IconButton onClick={onClose} size="small">
            <X size={18} />
          </IconButton>
        </Box>

        {/* EFFECTIVE FILTERS SUMMARY BAR */}
        <Box
          sx={{
            display: "flex",
            alignItems: "center",
            gap: 1.5,
            flexWrap: "wrap",
            py: 1.2,
            px: 2,
            borderRadius: "12px",
            backgroundColor: "#F8FAFC",
            border: "1px solid #E2E8F0",
            boxShadow: "0 1px 2px rgba(0,0,0,0.05)",
          }}
        >
          <Box display="flex" alignItems="center" gap={1}>
            <Filter size={14} color="#64748B" />
            <Typography variant="caption" sx={{ color: "#64748B", fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.05em' }}>
              Effective Filters:
            </Typography>
          </Box>

          <SelectedFilterChip
            label="Platform"
            value={drawerFilters.Platform}
            color={drawerFilters.Platform !== 'All' ? "#0ea5e9" : "#64748B"}
          />
          <SelectedFilterChip
            label="Category"
            value={drawerFilters.Format}
            color={drawerFilters.Format !== 'All' ? "#0ea5e9" : "#64748B"}
          />
          {drawerFilters.SubCategory && drawerFilters.SubCategory !== 'All' && (
            <SelectedFilterChip
              label="Sub-Category"
              value={drawerFilters.SubCategory}
              color="#0ea5e9"
            />
          )}
          <SelectedFilterChip
            label="Brand"
            value={drawerFilters.Brand}
            color={drawerFilters.Brand !== 'All' ? "#0ea5e9" : "#64748B"}
          />
          {drawerFilters.SubBrand && drawerFilters.SubBrand !== 'All' && (
            <SelectedFilterChip
              label="Sub Brand"
              value={drawerFilters.SubBrand}
              color={drawerFilters.SubBrand !== 'All' ? "#0ea5e9" : "#64748B"}
            />
          )}
          <SelectedFilterChip
            label="City"
            value={drawerFilters.City}
            color={drawerFilters.City !== 'All' ? "#0ea5e9" : "#64748B"}
          />
          <SelectedFilterChip
            label="SKU"
            value={
              drawerFilters.SKU !== 'All' && typeof drawerFilters.SKU === 'string' && drawerFilters.SKU.split(' ').length > 4
                ? drawerFilters.SKU.split(' ').slice(0, 4).join(' ') + ' ...'
                : drawerFilters.SKU
            }
            color={drawerFilters.SKU !== 'All' ? "#0ea5e9" : "#64748B"}
          />
          <SelectedFilterChip
            label="Date"
            value={range}
          />
          {/* Reseller Filter Chip */}
          {shouldShowResellerFilter && drawerFilters.ResellerName !== 'All' && (
            <SelectedFilterChip
              label="Reseller"
              value={drawerFilters.ResellerName}
              color={drawerFilters.ResellerName !== 'All' ? "#0ea5e9" : "#64748B"}
            />
          )}
          {['availability', 'pricing', 'platform_overview_tower'].includes(dynamicKey) && (
            <SelectedFilterChip
              label="Top SKU"
              value={getMslDisplayValue(drawerFilters.Msl)}
              color={drawerFilters.Msl !== 'All' ? "#0ea5e9" : "#64748B"}
            />
          )}

          {/* Clear All Drawer Filters */}
          {hasActiveDrawerFilters && (
            <Button
              size="small"
              onClick={handleClearDrawerFilters}
              sx={{
                ml: 'auto',
                fontSize: '11px',
                textTransform: 'none',
                color: '#ef4444',
                '&:hover': { backgroundColor: '#fef2f2' }
              }}
            >
              Clear Drawer Filters
            </Button>
          )}
        </Box>

        {/* TRENDS VIEW */}
        {view === "Trends" && (
          <Box display="flex" flexDirection="column" gap={0}>
            {/* Title Block */}
            {!(allTrendMeta?.context?.audience?.toLowerCase() === 'platform' || selectedLevel?.toLowerCase() === 'platform' || dimensionType === 'platform') && selectedColumn && (
              <Typography
                variant="h5"
                fontWeight={800}
                sx={{
                  color: '#0f172a',
                  lineHeight: 1.2,
                  mb: 2,
                }}
              >
                {selectedColumn}
              </Typography>
            )}

            {/* HEADER FILTER CONTAINER */}
            <Box
              display="flex"
              alignItems="center"
              justifyContent="space-between"
              flexWrap="wrap"
              gap={2}
              mb={3}
            >
              {/* PRIMARY FILTERS */}
              <Box display="flex" alignItems="flex-end" gap={1.5}>
                <DrawerMultiSelect
                  title="Platform"
                  value={drawerFilters.Platform}
                  options={PLATFORM_OPTIONS}
                  onChange={(v) => {
                    userManuallyChangedResellerRef.current = false;
                    setDrawerFilters(prev => ({ ...prev, Platform: v, Format: 'All', SubCategory: 'All', Brand: 'All', SubBrand: 'All', City: 'All', SKU: 'All', SKUWebPid: 'All', SapCode: 'All', ResellerName: 'All' }));
                  }}
                />
                <DrawerMultiSelect
                  title="Category"
                  value={drawerFilters.Format}
                  options={FORMAT_OPTIONS}
                  onChange={(v) => {
                    setDrawerFilters(prev => ({ ...prev, Format: v, SubCategory: 'All', SubBrand: 'All', SKU: 'All', SKUWebPid: 'All', SapCode: 'All' }));
                  }}
                />
                {supportsSubCategoryDrawer && SUB_CATEGORY_OPTIONS.length > 0 && (
                  <DrawerMultiSelect
                    title="Sub Category"
                    value={drawerFilters.SubCategory}
                    options={SUB_CATEGORY_OPTIONS}
                    onChange={(v) => {
                      setDrawerFilters(prev => ({ ...prev, SubCategory: v, SubBrand: 'All', SKU: 'All', SKUWebPid: 'All', SapCode: 'All' }));
                    }}
                  />
                )}
                <DrawerMultiSelect
                  title="Brand"
                  value={drawerFilters.Brand}
                  options={BRAND_OPTIONS}
                  onChange={(v) => {
                    setDrawerFilters(prev => ({ ...prev, Brand: v, SubBrand: 'All', SKU: 'All', SKUWebPid: 'All', SapCode: 'All' }));
                  }}
                />
                {SUB_BRAND_OPTIONS.length > 0 && (
                  <DrawerMultiSelect
                    title="Sub Brand"
                    value={drawerFilters.SubBrand}
                    options={SUB_BRAND_OPTIONS}
                    onChange={(v) => {
                      setDrawerFilters(prev => ({ ...prev, SubBrand: v, SKU: 'All', SKUWebPid: 'All', SapCode: 'All' }));
                    }}
                  />
                )}
                <DrawerMultiSelect
                  title="City"
                  value={drawerFilters.City}
                  options={CITY_OPTIONS}
                  onChange={(v) => {
                    setDrawerFilters(prev => ({ ...prev, City: v }));
                  }}
                />
                {/* Reseller Name dropdown (shown ONLY when DRL + Amazon platform) */}
                {shouldShowResellerFilter && (
                  <DrawerMultiSelect
                    title="Reseller"
                    value={drawerFilters.ResellerName}
                    options={resellerOptions}
                    onChange={(v) => {
                      userManuallyChangedResellerRef.current = true;
                      setDrawerFilters(prev => ({ ...prev, ResellerName: v, Format: 'All', Brand: 'All', City: 'All', SKU: 'All', SKUWebPid: 'All', SapCode: 'All' }));
                    }}
                  />
                )}

                {/* MSL dropdown */}
                {['availability', 'pricing', 'platform_overview_tower'].includes(dynamicKey) && (
                  <DrawerMultiSelect
                    title="Top SKU"
                    value={getMslDisplayValue(drawerFilters.Msl)}
                    options={mslOptions}
                    onChange={handleMslChange}
                  />
                )}

                <Button
                  onClick={() => setIsMoreFiltersOpen(prev => !prev)}
                  startIcon={<SlidersHorizontal size={14} />}
                  sx={{
                    borderRadius: "999px",
                    border: "1px solid",
                    borderColor: isMoreFiltersOpen ? "#3B82F6" : "#E2E8F0",
                    backgroundColor: isMoreFiltersOpen ? "#EFF6FF" : "white",
                    color: "#0F172A",
                    textTransform: "none",
                    fontSize: "13px",
                    fontWeight: 600,
                    px: 2,
                    py: 0.5,
                    minHeight: 32,
                    ml: 1,
                    mb: 0.2,
                    "&:hover": {
                      backgroundColor: isMoreFiltersOpen ? "#DBEAFE" : "#F8FAFC",
                    }
                  }}
                >
                  SKU Filter
                </Button>
              </Box>

              {/* RANGE + TIMESTEP — stacked vertically */}
              <Box display="flex" flexDirection="column" alignItems="flex-end" gap={1}>
                <Box display="flex" alignItems="center" gap={1}>
                  <PillToggleGroup
                    value={range}
                    onChange={setRange}
                    options={trendMeta.rangeOptions}
                  />
                  {range === "Custom" && (
                    <Box display="flex" alignItems="center" gap={1} ml={1}>
                      <input
                        type="date"
                        value={customStart}
                        onChange={(e) => setCustomStart(e.target.value)}
                        max={maxDateStr}
                        style={{ border: '1px solid #e2e8f0', borderRadius: 4, padding: '4px 8px', outline: 'none', fontSize: '13px', color: '#475569' }}
                      />
                      <Typography variant="body2" color="#94a3b8" sx={{ fontSize: '12px' }}>to</Typography>
                      <input
                        type="date"
                        value={customEnd}
                        onChange={(e) => setCustomEnd(e.target.value)}
                        max={maxDateStr}
                        style={{ border: '1px solid #e2e8f0', borderRadius: 4, padding: '4px 8px', outline: 'none', fontSize: '13px', color: '#475569' }}
                      />
                    </Box>
                  )}
                </Box>

                <Box display="flex" alignItems="center" gap={1}>
                  <Typography variant="body2" color="#64748B" fontWeight={500} sx={{ fontSize: '12px' }}>Time Step:</Typography>
                  <PillToggleGroup
                    value={timeStep}
                    onChange={setTimeStep}
                    options={trendMeta.timeSteps}
                  />
                </Box>
              </Box>
            </Box>

            {/* ADDITIONAL FILTERS INLINE PANEL — slides in from the right within the drawer */}
            {isMoreFiltersOpen && (
              <Box
                sx={{
                  position: "absolute",
                  top: 0,
                  right: 0,
                  bottom: 0,
                  width: 300,
                  bgcolor: "white",
                  borderLeft: "1px solid #E2E8F0",
                  boxShadow: "-4px 0 20px rgba(0,0,0,0.06)",
                  zIndex: 10,
                  display: "flex",
                  flexDirection: "column",
                  p: 3,
                  animation: "slideInRight 0.2s ease-out",
                  "@keyframes slideInRight": {
                    from: { transform: "translateX(100%)" },
                    to: { transform: "translateX(0)" },
                  },
                }}
              >
                <Box display="flex" justifyContent="space-between" alignItems="center" mb={3}>
                  <Typography variant="h6" fontWeight={700} fontSize="1.05rem">SKU Selection</Typography>
                  <IconButton onClick={() => setIsMoreFiltersOpen(false)} size="small">
                    <X size={18} />
                  </IconButton>
                </Box>

                <Box display="flex" flexDirection="column" gap={3} flex={1}>

                  {/* SAP Code Filter Dropdown with Search Bar (DRL DB Dashboard only) */}
                  {isDrlUser && (
                    <Box mb={1}>
                      <Typography variant="body2" fontWeight={600} mb={1} color="#475569">
                        SAP Code
                      </Typography>
                      
                      {/* Trigger Box */}
                      <Box
                        onClick={(e) => setSapPopoverAnchor(e.currentTarget)}
                        sx={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          px: 1.5,
                          py: 1,
                          border: '1px solid #E2E8F0',
                          borderRadius: 2,
                          backgroundColor: '#F8FAFC',
                          cursor: 'pointer',
                          '&:hover': { borderColor: '#CBD5E1', backgroundColor: '#F1F5F9' }
                        }}
                      >
                        <Typography sx={{ fontSize: '13px', fontWeight: 500, color: '#334155', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                          {drawerFilters.SapCode === 'All' || !drawerFilters.SapCode
                            ? `All SAP Codes (${sapCodeOptions.length})`
                            : drawerFilters.SapCode}
                        </Typography>
                        <ChevronDown size={16} color="#64748B" />
                      </Box>

                      {/* Searchable Popover Dropdown */}
                      <Popover
                        open={Boolean(sapPopoverAnchor)}
                        anchorEl={sapPopoverAnchor}
                        onClose={() => {
                          setSapPopoverAnchor(null);
                          setSapSearchTerm('');
                        }}
                        anchorOrigin={{ vertical: 'bottom', horizontal: 'left' }}
                        transformOrigin={{ vertical: 'top', horizontal: 'left' }}
                        PaperProps={{
                          style: {
                            width: 252,
                            padding: 8,
                            borderRadius: 8,
                            boxShadow: '0 4px 20px rgba(0,0,0,0.12)',
                          }
                        }}
                      >
                        {/* Search Input Bar */}
                        <TextField
                          autoFocus
                          fullWidth
                          size="small"
                          placeholder="Search SAP Code..."
                          value={sapSearchTerm}
                          onChange={(e) => setSapSearchTerm(e.target.value)}
                          InputProps={{
                            startAdornment: (
                              <InputAdornment position="start">
                                <Search size={14} color="#94A3B8" />
                              </InputAdornment>
                            ),
                          }}
                          sx={{
                            mb: 1,
                            '& .MuiOutlinedInput-root': {
                              borderRadius: 1.5,
                              fontSize: '12px',
                            }
                          }}
                        />

                        {/* Scrollable list of filtered SAP Codes */}
                        <Box sx={{ maxHeight: 200, overflowY: 'auto' }}>
                          {/* All SAP Codes Option */}
                          {(!sapSearchTerm || 'all'.includes(sapSearchTerm.toLowerCase())) && (
                            <Box
                              onClick={() => {
                                setDrawerFilters(prev => ({
                                  ...prev,
                                  SapCode: 'All',
                                  SKU: 'All',
                                  SKUWebPid: 'All'
                                }));
                                setSapPopoverAnchor(null);
                                setSapSearchTerm('');
                              }}
                              sx={{
                                px: 1.5,
                                py: 0.8,
                                borderRadius: 1,
                                cursor: 'pointer',
                                fontWeight: (drawerFilters.SapCode === 'All' || !drawerFilters.SapCode) ? 600 : 400,
                                backgroundColor: (drawerFilters.SapCode === 'All' || !drawerFilters.SapCode) ? '#EFF6FF' : 'transparent',
                                color: (drawerFilters.SapCode === 'All' || !drawerFilters.SapCode) ? '#1D4ED8' : '#334155',
                                fontSize: '13px',
                                '&:hover': { backgroundColor: '#F1F5F9' }
                              }}
                            >
                              All SAP Codes ({sapCodeOptions.length})
                            </Box>
                          )}

                          {/* Filtered SAP Code items */}
                          {sapCodeOptions
                            .filter(code => code.toLowerCase().includes(sapSearchTerm.toLowerCase().trim()))
                            .map(code => {
                              const isSelected = drawerFilters.SapCode === code;
                              return (
                                <Box
                                  key={code}
                                  onClick={() => {
                                    const matching = (filterOptions.skuDetails || []).filter(d => {
                                      const c = d.sapCode || d.sap_code;
                                      return String(c || '').trim().toLowerCase() === String(code || '').trim().toLowerCase();
                                    });
                                    const matchingNames = [...new Set(matching.map(d => d.name || d.product_name).filter(Boolean))];
                                    const matchingPids = [...new Set(matching.map(d => d.webPid || d.web_pid).filter(Boolean))];

                                    setDrawerFilters(prev => ({
                                      ...prev,
                                      SapCode: code,
                                      SKU: matchingNames.length > 0 ? matchingNames.join(';;') : 'All',
                                      SKUWebPid: matchingPids.length > 0 ? matchingPids.join(',') : 'All'
                                    }));
                                    setSapPopoverAnchor(null);
                                    setSapSearchTerm('');
                                  }}
                                  sx={{
                                    px: 1.5,
                                    py: 0.8,
                                    borderRadius: 1,
                                    cursor: 'pointer',
                                    fontSize: '13px',
                                    fontWeight: isSelected ? 600 : 400,
                                    backgroundColor: isSelected ? '#EFF6FF' : 'transparent',
                                    color: isSelected ? '#1D4ED8' : '#334155',
                                    '&:hover': { backgroundColor: '#F1F5F9' }
                                  }}
                                >
                                  {code}
                                </Box>
                              );
                            })}

                          {sapCodeOptions.filter(code => code.toLowerCase().includes(sapSearchTerm.toLowerCase().trim())).length === 0 && (
                            <Typography sx={{ p: 1.5, textAlign: 'center', fontSize: '12px', color: '#94A3B8' }}>
                              No SAP Code found
                            </Typography>
                          )}
                        </Box>
                      </Popover>
                    </Box>
                  )}

                  <Box>
                    <Typography variant="body2" fontWeight={600} mb={1} color="#475569">SKU</Typography>
                    {/* Search input */}
                    <TextField
                      fullWidth
                      size="small"
                      placeholder={isDrlUser ? "Search SKUs, SAP code or Web PID..." : "Search SKUs or Web PID..."}
                      value={skuSearchTerm || ''}
                      onChange={(e) => setSkuSearchTerm(e.target.value)}
                      InputProps={{
                        startAdornment: (
                          <InputAdornment position="start">
                            <Search size={14} color="#94A3B8" />
                          </InputAdornment>
                        ),
                      }}
                      sx={{
                        mb: 1,
                        '& .MuiOutlinedInput-root': {
                          borderRadius: 2,
                          fontSize: '13px',
                        }
                      }}
                    />
                    {/* Scrollable SKU list */}
                    <Box
                      sx={{
                        maxHeight: 220,
                        overflowY: 'auto',
                        border: '1px solid #E2E8F0',
                        borderRadius: 2,
                        '&::-webkit-scrollbar': { width: 6 },
                        '&::-webkit-scrollbar-thumb': { backgroundColor: '#CBD5E1', borderRadius: 3 },
                      }}
                    >
                      {/* Filtered SKU list + "All SKUs" option */}
                      {(() => {
                        // Build expanded rows directly from filterOptions.skuDetails when available
                        let expandedSkuRows = [];

                        if (filterOptions.skuDetails && filterOptions.skuDetails.length > 0) {
                          const hasActiveSap = Boolean(isDrlUser && drawerFilters.SapCode && drawerFilters.SapCode !== 'All');
                          const activeSapClean = hasActiveSap ? String(drawerFilters.SapCode).trim().toLowerCase() : null;
                          const term = skuSearchTerm ? skuSearchTerm.toLowerCase().trim() : null;

                          // 1. Filter details by SapCode and Search Term
                          const filteredDetails = filterOptions.skuDetails.filter(d => {
                            const dSap = String(d.sapCode || d.sap_code || '').trim();
                            if (hasActiveSap && dSap.toLowerCase() !== activeSapClean) {
                              return false;
                            }
                            if (term) {
                              const dName = String(d.name || d.product_name || '').toLowerCase();
                              const dPid = String(d.webPid || d.web_pid || '').toLowerCase();
                              if (!dName.includes(term) && !dPid.includes(term) && !dSap.toLowerCase().includes(term)) {
                                return false;
                              }
                            }
                            return true;
                          });

                          // 2. Map to distinct (skuName, webPid, sapCode) objects
                          const seenKeys = new Set();
                          filteredDetails.forEach(d => {
                            const skuName = d.name || d.product_name || '';
                            const webPid = d.webPid || d.web_pid || null;
                            const sapCode = d.sapCode || d.sap_code || null;
                            const key = `${skuName}___${webPid || ''}___${sapCode || ''}`;
                            if (!seenKeys.has(key)) {
                              seenKeys.add(key);
                              expandedSkuRows.push({ skuName, webPid, sapCode });
                            }
                          });
                        } else {
                          // Fallback to SKU_OPTIONS if skuDetails is empty
                          const term = skuSearchTerm ? skuSearchTerm.toLowerCase().trim() : null;
                          const filtered = SKU_OPTIONS.filter(opt => !term || opt.toLowerCase().includes(term));
                          expandedSkuRows = filtered.map(skuName => ({ skuName, webPid: null, sapCode: null }));
                        }

                        // Parse currently selected webPids from drawerFilters.SKUWebPid
                        const getSelectedPids = () => {
                          if (drawerFilters.SKUWebPid === 'All') return null; // null = all selected
                          if (drawerFilters.SKUWebPid === 'None' || !drawerFilters.SKUWebPid) return [];
                          return drawerFilters.SKUWebPid.split(',').map(s => s.trim()).filter(Boolean);
                        };

                        const isRowSelected = (rowSkuName, rowWebPid) => {
                          if (drawerFilters.SKU === 'All') return true;
                          if (drawerFilters.SKU === 'None' || !drawerFilters.SKU) return false;
                          const selectedPids = getSelectedPids();
                          if (selectedPids !== null) {
                            if (rowWebPid) return selectedPids.includes(rowWebPid);
                          }
                          const selectedSkus = (drawerFilters.SKU || '').split(';;').map(s => s.trim().toLowerCase()).filter(Boolean);
                          return selectedSkus.includes((rowSkuName || '').toLowerCase());
                        };

                        const getSelectedRows = () => {
                          if (drawerFilters.SKU === 'All') return [...expandedSkuRows];
                          if (drawerFilters.SKU === 'None' || !drawerFilters.SKU) return [];
                          return expandedSkuRows.filter(row => isRowSelected(row.skuName, row.webPid));
                        };

                        const isAllFilteredSelected = expandedSkuRows.length > 0 && expandedSkuRows.every(row => isRowSelected(row.skuName, row.webPid));

                        const handleToggleAllFiltered = () => {
                          if (isAllFilteredSelected) {
                            // Deselect only the currently filtered rows
                            setDrawerFilters(prev => ({ ...prev, SKU: 'None', SKUWebPid: 'None' }));
                          } else {
                            // Select all currently filtered rows
                            const allPids = [...new Set(expandedSkuRows.map(row => row.webPid).filter(Boolean))];
                            const uniqueSkuNames = [...new Set(expandedSkuRows.map(row => row.skuName).filter(Boolean))];
                            if (drawerFilters.SapCode && drawerFilters.SapCode !== 'All') {
                              setDrawerFilters(prev => ({
                                ...prev,
                                SKU: uniqueSkuNames.length > 0 ? uniqueSkuNames.join(';;') : 'All',
                                SKUWebPid: allPids.length > 0 ? allPids.join(',') : 'All'
                              }));
                            } else {
                              setDrawerFilters(prev => ({
                                ...prev,
                                SKU: 'All',
                                SKUWebPid: 'All'
                              }));
                            }
                          }
                        };

                        return (
                          <>
                            {/* "All SKUs" option */}
                            <Box
                              onClick={handleToggleAllFiltered}
                              sx={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: 1,
                                px: 1.5,
                                py: 1,
                                cursor: 'pointer',
                                borderBottom: '1px solid #F1F5F9',
                                backgroundColor: isAllFilteredSelected ? '#EFF6FF' : 'transparent',
                                '&:hover': { backgroundColor: '#F8FAFC' },
                              }}
                            >
                              <Box sx={{ width: 16, height: 16, borderRadius: '4px', border: `2px solid ${isAllFilteredSelected ? '#3B82F6' : '#CBD5E1'}`, backgroundColor: isAllFilteredSelected ? '#3B82F6' : 'transparent', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                                {isAllFilteredSelected && <span style={{ color: '#fff', fontSize: 10, fontWeight: 700 }}>✓</span>}
                              </Box>
                              <Typography sx={{ fontSize: '13px', fontWeight: 600, color: '#334155' }}>
                                {skuSearchTerm ? `Select All Matching SKUs (${expandedSkuRows.length})` : 'All SKUs'}
                              </Typography>
                            </Box>

                            {/* Filtered SKU items — one row per web_pid */}
                            {expandedSkuRows.map(({ skuName: rowSkuName, webPid: rowWebPid, sapCode: rowSapCode }) => {
                              const isSelected = isRowSelected(rowSkuName, rowWebPid);
                              // Truncate display: show last part in parentheses as variant hint
                              const parenMatch = rowSkuName.match(/\(([^)]+)\)\s*$/);
                              const variant = parenMatch ? parenMatch[1] : '';
                              const mainName = rowSkuName.length > 60 ? rowSkuName.substring(0, 57) + '...' : rowSkuName;

                              return (
                                <Box
                                  key={`${rowSkuName}___${rowWebPid || ''}___${rowSapCode || ''}`}
                                  onClick={() => {
                                    const currentSelected = getSelectedRows();
                                    const rowKey = rowWebPid || rowSkuName;
                                    const exists = currentSelected.some(s => (s.webPid || s.skuName) === rowKey);
                                    let nextSelected;
                                    if (exists) {
                                      nextSelected = currentSelected.filter(s => (s.webPid || s.skuName) !== rowKey);
                                    } else {
                                      nextSelected = [...currentSelected, { skuName: rowSkuName, webPid: rowWebPid, sapCode: rowSapCode }];
                                    }
                                    if (nextSelected.length === 0) {
                                      setDrawerFilters(prev => ({ ...prev, SKU: 'None', SKUWebPid: 'None' }));
                                    } else if (nextSelected.length >= expandedSkuRows.length) {
                                      if (drawerFilters.SapCode && drawerFilters.SapCode !== 'All') {
                                        const allNames = [...new Set(expandedSkuRows.map(r => r.skuName).filter(Boolean))];
                                        const allPids = [...new Set(expandedSkuRows.map(r => r.webPid).filter(Boolean))];
                                        setDrawerFilters(prev => ({
                                          ...prev,
                                          SKU: allNames.length > 0 ? allNames.join(';;') : 'All',
                                          SKUWebPid: allPids.length > 0 ? allPids.join(',') : 'All'
                                        }));
                                      } else {
                                        setDrawerFilters(prev => ({ ...prev, SKU: 'All', SKUWebPid: 'All' }));
                                      }
                                    } else {
                                      const selectedWebPids = [...new Set(nextSelected.map(row => row.webPid).filter(Boolean))];
                                      const selectedSkuNames = [...new Set(nextSelected.map(row => row.skuName).filter(Boolean))];
                                      setDrawerFilters(prev => ({
                                        ...prev,
                                        SKU: selectedSkuNames.join(';;'),
                                        SKUWebPid: selectedWebPids.length > 0 ? selectedWebPids.join(',') : 'All'
                                      }));
                                    }
                                  }}
                                  title={[rowSapCode && `SAP: ${rowSapCode}`, rowWebPid && `Web PID: ${rowWebPid}`].filter(Boolean).join(' | ') || rowSkuName}
                                  sx={{
                                    display: 'flex',
                                    alignItems: 'center',
                                    gap: 1,
                                    px: 1.5,
                                    py: 0.8,
                                    cursor: 'pointer',
                                    borderBottom: '1px solid #F8FAFC',
                                    backgroundColor: isSelected ? '#EFF6FF' : 'transparent',
                                    transition: 'background 0.15s',
                                    '&:hover': { backgroundColor: isSelected ? '#DBEAFE' : '#F8FAFC' },
                                  }}
                                >
                                  <Box sx={{ width: 16, height: 16, borderRadius: '4px', border: `2px solid ${isSelected ? '#3B82F6' : '#CBD5E1'}`, backgroundColor: isSelected ? '#3B82F6' : 'transparent', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                                    {isSelected && <span style={{ color: '#fff', fontSize: 10, fontWeight: 700 }}>✓</span>}
                                  </Box>
                                  <Box sx={{ overflow: 'hidden', minWidth: 0, flex: 1 }}>
                                    <Typography sx={{
                                      fontSize: '12px',
                                      fontWeight: isSelected ? 600 : 400,
                                      color: isSelected ? '#1E40AF' : '#334155',
                                      whiteSpace: 'nowrap',
                                      overflow: 'hidden',
                                      textOverflow: 'ellipsis',
                                      maxWidth: 220,
                                    }}>
                                      {mainName}
                                    </Typography>
                                    {rowWebPid ? (
                                      <Typography sx={{ fontSize: '10px', color: '#64748B', fontWeight: 500, mt: '-1px' }}>
                                        {rowSapCode ? `SAP: ${rowSapCode}  |  ` : ''}Web PID: {rowWebPid}
                                      </Typography>
                                    ) : variant ? (
                                      <Typography sx={{ fontSize: '10px', color: '#94A3B8', mt: '-1px' }}>
                                        {variant}
                                      </Typography>
                                    ) : null}
                                  </Box>
                                </Box>
                              );
                            })}
                            {expandedSkuRows.length === 0 && (
                              <Typography sx={{ p: 2, textAlign: 'center', fontSize: '12px', color: '#94A3B8' }}>No SKUs found</Typography>
                            )}
                          </>
                        );
                      })()}
                    </Box>
                  </Box>
                </Box>

                <Box display="flex" justifyContent="flex-end" gap={2} pt={3} borderTop="1px solid #F1F5F9">
                  <Button
                    onClick={() => setIsMoreFiltersOpen(false)}
                    variant="outlined"
                    sx={{ borderRadius: 2, textTransform: 'none', borderColor: '#E2E8F0', color: '#475569', minWidth: 90, fontSize: '13px' }}
                  >
                    Cancel
                  </Button>
                  <Button
                    onClick={() => setIsMoreFiltersOpen(false)}
                    variant="contained"
                    sx={{
                      borderRadius: 2,
                      textTransform: 'none',
                      boxShadow: 'none',
                      bgcolor: '#0F172A',
                      '&:hover': { bgcolor: '#1E293B', boxShadow: 'none' },
                      minWidth: 120,
                      fontSize: '13px'
                    }}
                  >
                    Apply Filters
                  </Button>
                </Box>
              </Box>
            )}

            {/* CHART */}
            <Paper
              elevation={0}
              sx={{
                borderRadius: 3,
                border: "1px solid #E5E7EB",
                mt: 1,
                p: 2.5,
              }}
            >
              {/* Metric Row */}
              <Box
                display="flex"
                alignItems="center"
                gap={1.5}
                mb={3}
                sx={{
                  overflowX: "auto",
                  pb: 1,
                  "&::-webkit-scrollbar": {
                    display: "none",
                  },
                  msOverflowStyle: "none",
                  scrollbarWidth: "none",
                }}
              >
                {sortedTrendMetrics.map((m) => (
                  <MetricChip
                    key={m.id}
                    label={m.label}
                    color={m.color}
                    active={activeMetrics.includes(m.id) && !m.isMetricNA}
                    isNA={m.isMetricNA}
                    onClick={() =>
                      setActiveMetrics((prev) =>
                        prev.includes(m.id)
                          ? prev.filter((x) => x !== m.id)
                          : [...prev, m.id]
                      )
                    }
                  />
                ))}
              </Box>

              {/* Chart */}
              <Box sx={{ height: 340 }}>
                {loading ? (
                  <div className="w-full h-full bg-slate-100/50 animate-pulse rounded-lg border border-slate-100 flex items-center justify-center">
                    <div className="h-full flex items-end gap-4 px-8 pb-8 w-full">
                      <div className="w-1/6 bg-slate-200/50 h-[40%] rounded-t-sm" />
                      <div className="w-1/6 bg-slate-200/50 h-[70%] rounded-t-sm" />
                      <div className="w-1/6 bg-slate-200/50 h-[50%] rounded-t-sm" />
                      <div className="w-1/6 bg-slate-200/50 h-[80%] rounded-t-sm" />
                      <div className="w-1/6 bg-slate-200/50 h-[60%] rounded-t-sm" />
                      <div className="w-1/6 bg-slate-200/50 h-[90%] rounded-t-sm" />
                    </div>
                  </div>
                ) : trendError ? (
                  <ErrorRetryOverlay onRetry={fetchTrendData} message={trendError} compact />
                ) : (!chartData || chartData.length === 0) ? (
                  <Box
                    sx={{
                      height: "100%",
                      width: "100%",
                      display: "flex",
                      flexDirection: "column",
                      alignItems: "center",
                      justifyContent: "center",
                      gap: 2,
                      backgroundColor: "#F8FAFC",
                      borderRadius: 2,
                      border: "1px dashed #E2E8F0"
                    }}
                  >
                    <Box
                      sx={{
                        width: 48,
                        height: 48,
                        borderRadius: "50%",
                        backgroundColor: "#F1F5F9",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        color: "#94A3B8"
                      }}
                    >
                      <BarChart3 size={24} />
                    </Box>
                    <Typography
                      variant="body2"
                      sx={{
                        color: "#64748B",
                        fontWeight: 500
                      }}
                    >
                      No Data Available
                    </Typography>
                  </Box>
                ) : (
                  <ReactECharts
                    style={{ height: "100%", width: "100%" }}
                    option={trendOption}
                    notMerge
                  />
                )}
              </Box>
            </Paper>
          </Box>
        )}

        {/* COMPETITION VIEW */}
        {view === "Competition" && (
          <>
            {dynamicKey === "platform_overview_tower" ? (
              <PlatformOverviewKpiShowcase
                dynamicKey={dynamicKey}
                selectedItem={drawerFilters.Platform !== 'All' ? drawerFilters.Platform : 'All'}
                selectedLevel={selectedLevel}
                filterOptions={filterOptions}
                period={range}
                timeStep={timeStep}
                onTrendClick={handleRowTrendClick}
                drawerFilters={drawerFilters}
                setDrawerFilters={setDrawerFilters}
              />
            ) : dynamicKey === "availability" ? (
              <AvailabilityCompetitionKpiShowcase
                platform={drawerFilters.Platform !== 'All' ? drawerFilters.Platform : 'All'}
                globalFilters={{
                  startDate: customStart || undefined,
                  endDate: customEnd || undefined,
                }}
                period={range}
                timeStep={timeStep}
                drawerFilters={drawerFilters}
                setDrawerFilters={setDrawerFilters}
              />
            ) : (
              <KpiTrendShowcase
                dynamicKey={dynamicKey}
                period={range}
                timeStep={timeStep}
                platform={drawerFilters.Platform !== 'All' ? drawerFilters.Platform : 'All'}
                dimensionValue={selectedColumn}
                dimensionType={
                  dimensionType || (
                    (selectedLevel?.toLowerCase() === 'city' || selectedLevel?.toLowerCase() === 'location') ? 'city' :
                      (selectedLevel?.toLowerCase() === 'platform') ? 'platform' :
                        (selectedLevel?.toLowerCase() === 'sku') ? 'sku' :
                          'category'
                  )
                }
                drawerFilters={drawerFilters}
                setDrawerFilters={setDrawerFilters}
              />
            )}
          </>
        )}

        {/* COMPARE SKUs VIEW */}
        {view === "compare skus" && (
          <Box display="flex" flexDirection="column" gap={2}>
            <Box display="flex" alignItems="center" gap={1.5}>
              <Typography variant="h6" fontWeight={600}>
                Compare SKUs
              </Typography>
              <Chip
                size="small"
                label={compareMeta.context.level}
                sx={{
                  borderRadius: "999px",
                  backgroundColor: "#DCFCE7",
                  color: "#166534",
                  fontWeight: 500,
                }}
              />
            </Box>

            {/* Range + Timestep */}
            <Box display="flex" alignItems="center" gap={2} flexWrap="wrap">
              <PillToggleGroup
                value={range}
                onChange={setRange}
                options={compareMeta.rangeOptions}
              />
              <Box display="flex" alignItems="center" gap={1}>
                <Typography variant="body2">Time Step:</Typography>
                <PillToggleGroup
                  value={timeStep}
                  onChange={setTimeStep}
                  options={compareMeta.timeSteps}
                />
              </Box>
            </Box>

            {/* SKU pills + Add SKUs button row */}
            <Box
              display="flex"
              alignItems="center"
              justifyContent="space-between"
              gap={2}
              flexWrap="wrap"
            >
              <Box display="flex" gap={1} flexWrap="wrap" flex={1}>
                {selectedCompareSkus.map((sku) => {
                  const color =
                    BRAND_COLORS[sku.brand] || "rgba(37,99,235,0.3)";
                  return (
                    <Chip
                      key={sku.id}
                      label={
                        <Box display="flex" alignItems="center" gap={1}>
                          <Box
                            sx={{
                              width: 12,
                              height: 12,
                              borderRadius: "999px",
                              backgroundColor: color,
                            }}
                          />
                          <Typography variant="body2" noWrap>
                            {sku.name}
                          </Typography>
                        </Box>
                      }
                      onDelete={() =>
                        setSelectedCompareSkus((prev) =>
                          prev.filter((s) => s.id !== sku.id)
                        )
                      }
                      sx={{
                        borderRadius: "999px",
                        backgroundColor: "#F9FAFB",
                        borderColor: "transparent",
                        maxWidth: 260,
                      }}
                    />
                  );
                })}
              </Box>

              <Button
                variant="contained"
                startIcon={<Plus size={14} />}
                sx={{
                  backgroundColor: "#2563EB",
                  textTransform: "none",
                  borderRadius: "999px",
                  minWidth: 140,
                }}
                onClick={() => setAddSkuOpen(true)}
              >
                Add SKUs
              </Button>
            </Box>

            {/* Metric Chips */}
            <Box display="flex" gap={1.5} flexWrap="wrap">
              {compareMeta.metrics.map((m) => (
                <MetricChip
                  key={m.id}
                  label={m.label}
                  color={m.color}
                  active={activeMetrics.includes(m.id)}
                  onClick={() =>
                    setActiveMetrics((prev) =>
                      prev.includes(m.id)
                        ? prev.filter((x) => x !== m.id)
                        : [...prev, m.id]
                    )
                  }
                />
              ))}
            </Box>

            {/* Chart */}
            <Paper sx={{ p: 2, borderRadius: 3, border: "1px solid #E5E7EB" }}>
              <Box sx={{ height: 350 }}>
                <ReactECharts
                  key={selectedCompareSkus.map((s) => s.id).join("-")}
                  option={compareOption}
                  notMerge={true}
                  style={{ height: "100%", width: "100%" }}
                />
              </Box>
            </Paper>
          </Box>
        )}

        {/* Shared Add SKU drawer for both Competition + Compare SKUs */}
        <AddSkuDrawer
          open={addSkuOpen}
          onClose={() => setAddSkuOpen(false)}
          onApply={handleSkuApply}
          selectedIds={selectedCompareSkus.map((s) => s.id)}
        />

        {/* Cross Platform Matrix Modal */}
        <CrossPlatformMatrixModal
          open={isCrossPlatformOpen}
          onClose={() => setIsCrossPlatformOpen(false)}
          initialLevel={compTab === "SKUs" ? "sku" : "brand"}
          enableSubCategoryFilter={true}
          kpiColumns={dynamicKey === "pricing" ? PRICING_KPI_COLUMNS : dynamicKey === "visibility" ? VISIBILITY_KPI_COLUMNS : DEFAULT_KPI_COLUMNS}
          initialFilters={{
            ...(drawerFilters.Format && drawerFilters.Format !== "All"
              ? { categories: drawerFilters.Format.split(",").map(s => s.trim()).filter(Boolean) }
              : {}),
            ...(drawerFilters.SubCategory && drawerFilters.SubCategory !== "All"
              ? { subCategories: drawerFilters.SubCategory.split(",").map(s => s.trim()).filter(Boolean) }
              : {}),
            startDate: customStart,
            endDate: customEnd,
            months: range === "1M" ? 1 : range === "3M" ? 3 : range === "6M" ? 6 : 1,
          }}
        />
      </Box>
    </Box >
  );
}
