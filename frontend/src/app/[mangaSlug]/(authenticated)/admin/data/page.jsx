"use client";

import React, { useCallback, useEffect, useState } from 'react';
import Image from 'next/image';
import { BookOpen, ChevronRight, FileText, ImageOff, Layers, Loader2 } from 'lucide-react';
import AdminCatalogActions from '@/components/AdminCatalogActions';
import BubbleHistory from '@/components/moderation/BubbleHistory';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { ScrollArea } from '@/components/ui/scroll-area';
import { useAuth } from '@/context/AuthContext';
import { useManga } from '@/context/MangaContext';
import { getAdminBubblesForPage, getAdminHierarchy } from '@/lib/api';
import { fetchOriginalPageThumbnail } from '@/lib/pageImageClient';
import { getBubbleStatusLabel, getPageStatusLabel } from '@/lib/statusLabels';
import { getSupabaseSession } from '@/lib/supabaseSession';
import { cn } from '@/lib/utils';

const PAGE_TONES = {
    completed: 'bg-emerald-700',
    pending_review: 'bg-amber-700',
    in_progress: 'bg-blue-700',
};
const BUBBLE_TONES = {
    'Validé': 'border-emerald-400/40 bg-emerald-500/12 text-emerald-300',
    'Rejeté': 'border-red-400/40 bg-red-500/12 text-red-300',
};
const BUBBLE_COUNTERS = [
    { statut: 'Validé', label: 'Validées', className: 'text-emerald-300' },
    { statut: 'Proposé', label: 'En attente', className: 'text-[#8dbbff]' },
    { statut: 'Rejeté', label: 'Refusées', className: 'text-red-300' },
];

const countPages = (tome) => tome.chapitres.reduce((sum, chapter) => sum + chapter.pages.length, 0);
const Spinner = ({ label }) => (
    <div role="status" aria-label={label} className="flex justify-center p-8"><Loader2 className="h-6 w-6 animate-spin text-slate-400" /></div>
);

/** Object URLs of a chapter's thumbnails, released as soon as another chapter is shown. */
function useChapterThumbnails(chapter, userId) {
    const chapterId = chapter?.id;
    const pageIds = chapter?.pages.map((page) => page.id).join(',');
    const [state, setState] = useState({ chapterId: null, urls: {} });

    useEffect(() => {
        if (!pageIds || !userId) return undefined;
        const controller = new AbortController();
        const objectUrls = [];
        const store = (pageId, url) => setState((current) => ({
            chapterId, urls: { ...(current.chapterId === chapterId ? current.urls : {}), [pageId]: url },
        }));
        const load = async (pageId) => {
            const session = await getSupabaseSession({ required: true, expectedUserId: userId });
            const blob = await fetchOriginalPageThumbnail(pageId, session.access_token, { width: 320, signal: controller.signal, expectedUserId: userId });
            if (controller.signal.aborted) return;
            const url = URL.createObjectURL(blob);
            objectUrls.push(url);
            store(pageId, url);
        };
        for (const pageId of pageIds.split(',')) {
            load(pageId).catch(() => { if (!controller.signal.aborted) store(pageId, null); });
        }
        return () => {
            controller.abort();
            objectUrls.forEach((url) => URL.revokeObjectURL(url));
        };
    }, [chapterId, pageIds, userId]);

    return state.chapterId === chapterId ? state.urls : {};
}

function usePageBubbles(pageId) {
    const [attempt, setAttempt] = useState(0);
    const [result, setResult] = useState(null);
    useEffect(() => {
        if (!pageId) return undefined;
        let active = true;
        getAdminBubblesForPage(pageId)
            .then(({ data }) => { if (active) setResult({ pageId, attempt, bubbles: data }); })
            .catch((error) => {
                console.error(error);
                if (active) setResult({ pageId, attempt, error: true });
            });
        return () => { active = false; };
    }, [pageId, attempt]);
    const current = result?.pageId === pageId && result?.attempt === attempt ? result : null;
    return { bubbles: current?.bubbles ?? null, error: Boolean(current?.error), retry: () => setAttempt((value) => value + 1) };
}

