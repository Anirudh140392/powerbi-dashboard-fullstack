import { ChevronDown, Columns3 } from 'lucide-react'
import { Popover, PopoverContent, PopoverTrigger } from '../../ui/popover'

export default function BrandPlatformPicker({ options, selected, combinedLabel, onChange }) {
    const summary = selected.length === options.length && options.length > 1
        ? combinedLabel
        : selected.length > 1 ? `${selected.length} platforms` : selected[0] || 'Combined view'

    return (
        <Popover>
            <PopoverTrigger asChild>
                <button type="button" aria-label={`Compare platforms, ${summary}`}
                    className="inline-flex items-center gap-2 rounded-xl border border-blue-100 bg-blue-50 px-3 py-1.5 text-xs font-semibold text-blue-700">
                    <Columns3 size={14} />{summary}<ChevronDown size={14} />
                </button>
            </PopoverTrigger>
            <PopoverContent align="start" aria-label="Compare platforms" className="w-64 rounded-xl border-slate-200 bg-white p-3">
                <div className="mb-2 flex items-center justify-between">
                    <strong className="text-sm text-slate-900">Platforms</strong>
                    {options.length > 0 && (
                        <div className="flex gap-3 text-xs font-medium text-blue-700">
                            <button type="button" disabled={selected.length === options.length} onClick={() => onChange(options)} className="disabled:text-slate-400">Select all</button>
                            <button type="button" disabled={!selected.length} onClick={() => onChange([])} className="disabled:text-slate-400">Deselect all</button>
                        </div>
                    )}
                </div>
                <div className="max-h-60 overflow-y-auto">
                    {options.map(platform => (
                        <label key={platform} className="flex cursor-pointer items-center gap-2.5 rounded-md px-2 py-2 text-sm text-slate-700 hover:bg-slate-50">
                            <input type="checkbox" className="accent-blue-600" checked={selected.includes(platform)}
                                onChange={event => onChange(event.target.checked ? options.filter(p => selected.includes(p) || p === platform) : selected.filter(p => p !== platform))} />
                            {platform}
                        </label>
                    ))}
                    {options.length === 0 && <p className="text-xs text-slate-500">No platforms available.</p>}
                </div>
            </PopoverContent>
        </Popover>
    )
}
