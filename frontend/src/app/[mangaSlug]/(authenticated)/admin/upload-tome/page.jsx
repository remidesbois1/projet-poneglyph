"use client";

import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { AlertCircle, ArrowLeft, CheckCircle2, Loader2, MousePointerClick, Trash2, Undo2, X } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';
import { useAuth } from '@/context/AuthContext';
import { useManga } from '@/context/MangaContext';
import { useUnsavedWork } from '@/hooks/useUnsavedWork';
import { createTomeChapters, uploadTomePage } from '@/lib/adminApi';
import { GOOGLE_API_KEY_STORAGE_KEY, readAiKey } from '@/lib/aiKeys';
import { getChapitres, getPages, getTomes } from '@/lib/api';
import { analyzeVolumeSummary } from '@/lib/geminiClient';
import { encodeTomePage, readTomeArchive, releaseThumbnails } from '@/lib/tomeArchive';
import {
    analyzeTomePages, findExistingChapterNumbers, getChapterIssues, importTome,
} from '@/lib/tomeImport';
import { cn } from '@/lib/utils';
import { CHAPTER_COLORS } from './chapterColors';
import ChapterPanel from './ChapterPanel';
import PageGrid from './PageGrid';
import RemovedPages from './RemovedPages';
import ResultStep from './ResultStep';
import SourceStep from './SourceStep';
import { usePageTypeClassifier } from './usePageTypeClassifier';
import { EMPTY_DRAFT, useTomeDraft } from './useTomeDraft';

const STEPS = ['Extraction', 'Organisation', 'Bilan'];
const NO_NUMBERS = new Set();

const loadExistingNumbers = (tomeId) => findExistingChapterNumbers(tomeId, { getChapters: getChapitres, getChapterPages: getPages });

function Stepper({ step }) {
    return (
        <ol className="mb-8 flex items-center gap-2">
            {STEPS.map((label, index) => {
                const number = index + 1;
                return (
                    <li key={label} aria-current={step === number ? 'step' : undefined} className={cn('flex items-center gap-2', number < STEPS.length && 'flex-1')}>
                        <span className={cn('flex h-10 w-10 items-center justify-center rounded-full text-sm font-bold', step >= number ? 'bg-[#3d86ff] text-white' : 'bg-white/8 text-slate-400')}>
                            {step > number ? <CheckCircle2 className="h-5 w-5" /> : number}
                        </span>
                        <span className={cn('text-sm font-medium', step >= number ? 'text-slate-200' : 'text-slate-400')}>{label}</span>
                        {number < STEPS.length && <span className={cn('h-0.5 flex-1 rounded', step > number ? 'bg-[#3d86ff]' : 'bg-white/12')} />}
                    </li>
                );
            })}
        </ol>
    );
}