function PageThumbnail({ url, number }) {
    if (url === undefined) return <Loader2 className="h-6 w-6 animate-spin text-slate-400" />;
    if (url === null) return <ImageOff aria-label="Image indisponible" className="h-6 w-6 text-red-300" />;
    return <Image src={url} alt={`Page ${number}`} fill sizes="(max-width: 768px) 50vw, 20vw" className="object-cover" unoptimized />;
}

function BubbleTable({ bubbles, onSelect }) {
    return (
        <div className="space-y-6">
            <div className="grid grid-cols-4 gap-4">
                <div className="flex flex-col items-center rounded border border-white/12 bg-white/[0.055] p-3">
                    <span className="text-xs text-slate-400">Total</span>
                    <span className="text-xl font-bold text-white">{bubbles.length}</span>
                </div>
                {BUBBLE_COUNTERS.map(({ statut, label, className }) => (
                    <div key={statut} className="flex flex-col items-center rounded border border-white/12 bg-white/[0.055] p-3">
                        <span className={cn('text-xs', className)}>{label}</span>
                        <span className="text-xl font-bold text-white">{bubbles.filter((bubble) => bubble.statut === statut).length}</span>
                    </div>
                ))}
            </div>
            <ul className="overflow-hidden rounded-md border border-white/12 bg-[#040d18]/60">
                {bubbles.map((bubble, index) => (
                    <li key={bubble.id} className="border-b border-white/8 last:border-0">
                        <button
                            type="button"
                            onClick={() => onSelect(bubble)}
                            aria-label={`Historique de la bulle ${bubble.order || index + 1}`}
                            className="grid w-full grid-cols-12 items-center gap-2 p-3 text-left text-sm outline-none hover:bg-white/[0.05] focus-visible:bg-white/10"
                        >
                            <span className="col-span-1 text-center font-mono text-slate-400">{bubble.order || index + 1}</span>
                            <span className="col-span-3">
                                <Badge variant="outline" className={cn('whitespace-normal px-1 text-[10px]', BUBBLE_TONES[bubble.statut] || 'border-[#8dbbff]/40 bg-[#3d86ff]/12 text-[#bcd6ff]')}>
                                    {getBubbleStatusLabel(bubble.statut)}
                                </Badge>
                            </span>
                            <span className="col-span-6 line-clamp-2 font-medium text-slate-200" title={bubble.texte_propose}>
                                {bubble.texte_propose || <span className="italic text-slate-400">Vide</span>}
                            </span>
                            <span className="col-span-2 font-mono text-xs text-slate-400" title="Position puis taille, en pixels">
                                {bubble.x}, {bubble.y}<br />{bubble.w} × {bubble.h}
                            </span>
                        </button>
                    </li>
                ))}
            </ul>
        </div>
    );
}

