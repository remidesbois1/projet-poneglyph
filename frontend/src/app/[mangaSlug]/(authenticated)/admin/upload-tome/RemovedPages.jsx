import { Undo2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { REMOVAL_REASONS } from '@/lib/tomeImport';

export default function RemovedPages({ pages, disabled, onRestore }) {
    if (!pages.length) return null;
    return (
        <details className="rounded-xl border border-white/12 bg-white/[0.04] p-3">
            <summary className="cursor-pointer text-sm font-medium text-slate-200">
                Pages retirées de l’import ({pages.length})
            </summary>
            <Button variant="outline" size="sm" className="mt-3" disabled={disabled} onClick={() => onRestore(pages)}>
                <Undo2 className="mr-1 h-4 w-4" /> Tout remettre
            </Button>
            <ul className="mt-3 grid grid-cols-3 gap-3 sm:grid-cols-5 lg:grid-cols-8">
                {pages.map((page) => (
                    <li key={page.id} className="space-y-1 text-center text-xs text-slate-300">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={page.thumbUrl} alt={`Image ${page.index + 1} de l’archive`} loading="lazy" className="aspect-[2/3] w-full rounded object-cover opacity-70" />
                        <p>{REMOVAL_REASONS[page.removalReason]}</p>
                        <Button variant="ghost" size="sm" className="h-7 w-full text-xs" disabled={disabled} aria-label={`Remettre l’image ${page.index + 1}`} onClick={() => onRestore([page])}>
                            Remettre
                        </Button>
                    </li>
                ))}
            </ul>
        </details>
    );
}
