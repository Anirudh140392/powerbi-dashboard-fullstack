import { Lock } from 'lucide-react'
import { cn } from '../../../lib/utils'

/**
 * Shared merged lock card rendered across contiguous locked cells in tables and grids
 * so non-Amazon Prestige sales KPIs present one unified "Subscribe to know more" block.
 */
export default function LockedKpiBlock({
    copy,
    rowSpan = 1,
    colSpan = 1,
    onClick,
    variant = 'grid',
    className = '',
    style,
}) {
    const headline = copy?.headline || 'Subscribe to know more'
    const subtitle = copy?.subtitle || ''
    const isLarge = rowSpan >= 2 && colSpan >= 2
    const isWide = rowSpan === 1 && colSpan >= 2
    const isTall = rowSpan >= 2 && colSpan === 1
    const isStickyTall = rowSpan >= 6

    const radiusClass = variant === 'grid' ? 'rounded-2xl' : 'rounded-xl'
    const paddingClass = isLarge
        ? 'px-4 py-5'
        : isWide
            ? 'px-3 py-2'
            : isTall
                ? 'px-2.5 py-3'
                : 'px-2 py-2'

    return (
        <button
            type="button"
            onClick={onClick}
            title={copy?.ariaLabel || headline}
            aria-label={copy?.ariaLabel || headline}
            style={style}
            className={cn(
                'group relative flex w-full h-full overflow-hidden text-center transition-all duration-200 cursor-pointer',
                'bg-gradient-to-br from-amber-50/85 via-white to-amber-50/50',
                'border border-amber-200/80 shadow-[0_4px_18px_rgba(245,158,11,0.08)]',
                'hover:border-amber-300 hover:bg-amber-50/90 hover:shadow-[0_8px_26px_rgba(245,158,11,0.14)]',
                'focus-visible:outline-2 focus-visible:outline-amber-500',
                isStickyTall ? 'items-start justify-center pt-8 sm:pt-12' : 'items-center justify-center',
                radiusClass,
                paddingClass,
                className
            )}
        >
            <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_top,rgba(251,191,36,0.16),transparent_65%)] opacity-80 transition-opacity group-hover:opacity-100"
            />
            <div
                className={cn(
                    'relative z-10 flex items-center text-center',
                    isStickyTall && 'sticky top-28',
                    isWide ? 'flex-row gap-2.5 text-left max-w-full' : 'flex-col',
                    isLarge ? 'gap-2.5 max-w-md' : isWide ? '' : 'gap-1.5 max-w-full'
                )}
            >
                <div
                    className={cn(
                        'flex shrink-0 items-center justify-center border border-amber-200/90 bg-amber-100/90 text-amber-600 shadow-2xs transition-transform duration-200 group-hover:scale-105',
                        isLarge
                            ? 'h-11 w-11 rounded-2xl'
                            : isWide || isTall
                                ? 'h-8 w-8 rounded-xl'
                                : 'h-7 w-7 rounded-lg'
                    )}
                >
                    <Lock size={isLarge ? 20 : isWide || isTall ? 15 : 13} />
                </div>

                <div className={cn('flex flex-col min-w-0', isWide ? 'items-start' : 'items-center')}>
                    <span
                        className={cn(
                            'font-bold text-amber-950 leading-tight',
                            isLarge
                                ? 'text-sm sm:text-base'
                                : isWide
                                    ? 'text-xs'
                                    : isTall
                                        ? 'text-[11px]'
                                        : 'text-[10px] line-clamp-2'
                        )}
                    >
                        {headline}
                    </span>

                    {isLarge && subtitle && (
                        <span className="mt-1 text-[11px] sm:text-xs font-medium text-amber-800/85 leading-snug">
                            {subtitle}
                        </span>
                    )}

                    {isWide && copy?.kpisText && (
                        <span className="mt-0.5 text-[11px] font-medium text-amber-800/80 truncate max-w-full">
                            {copy.kpisText}
                        </span>
                    )}

                    {isTall && copy?.targetsText && (
                        <span className="mt-0.5 text-[10px] font-medium text-amber-800/80 leading-tight line-clamp-3">
                            {copy.targetsText}
                        </span>
                    )}

                    {isLarge && (
                        <span className="mt-2 inline-flex items-center rounded-full border border-amber-200/90 bg-white/95 px-3 py-0.5 text-[10px] sm:text-[11px] font-semibold text-amber-700 shadow-2xs">
                            Unlock Sales & Qty Insights
                        </span>
                    )}
                </div>
            </div>
        </button>
    )
}