export default function AdminDataPage() {
    const { currentManga, mangaSlug } = useManga();
    const { session } = useAuth();
    const userId = session?.user?.id;

    const [hierarchy, setHierarchy] = useState(null);
    const [loadError, setLoadError] = useState(false);
    const [refresh, setRefresh] = useState(0);
    const [selection, setSelection] = useState({ tomeId: null, chapterId: null, pageId: null });
    const [historyBubble, setHistoryBubble] = useState(null);

    // Selections are ids, so a rename or a deletion is reflected by the next load.
    const selectedTome = hierarchy?.find((tome) => tome.id === selection.tomeId);
    const selectedChapter = selectedTome?.chapitres.find((chapter) => chapter.id === selection.chapterId);
    const selectedPage = selectedChapter?.pages.find((page) => page.id === selection.pageId);
    const thumbnails = useChapterThumbnails(selectedChapter, userId);
    const { bubbles, error: bubblesError, retry: retryBubbles } = usePageBubbles(selectedPage?.id);

    useEffect(() => {
        if (!userId || !mangaSlug) return undefined;
        let active = true;
        getAdminHierarchy()
            .then(({ data }) => {
                if (!active) return;
                setHierarchy(data);
                setLoadError(false);
            })
            .catch((error) => {
                console.error('Error loading hierarchy', error);
                if (active) setLoadError(true);
            });
        return () => { active = false; };
    }, [userId, mangaSlug, refresh]);

    const reload = useCallback(() => setRefresh((value) => value + 1), []);

    return (
        <div className="container mx-auto h-full max-w-7xl overflow-y-auto px-4 py-10 sm:px-6">
            <title>{currentManga ? `Explorateur : ${currentManga.titre}` : 'Explorateur de données'}</title>
            <div className="mb-8 flex flex-col justify-between gap-4 md:flex-row md:items-center">
                <h1 className="poneglyph-title flex items-center gap-2 text-xl font-bold">
                    <Layers className="h-5 w-5 text-[#8dbbff]" /> Explorateur de données
                </h1>
                <p className="text-sm text-slate-400">Tomes &gt; Chapitres &gt; Pages &gt; Bulles</p>
            </div>

            {loadError && (
                <div role="alert" className="mb-4 flex items-center justify-between gap-4 rounded-xl border border-red-400/30 bg-red-500/10 p-4 text-sm text-red-200">
                    Les données n’ont pas pu être {hierarchy ? 'actualisées' : 'chargées'}.
                    <Button variant="outline" size="sm" onClick={reload}>Réessayer</Button>
                </div>
            )}

            <div className="poneglyph-panel flex min-h-[720px] flex-1 overflow-hidden rounded-xl">
                <div className="flex min-h-0 w-1/4 min-w-[250px] flex-col border-r border-white/10 bg-white/[0.045]">
                    <h2 className="shrink-0 border-b border-white/10 bg-white/[0.055] p-3 font-semibold text-slate-200">Tomes</h2>
                    <ScrollArea className="h-full flex-1">
                        {!hierarchy ? !loadError && <Spinner label="Chargement des tomes" /> : hierarchy.length === 0 ? (
                            <p className="p-6 text-center text-sm text-slate-400">Aucun tome.</p>
                        ) : (
                            <ul className="space-y-1 p-2">
                                {hierarchy.map((tome) => {
                                    const open = selectedTome?.id === tome.id;
                                    return (
                                        <li key={tome.id} className="space-y-1">
                                            <div className={cn('flex items-center rounded-md', open ? 'bg-[#3d86ff]/16' : 'hover:bg-white/8')}>
                                                <button
                                                    type="button"
                                                    aria-expanded={open}
                                                    title={tome.titre}
                                                    onClick={() => setSelection({ tomeId: open ? null : tome.id, chapterId: null, pageId: null })}
                                                    className={cn('flex flex-1 items-center gap-2 p-2 text-left text-sm', open ? 'font-medium text-white' : 'text-slate-300')}
                                                >
                                                    <BookOpen className="h-4 w-4" /> Tome {tome.numero}
                                                    <ChevronRight className={cn('ml-auto h-4 w-4', open && 'rotate-90')} />
                                                </button>
                                                {open && <AdminCatalogActions kind="tome" item={tome} pageCount={countPages(tome)} onChanged={reload} onDeleted={reload} />}
                                            </div>
                                            {open && (
                                                <ul className="ml-4 mt-1 space-y-1 border-l-2 border-white/12 pl-2">
                                                    {tome.chapitres.map((chapter) => {
                                                        const selected = selectedChapter?.id === chapter.id;
                                                        return (
                                                            <li key={chapter.id} className={cn('flex items-center rounded-md', selected ? 'bg-white/10 ring-1 ring-[#8dbbff]/30' : 'hover:bg-white/8')}>
                                                                <button
                                                                    type="button"
                                                                    aria-pressed={selected}
                                                                    title={chapter.titre}
                                                                    onClick={() => setSelection({ tomeId: tome.id, chapterId: chapter.id, pageId: null })}
                                                                    className={cn('flex flex-1 items-center justify-between p-2 text-left text-sm', selected ? 'text-[#8dbbff]' : 'text-slate-300')}
                                                                >
                                                                    Chapitre {chapter.numero}
                                                                    <Badge variant="secondary" className="h-5 text-[10px]">{chapter.pages.length} p.</Badge>
                                                                </button>
                                                                {selected && <AdminCatalogActions kind="chapter" item={chapter} pageCount={chapter.pages.length} onChanged={reload} onDeleted={reload} />}
                                                            </li>
                                                        );
                                                    })}
                                                </ul>
                                            )}
                                        </li>
                                    );
                                })}
                            </ul>
                        )}
                    </ScrollArea>
                </div>

                <div className="flex min-h-0 w-1/4 min-w-[250px] flex-col border-r border-white/10 bg-white/[0.03]">
                    <h2 className="flex shrink-0 justify-between border-b border-white/10 bg-white/[0.045] p-3 font-semibold text-slate-200">
                        Pages
                        {selectedChapter && <span className="self-center text-xs font-normal text-slate-400">Chapitre {selectedChapter.numero}</span>}
                    </h2>
                    <ScrollArea className="h-full flex-1">
                        {!selectedChapter ? (
                            <div className="flex h-full flex-col items-center justify-center p-8 text-center text-slate-400">
                                <BookOpen className="mb-2 h-10 w-10 opacity-20" />
                                <p>Sélectionnez un chapitre</p>
                            </div>
                        ) : (
                            <div className="grid grid-cols-2 gap-2 p-2">
                                {selectedChapter.pages.map((page) => (
                                    <button
                                        key={page.id}
                                        type="button"
                                        aria-pressed={selectedPage?.id === page.id}
                                        onClick={() => setSelection((current) => ({ ...current, pageId: page.id }))}
                                        className={cn(
                                            'flex flex-col items-center gap-1 overflow-hidden rounded border p-2 transition-colors',
                                            selectedPage?.id === page.id
                                                ? 'border-[#3d86ff] bg-[#3d86ff]/12 ring-1 ring-[#8dbbff]/40'
                                                : 'border-white/12 bg-white/[0.055] hover:border-[#8dbbff]/38',
                                        )}
                                    >
                                        <span className="relative flex aspect-[2/3] w-full items-center justify-center overflow-hidden rounded bg-[#040d18]">
                                            <PageThumbnail url={thumbnails[page.id]} number={page.numero_page} />
                                        </span>
                                        <span className="text-xs font-medium text-slate-200">Page {page.numero_page}</span>
                                        <Badge className={cn('h-auto whitespace-normal px-1 text-center text-[10px] text-white', PAGE_TONES[page.statut] || 'bg-slate-600')}>
                                            {getPageStatusLabel(page.statut)}
                                        </Badge>
                                        <span className="text-[10px] text-slate-400">{page.bulles[0]?.count || 0} bulles</span>
                                    </button>
                                ))}
                            </div>
                        )}
                    </ScrollArea>
                </div>

                <div className="flex min-h-0 flex-1 flex-col bg-[#030a13]/28">
                    <h2 className="flex shrink-0 justify-between border-b border-white/10 bg-white/[0.045] p-3 font-semibold text-slate-200">
                        Détail des bulles
                        {selectedPage && <span className="self-center text-xs font-normal text-slate-400">Page {selectedPage.numero_page}</span>}
                    </h2>
                    <div className="relative flex-1">
                        <ScrollArea className="absolute inset-0 h-full w-full">
                            <div className="p-4">
                                {!selectedPage ? (
                                    <div className="flex min-h-[300px] flex-col items-center justify-center p-8 text-center text-slate-400">
                                        <FileText className="mb-2 h-10 w-10 opacity-20" />
                                        <p>Sélectionnez une page pour voir les bulles</p>
                                    </div>
                                ) : bubblesError ? (
                                    <div role="alert" className="space-y-3 py-8 text-center text-sm text-red-200">
                                        <p>Les bulles n’ont pas pu être chargées.</p>
                                        <Button variant="outline" size="sm" onClick={retryBubbles}>Réessayer</Button>
                                    </div>
                                ) : !bubbles ? <Spinner label="Chargement des bulles" /> : bubbles.length === 0 ? (
                                    <p className="py-8 text-center text-slate-400">Aucune bulle sur cette page.</p>
                                ) : (
                                    <BubbleTable bubbles={bubbles} onSelect={setHistoryBubble} />
                                )}
                            </div>
                        </ScrollArea>
                    </div>
                </div>
            </div>

            <Dialog open={!!historyBubble} onOpenChange={(open) => !open && setHistoryBubble(null)}>
                <DialogContent className="flex max-h-[80vh] max-w-2xl flex-col">
                    <DialogHeader>
                        <DialogTitle>Historique de la bulle</DialogTitle>
                        <DialogDescription>Identifiant : {historyBubble?.id}</DialogDescription>
                    </DialogHeader>
                    <div className="min-h-0 flex-1 overflow-y-auto pr-2">
                        {historyBubble && <BubbleHistory bubbleId={historyBubble.id} />}
                    </div>
                </DialogContent>
            </Dialog>
        </div>
    );
}
