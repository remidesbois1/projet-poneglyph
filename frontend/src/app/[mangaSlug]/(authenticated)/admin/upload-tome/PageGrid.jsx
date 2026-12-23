import { cn } from '@/lib/utils';
import { CHAPTER_COLORS } from './chapterColors';

function frameClass({ isRangeStart, isSelected, colors }) {
    if (isRangeStart) return 'border-yellow-400 ring-2 ring-yellow-300';
    if (isSelected) return 'border-blue-500 ring-2 ring-blue-300';
    return colors ? `${colors.border} ${colors.bg}` : 'border-white/12 bg-white/[0.055] hover:border-[#8dbbff]/38';
}

export default function PageGrid({ pages, chapters, selectedIds, rangeStartId, disabled, onPageClick }) {
    const chaptersById = new Map(chapters.map((chapter) => [chapter.id, chapter]));
    return (
        <div className="grid grid-cols-3 gap-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6">
            {pages.map((page, index) => {
                const chapter = chaptersById.get(page.chapterId);
                const colors = chapter ? CHAPTER_COLORS[chapter.colorIndex] : null;
                const isSelected = selectedIds.has(page.id);
                return (
                    <button
                        key={page.id}
                        type="button"
                        disabled={disabled}
                        aria-pressed={isSelected}
                        aria-label={`Page ${index + 1}, ${chapter ? `chapitre ${chapter.numero}` : 'sans chapitre'}${page.isDoublePage ? ', double page' : ''}`}
                        onClick={(event) => onPageClick(page.id, event)}
                        className={cn(
                            'relative overflow-hidden rounded-xl border-2 text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-white',
                            frameClass({ isRangeStart: rangeStartId === page.id, isSelected, colors }),
                        )}
                    >
                        {colors && <span className={cn('absolute inset-x-0 top-0 z-10 h-1', colors.ribbon)} />}
                        <span className="relative block aspect-[2/3] overflow-hidden bg-[#040d18]">
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img src={page.thumbUrl} alt="" loading="lazy" className={cn('h-full w-full', page.isDoublePage ? 'object-contain' : 'object-cover')} />
                            {page.isDoublePage && (
                                <span className="absolute bottom-1.5 right-1.5 rounded bg-sky-700 px-1.5 py-0.5 text-[10px] font-bold text-white" title="Compte pour deux pages imprimées">
                                    Double page
                                </span>
                            )}
                            {page.suggestedChapterStart && (
                                <span className="absolute left-1.5 top-1.5 rounded bg-blue-700 px-1.5 py-0.5 text-[10px] font-bold text-white">
                                    Début du sommaire
                                </span>
                            )}
                        </span>
                        <span className="block truncate border-t border-white/10 bg-[#071625]/92 px-2 py-1.5 text-center text-xs font-semibold text-slate-200">
                            {index + 1}
                            {chapter && <span className={cn('ml-1', colors.text)}>· Ch. {chapter.numero}</span>}
                        </span>
                        {isSelected && (
                            <span aria-hidden="true" className="absolute right-2 top-2 flex h-6 w-6 items-center justify-center rounded-full bg-blue-600 text-xs font-bold text-white">✓</span>
                        )}
                    </button>
                );
            })}
        </div>
    );
}
