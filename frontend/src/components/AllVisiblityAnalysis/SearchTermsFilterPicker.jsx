import React, { useRef } from "react";
import Popover from "@mui/material/Popover";
import { ChevronDown, Filter, Layers, Search, X } from "lucide-react";
import "./SearchTermsFilterPicker.css";

export default function SearchTermsFilterPicker({
  field, open, onOpen, onClose, summary, options, loading, search, onSearch, draft, onChange, onApply
}) {
  const isBrand = field === "Brand";
  const plural = isBrand ? "brands" : "categories";
  const alignment = isBrand ? "left" : "right";
  const Icon = isBrand ? Filter : Layers;
  const trigger = useRef(null);
  const all = draft.length === 0;
  const selected = all ? options : draft.filter(value => value !== "__NONE__");
  const visible = options.filter(value => value.toLowerCase().includes(search.trim().toLowerCase()));

  function toggle(value) {
    const next = selected.includes(value)
      ? selected.filter(item => item !== value)
      : [...selected, value];
    if (!next.length) onChange(["__NONE__"]);
    else if (options.every(item => next.includes(item))) onChange([]);
    else onChange(next);
  }

  return (
    <>
      <button ref={trigger} type="button" className="tst-filter-trigger" onClick={onOpen}
        aria-haspopup="dialog" aria-expanded={open}>
        <Icon size={15} /> {isBrand ? "Filter Segment" : field} {summary && <strong>{summary}</strong>}<ChevronDown size={14} />
      </button>
      <Popover open={open} anchorEl={trigger.current} onClose={onClose}
        anchorOrigin={{ vertical: "bottom", horizontal: alignment }}
        transformOrigin={{ vertical: "top", horizontal: alignment }}
        PaperProps={{ className: "tst-filter-paper", role: "dialog", "aria-label": field }}>
        <header><h3>{field}</h3><button aria-label={`Close ${field.toLowerCase()} picker`} onClick={onClose}><X size={16} /></button></header>
        <label className="tst-filter-search"><Search size={15} />
          <input autoFocus aria-label={`Search ${plural}`} placeholder={`Search ${plural}…`} value={search}
            onChange={event => onSearch(event.target.value)} />
        </label>
        <div className="tst-filter-actions">
          <button onClick={() => onChange([])}>Select All</button>
          <button onClick={() => onChange(["__NONE__"])}>Deselect All</button>
        </div>
        <div className="tst-filter-options">
          {loading ? <p>Loading {plural}…</p> : visible.length ? visible.map(value => (
            <label key={value}><input type="checkbox" checked={all || selected.includes(value)}
              onChange={() => toggle(value)} />{value}</label>
          )) : <p>No {plural} found.</p>}
        </div>
        <footer><span aria-live="polite">{loading ? "" : `${selected.length} selected`}</span>
          <button className="tst-filter-apply" onClick={onApply}>Apply</button>
        </footer>
      </Popover>
    </>
  );
}
