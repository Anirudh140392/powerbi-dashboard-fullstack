import React, { useRef } from "react";
import Popover from "@mui/material/Popover";
import { ChevronDown, Layers, Search, X } from "lucide-react";
import "./SearchTermsCategoryPicker.css";

export default function SearchTermsCategoryPicker({
  open, onOpen, onClose, summary, options, loading, search, onSearch, draft, onChange, onApply
}) {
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
      <button ref={trigger} type="button" className="tst-category-trigger" onClick={onOpen}
        aria-haspopup="dialog" aria-expanded={open}>
        <Layers size={15} /> Category <strong>{summary}</strong><ChevronDown size={14} />
      </button>
      <Popover open={open} anchorEl={trigger.current} onClose={onClose}
        anchorOrigin={{ vertical: "bottom", horizontal: "right" }}
        transformOrigin={{ vertical: "top", horizontal: "right" }}
        PaperProps={{ className: "tst-category-paper", role: "dialog", "aria-label": "Category" }}>
        <header><h3>Category</h3><button aria-label="Close category picker" onClick={onClose}><X size={16} /></button></header>
        <label className="tst-category-search"><Search size={15} />
          <input autoFocus aria-label="Search categories" placeholder="Search categories…" value={search}
            onChange={event => onSearch(event.target.value)} />
        </label>
        <div className="tst-category-actions">
          <button onClick={() => onChange([])}>Select All</button>
          <button onClick={() => onChange(["__NONE__"])}>Deselect All</button>
        </div>
        <div className="tst-category-options">
          {loading ? <p>Loading categories…</p> : visible.length ? visible.map(value => (
            <label key={value}><input type="checkbox" checked={all || selected.includes(value)}
              onChange={() => toggle(value)} />{value}</label>
          )) : <p>No categories found.</p>}
        </div>
        <footer><span aria-live="polite">{loading ? "" : `${selected.length} selected`}</span>
          <button className="tst-category-apply" onClick={onApply}>Apply</button>
        </footer>
      </Popover>
    </>
  );
}