export default function UploadTomePage() {
    const { user } = useAuth();
    const { mangaSlug } = useManga();
    const params = useParams();
    const adminHref = `/${params.mangaSlug}/admin?tab=content`;
    const classify = usePageTypeClassifier();

    const [step, setStep] = useState(1);
    const [error, setError] = useState('');
    const [tomes, setTomes] = useState([]);
    const [tomeId, setTomeId] = useState('');
    const [existing, setExisting] = useState({ tomeId: null, numbers: NO_NUMBERS });

    const [extracting, setExtracting] = useState(false);
    const [extractProgress, setExtractProgress] = useState(0);
    const [analysis, setAnalysis] = useState(null);

    const [uploading, setUploading] = useState(false);
    const [stopping, setStopping] = useState(false);
    const [progress, setProgress] = useState(null);
    const [results, setResults] = useState([]);

    const locked = uploading || analysis !== null;
    const {
        draft, setDraft, selectedIds, assigningId, rangeStartId, lastRemovedPages, clearInteractions, stopAssigning,
        clickPage, removeSelected, restore, addChapter, changeChapter, removeChapter, toggleAssigning,
    } = useTomeDraft({ locked, shortcutsEnabled: step === 2 });
    const { pages, chapters, removedPages } = draft;
    const existingNumbers = existing.tomeId === tomeId ? existing.numbers : NO_NUMBERS;
    const issues = getChapterIssues(chapters, pages, existingNumbers);
    const unassignedCount = pages.filter((page) => !page.chapterId).length;
    const doublePageCount = pages.filter((page) => page.isDoublePage).length;
    const assigningChapter = chapters.find((chapter) => chapter.id === assigningId);
    const hasRemainingWork = step === 2 || (step === 3 && results.some((result) => result.status !== 'created'));
    useUnsavedWork(extracting || uploading || hasRemainingWork);

    // Lives for the whole screen: thumbnails to free, transfer to stop, pages already stored.
    const ownedPagesRef = useRef([]);
    const controllerRef = useRef(null);
    const importRef = useRef({ id: null, uploads: new Map() });
    useEffect(() => () => {
        controllerRef.current?.abort();
        releaseThumbnails(ownedPagesRef.current);
        ownedPagesRef.current = [];
    }, []);

    useEffect(() => {
        if (!user?.id || !mangaSlug) return undefined;
        const controller = new AbortController();
        getTomes(mangaSlug, { signal: controller.signal })
            .then(({ data }) => setTomes([...data].sort((left, right) => right.numero - left.numero)))
            .catch(() => { if (!controller.signal.aborted) setError('Impossible de charger les tomes. Rechargez la page.'); });
        return () => controller.abort();
    }, [user?.id, mangaSlug]);

    useEffect(() => {
        if (!tomeId) return undefined;
        let active = true;
        // Early hint only: the import checks again right before sending anything.
        loadExistingNumbers(tomeId)
            .then((numbers) => { if (active) setExisting({ tomeId, numbers }); })
            .catch(() => {});
        return () => { active = false; };
    }, [tomeId]);

    const reset = () => {
        releaseThumbnails(ownedPagesRef.current);
        ownedPagesRef.current = [];
        importRef.current = { id: null, uploads: new Map() };
        setDraft(EMPTY_DRAFT);
        setResults([]);
        clearInteractions();
        setTomeId('');
        setError('');
        setStep(1);
    };

    const openArchive = async (file) => {
        const controller = new AbortController();
        controllerRef.current = controller;
        setExtracting(true);
        setExtractProgress(0);
        setError('');
        let extracted;
        try {
            extracted = await readTomeArchive(file, { onProgress: setExtractProgress, signal: controller.signal });
        } catch (failure) {
            if (controller.signal.aborted) return;
            console.error('Tome extraction error:', failure);
            setError(`L’archive n’a pas pu être lue. ${failure.message}`);
            return;
        } finally {
            setExtracting(false);
        }
        if (controller.signal.aborted) {
            releaseThumbnails(extracted);
            return;
        }
        ownedPagesRef.current = extracted;
        importRef.current = { id: crypto.randomUUID(), uploads: new Map() };
        setDraft({ ...EMPTY_DRAFT, pages: extracted });
        setStep(2);
        setAnalysis({ stage: 'classification', percent: 0 });
        const analyzed = await analyzeTomePages(extracted, {
            classify: (candidates) => classify(candidates, (ratio) => setAnalysis({ stage: 'classification', percent: Math.round(ratio * 50) })),
            analyzeSummary: analyzeVolumeSummary,
            apiKey: readAiKey(GOOGLE_API_KEY_STORAGE_KEY),
            onStage: () => setAnalysis({ stage: 'summary', percent: 60 }),
        });
        setDraft(analyzed);
        setAnalysis(null);
    };

    const runImport = async (targets, isRetry) => {
        const controller = new AbortController();
        controllerRef.current = controller;
        stopAssigning();
        setUploading(true);
        setStopping(false);
        setProgress(null);
        setError('');
        try {
            const outcome = await importTome({
                tomeId, chapters: targets, pages, isRetry,
                importId: importRef.current.id, uploads: importRef.current.uploads,
                loadExistingNumbers, encodePage: encodeTomePage, uploadPage: uploadTomePage, createChapters: createTomeChapters,
                onProgress: setProgress, signal: controller.signal,
            });
            const byChapter = new Map(outcome.map((result) => [result.chapterId, result]));
            setResults((current) => (isRetry ? current.map((result) => byChapter.get(result.chapterId) ?? result) : outcome));
            setStep(3);
        } catch (failure) {
            console.error('Tome import error:', failure);
            if (failure.numbers) setExisting({ tomeId, numbers: new Set([...existingNumbers, ...failure.numbers]) });
            setError(failure.numbers
                ? failure.message
                : 'Impossible de vérifier les chapitres existants. Rien n’a été envoyé ; réessayez.');
        } finally {
            setUploading(false);
        }
    };
    const stopImport = () => {
        setStopping(true);
        controllerRef.current?.abort();
    };
    const retryFailed = () => {
        const failed = new Set(results.filter((result) => result.status === 'failed').map((result) => result.chapterId));
        return runImport(chapters.filter((chapter) => failed.has(chapter.id)), true);
    };
    const fixRemaining = () => {
        const created = new Set(results.filter((result) => result.status === 'created').map((result) => result.chapterId));
        // Page positions may change now, so the next files must not share the previous keys.
        importRef.current = { ...importRef.current, id: crypto.randomUUID() };
        setExisting((current) => ({
            tomeId, numbers: new Set([
                ...(current.tomeId === tomeId ? current.numbers : []),
                ...results.filter((result) => result.status !== 'failed').map((result) => result.numero),
            ]),
        }));
        setDraft((current) => ({
            ...current,
            chapters: current.chapters.filter((chapter) => !created.has(chapter.id)),
            pages: current.pages.filter((page) => !created.has(page.chapterId)),
        }));
        setStep(2);
    };

    let blockedReason = '';
    if (!chapters.length) blockedReason = 'Ajoutez au moins un chapitre.';
    else if (unassignedCount) blockedReason = `${unassignedCount} page(s) sans chapitre.`;
    else if (issues.size) blockedReason = issues.values().next().value;

    const automaticRemovals = removedPages.filter((page) => page.removalReason !== 'manual').length;
    const assigningColors = CHAPTER_COLORS[assigningChapter?.colorIndex ?? 0];

    return (
        <div className="container mx-auto h-full max-w-7xl space-y-8 overflow-y-auto px-4 py-10">
            <div className="flex items-center gap-4 border-b border-white/10 pb-6">
                <Button asChild variant="ghost" size="icon" className="shrink-0">
                    <Link href={adminHref} aria-label="Retour à l’administration"><ArrowLeft className="h-5 w-5" /></Link>
                </Button>
                <div>
                    <h1 className="poneglyph-title text-3xl font-extrabold">Importer un tome</h1>
                    <p className="poneglyph-muted mt-1">
                        Importez un tome complet (.cbz), triez les pages et répartissez-les en chapitres.
                    </p>
                </div>
            </div>

            <Stepper step={step} />

            {error && (
                <Alert variant="destructive">
                    <AlertCircle className="h-4 w-4" />
                    <AlertDescription>{error}</AlertDescription>
                </Alert>
            )}

            {step === 1 && (
                <SourceStep
                    tomes={tomes} tomeId={tomeId} onTomeChange={setTomeId} onFile={openArchive}
                    extracting={extracting} extractProgress={extractProgress}
                />
            )}

            {step === 2 && (
                <div className="grid grid-cols-1 gap-6 xl:grid-cols-[1fr_380px]">
                    <div className="space-y-4">
                        <div className="flex flex-wrap items-center gap-3">
                            <h2 className="text-xl font-bold text-white">Pages ({pages.length})</h2>
                            {doublePageCount > 0 && (
                                <span className="rounded-full border border-sky-400/35 bg-sky-500/10 px-2 py-1 text-xs font-medium text-sky-200">
                                    {doublePageCount} double(s) page(s) détectée(s)
                                </span>
                            )}
                            {unassignedCount > 0 && (
                                <span className="rounded-full border border-amber-400/35 bg-amber-500/14 px-2 py-1 text-xs font-medium text-amber-200">
                                    {unassignedCount} non assignée(s)
                                </span>
                            )}
                            <div className="ml-auto flex items-center gap-2">
                                {lastRemovedPages.length > 0 && (
                                    <Button variant="outline" size="sm" disabled={locked} onClick={() => restore(lastRemovedPages)}>
                                        <Undo2 className="mr-1 h-4 w-4" /> Annuler la suppression ({lastRemovedPages.length})
                                    </Button>
                                )}
                                {selectedIds.size > 0 && (
                                    <Button variant="destructive" size="sm" disabled={locked} onClick={removeSelected}>
                                        <Trash2 className="mr-1 h-4 w-4" /> Supprimer ({selectedIds.size})
                                    </Button>
                                )}
                            </div>
                        </div>

                        {analysis && (
                            <Alert className="border-[#3d86ff]/35 bg-[#3d86ff]/10 text-slate-100">
                                <Loader2 className="h-4 w-4 animate-spin text-[#8dbbff]" />
                                <AlertDescription className="space-y-2">
                                    <div className="flex w-full items-center justify-between gap-3 text-sm">
                                        <span>{analysis.stage === 'summary' ? 'Lecture du sommaire par Gemini…' : 'Analyse locale des pages…'}</span>
                                        <span>{analysis.percent} %</span>
                                    </div>
                                    <Progress value={analysis.percent} aria-label="Analyse des pages" className="h-1.5" />
                                </AlertDescription>
                            </Alert>
                        )}

                        {!analysis && automaticRemovals > 0 && (
                            <Alert className="border-emerald-400/35 bg-emerald-500/10 text-slate-100">
                                <CheckCircle2 className="h-4 w-4 text-emerald-300" />
                                <AlertDescription className="text-sm text-slate-200">
                                    {automaticRemovals} page(s) d’annexe ou de sommaire retirée(s) automatiquement.
                                    Vérifiez-les ci-dessous : vous pouvez les remettre.
                                </AlertDescription>
                            </Alert>
                        )}

                        {draft.warning && (
                            <Alert className="border-amber-400/35 bg-amber-500/10 text-amber-100">
                                <AlertCircle className="h-4 w-4" />
                                <AlertDescription>{draft.warning}</AlertDescription>
                            </Alert>
                        )}

                        <RemovedPages pages={removedPages} disabled={locked} onRestore={restore} />

                        {assigningChapter && (
                            <div role="status" className={cn('flex items-center gap-3 rounded-xl border-2 border-dashed px-4 py-3 text-sm font-medium', assigningColors.border, assigningColors.bg, assigningColors.text)}>
                                <MousePointerClick className="h-5 w-5" />
                                {rangeStartId
                                    ? `Choisissez la dernière page (début : page ${pages.findIndex((page) => page.id === rangeStartId) + 1})`
                                    : `Choisissez la première page de « ${assigningChapter.titre} »`}
                                <Button variant="ghost" size="sm" onClick={stopAssigning}><X className="h-4 w-4" /> Annuler</Button>
                            </div>
                        )}

                        <PageGrid
                            pages={pages} chapters={chapters} selectedIds={selectedIds} rangeStartId={rangeStartId}
                            disabled={locked} onPageClick={clickPage}
                        />
                    </div>

                    <ChapterPanel
                        tomes={tomes} tomeId={tomeId} onTomeChange={setTomeId} chapters={chapters} pages={pages} issues={issues}
                        assigningId={assigningId} disabled={locked} blockedReason={blockedReason}
                        onAdd={addChapter} onChange={changeChapter} onRemove={removeChapter} onAssign={toggleAssigning}
                        onImport={() => runImport(chapters, false)} uploading={uploading} progress={progress}
                        stopping={stopping} onStop={stopImport}
                    />
                </div>
            )}

            {step === 3 && (
                <ResultStep
                    results={results} uploading={uploading} progress={progress} adminHref={adminHref}
                    onRetry={retryFailed} onFix={fixRemaining} onRestart={reset}
                />
            )}
        </div>
    );
}
