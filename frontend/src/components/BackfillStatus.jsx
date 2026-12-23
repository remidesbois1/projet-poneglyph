"use client";

import { useCallback, useEffect, useRef, useState } from 'react';
import { Loader2, Sparkles, Square } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';
import { getBackfills, stopBackfill } from '@/lib/adminApi';
import { triggerF2llmBackfill, triggerGeminiBackfill, triggerVoyageBackfill } from '@/lib/api';

const POLL_DELAY_MS = 4000;
const PROVIDERS = [
    { provider: 'voyage', label: 'Voyage', start: triggerVoyageBackfill },
    { provider: 'gemini', label: 'Gemini (texte et image)', start: triggerGeminiBackfill },
    { provider: 'f2llm', label: 'F2LLM (local)', start: triggerF2llmBackfill },
];
const STATUS_LABELS = {
    idle: 'Jamais lancé', running: 'En cours', stopping: 'Arrêt en cours', completed: 'Terminé', stopped: 'Arrêté', failed: 'Échec',
};
const isActive = (backfill) => backfill?.status === 'running' || backfill?.status === 'stopping';

function describe(backfill) {
    if (!backfill || backfill.status === 'idle') return 'Calcule les vecteurs manquants des pages déjà décrites.';
    const parts = [`${backfill.processed}${backfill.total === null ? '' : `/${backfill.total}`} page(s) calculée(s)`];
    if (backfill.skipped) parts.push(`${backfill.skipped} sans texte`);
    if (backfill.failed) parts.push(`${backfill.failed} en erreur`);
    if (backfill.manga) parts.push(`série ${backfill.manga}`);
    return parts.join(' · ');
}

/** Server-side vector calculations: start, follow and stop. `onSettled` runs when one of them ends. */
export default function BackfillStatus({ mangaSlug, disabled = false, onSettled }) {
    const [backfills, setBackfills] = useState(null);
    const [error, setError] = useState('');
    const [pending, setPending] = useState(null);
    const activeRef = useRef(new Set());
    const onSettledRef = useRef(onSettled);
    useEffect(() => { onSettledRef.current = onSettled; });

    const accept = useCallback((items) => {
        const active = new Set(items.filter(isActive).map((item) => item.provider));
        const ended = [...activeRef.current].some((provider) => !active.has(provider));
        activeRef.current = active;
        setBackfills(items);
        setError('');
        if (ended) onSettledRef.current?.();
    }, []);

    const refresh = useCallback(async (signal) => {
        try {
            const { data } = await getBackfills(mangaSlug, { signal });
            if (!signal?.aborted) accept(data.backfills);
        } catch (failure) {
            if (!signal?.aborted) setError(failure?.response?.data?.error || 'L’état des calculs est indisponible.');
        }
    }, [accept, mangaSlug]);

    useEffect(() => {
        const controller = new AbortController();
        let timer;
        const poll = async () => {
            await refresh(controller.signal);
            // Another admin may start one too, so an idle panel keeps watching, only more slowly.
            if (!controller.signal.aborted) timer = setTimeout(poll, activeRef.current.size ? POLL_DELAY_MS : POLL_DELAY_MS * 5);
        };
        void poll();
        return () => {
            controller.abort();
            clearTimeout(timer);
        };
    }, [refresh]);

    const run = async (provider, action, successMessage) => {
        setPending(provider);
        try {
            await action();
            toast.success(successMessage);
        } catch (failure) {
            toast.error(failure?.response?.data?.error || 'La demande a échoué.');
        }
        await refresh();
        setPending(null);
    };

    return (
        <section aria-label="Calcul des vecteurs sur le serveur" className="mb-5 space-y-3 rounded-2xl border border-white/10 bg-white/[0.04] p-5">
            <div>
                <h3 className="text-sm font-semibold text-white">Calcul des vecteurs sur le serveur</h3>
                <p className="text-xs text-slate-300">Le calcul continue si vous quittez cette page.</p>
            </div>
            {error && <p role="alert" className="text-xs text-red-200">{error}</p>}
            <ul className="space-y-3">
                {PROVIDERS.map(({ provider, label, start }) => {
                    const backfill = backfills?.find((item) => item.provider === provider);
                    const active = isActive(backfill);
                    return (
                        <li key={provider} aria-label={label} className="space-y-2 rounded-xl border border-white/10 p-3">
                            <div className="flex flex-wrap items-center gap-3">
                                <div className="min-w-0 flex-1">
                                    <p className="flex items-center gap-2 text-sm font-medium text-slate-100">
                                        {label}
                                        {backfill && <Badge variant="outline" className="text-[10px]">{STATUS_LABELS[backfill.status] || backfill.status}</Badge>}
                                    </p>
                                    <p className="text-xs text-slate-300">{describe(backfill)}</p>
                                    {backfill?.error && <p className="text-xs text-red-200">{backfill.error}</p>}
                                </div>
                                {active ? (
                                    <Button variant="outline" size="sm" disabled={pending !== null || backfill.status === 'stopping'}
                                        onClick={() => run(provider, () => stopBackfill(provider, mangaSlug), 'Arrêt demandé.')}>
                                        <Square className="mr-1 h-3.5 w-3.5" /> Arrêter
                                    </Button>
                                ) : (
                                    <Button variant="outline" size="sm" disabled={disabled || pending !== null}
                                        onClick={() => run(provider, () => start(mangaSlug), 'Calcul démarré.')}>
                                        {pending === provider ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : <Sparkles className="mr-1 h-3.5 w-3.5" />}
                                        Lancer
                                    </Button>
                                )}
                            </div>
                            {active && backfill.total > 0 && (
                                <Progress value={((backfill.processed + (backfill.skipped || 0) + (backfill.failed || 0)) / backfill.total) * 100} aria-label={`Avancement ${label}`} className="h-1.5" />
                            )}
                        </li>
                    );
                })}
            </ul>
        </section>
    );
}
