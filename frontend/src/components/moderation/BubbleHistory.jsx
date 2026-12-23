"use client";

import { useEffect, useState } from 'react';
import { Skeleton } from '@/components/ui/skeleton';
import { getBubbleHistory } from '@/lib/api';
import { getBubbleActionLabel } from '@/lib/statusLabels';

const DATE_FORMAT = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'short', timeStyle: 'short' });

/** Moderation history of one bubble, loaded when it is shown. */
export default function BubbleHistory({ bubbleId }) {
    const [result, setResult] = useState(null);

    useEffect(() => {
        let active = true;
        getBubbleHistory(bubbleId)
            .then(({ data }) => { if (active) setResult({ bubbleId, entries: data }); })
            .catch((error) => {
                console.error('History fetch error:', error);
                if (active) setResult({ bubbleId, error: true });
            });
        return () => { active = false; };
    }, [bubbleId]);

    if (result?.bubbleId !== bubbleId) {
        return <div role="status" aria-label="Chargement de l’historique" className="space-y-2"><Skeleton className="h-10 w-full" /><Skeleton className="h-10 w-full" /></div>;
    }
    if (result.error) return <p role="alert" className="py-4 text-center text-sm text-red-300">L’historique n’a pas pu être chargé.</p>;
    if (!result.entries.length) return <p className="py-4 text-center text-sm text-slate-400">Aucun historique disponible.</p>;
    return (
        <ol className="space-y-4">
            {result.entries.map((entry) => (
                <li key={entry.id} className="border-l-2 border-white/15 py-1 pl-3 text-sm text-slate-200">
                    <div className="flex items-center justify-between gap-3">
                        <span className="font-semibold">{getBubbleActionLabel(entry.action)}</span>
                        <time dateTime={entry.created_at} className="text-xs text-slate-400">{DATE_FORMAT.format(new Date(entry.created_at))}</time>
                    </div>
                    <p className="text-xs text-slate-400">Par {entry.author?.username || 'un compte sans pseudo'}</p>
                    {entry.comment && <p className="mt-1 rounded bg-amber-500/12 p-1.5 text-xs italic text-amber-100">« {entry.comment} »</p>}
                    {entry.action === 'update_text' && entry.old_data?.texte_propose && (
                        <div className="mt-1 text-xs">
                            <p className="text-slate-400 line-through">{entry.old_data.texte_propose}</p>
                            <p className="text-emerald-300">{entry.new_data?.texte_propose}</p>
                        </div>
                    )}
                </li>
            ))}
        </ol>
    );
}
