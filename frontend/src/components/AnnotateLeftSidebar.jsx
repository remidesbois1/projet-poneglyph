import React from 'react';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from '@/components/ui/select';
import {
    ArrowLeft,
    ChevronLeft,
    ChevronRight,
    Download,
    FileText,
    KeyRound,
    Loader2,
    ScanText,
    Settings2,
    X,
} from 'lucide-react';
import { DETECTION_DOWNLOAD_LABEL, OCR_RUNTIME_LABELS } from '@/lib/ocrModels';
import { PAGE_STATUS_OPTIONS, getPageStatusLabel } from '@/lib/statusLabels';
import { cn } from '@/lib/utils';

const MODEL_GROUPS = [
    { scope: 'bubble', title: 'Bulles' },
    { scope: 'page', title: 'Page entière' },
];

const STEP_ICONS = { prepare: Download, setup: KeyRound, run: ScanText };

function formatPercent(value) {
    return Number.isFinite(value) ? `${Math.round(value)} %` : null;
}

function describeModelState(model) {
    if (model.status === 'loading') return [model.message, formatPercent(model.progress)].filter(Boolean).join(' · ');
    if (model.message) return model.message;
    if (model.status === 'download') return ['À télécharger', model.size].filter(Boolean).join(' · ');
    if (model.status === 'load') return ['À charger', model.size].filter(Boolean).join(' · ');
    return null;
}

/** The single page OCR button always shows the next step: load, configure, then run. */
function getPageOcrStep({ models, detectionStatus, detectionProgress, isRunning, isReviewing, reviewRemaining }) {
    if (isRunning) return { label: 'OCR en cours…', pending: true };
    if (isReviewing) {
        const count = reviewRemaining + 1;
        return { label: `${count} bulle${count > 1 ? 's' : ''} à vérifier`, pending: true };
    }
    const selected = models.filter((model) => model.selected);
    if (!selected.length) return { label: 'Choisissez un modèle' };
    const failed = detectionStatus === 'error' || selected.some((model) => model.status === 'load' && model.message);
    if (failed) return { label: 'Réessayer le chargement', action: 'prepare' };
    if (detectionStatus === 'idle' || selected.some((model) => model.status === 'load' || model.status === 'download')) {
        return { label: 'Charger les modèles', action: 'prepare' };
    }
    if (detectionStatus !== 'ready') {
        const progress = formatPercent(detectionProgress);
        return { label: `Chargement du détecteur${progress ? ` · ${progress}` : '…'}`, pending: true, cancellable: true };
    }
    if (selected.some((model) => model.status === 'loading')) return { label: 'Chargement des modèles…', pending: true, cancellable: selected.some((model) => model.status === 'loading' && model.engine === 'onnx') };
    if (selected.some((model) => model.status === 'setup')) return { label: 'Configurer l’accès API', action: 'setup' };
    if (selected.some((model) => model.status === 'unavailable')) return { label: 'Modèle indisponible' };
    return { label: 'Lancer l’OCR de la page', action: 'run' };
}

/** What the next click on "Charger les modèles" downloads, or null when nothing is missing. */
function describeDownload(models, detectionStatus) {
    const items = models
        .filter((model) => model.selected && (model.status === 'load' || model.status === 'download') && model.size)
        .map((model) => `${model.name} (${model.size})`);
    if (detectionStatus === 'idle' || detectionStatus === 'error') items.unshift(`détecteur de bulles (${DETECTION_DOWNLOAD_LABEL})`);
    return items.length ? `À charger : ${items.join(', ')}. Les fichiers sont téléchargés une seule fois, puis conservés sur cet appareil.` : null;
}

function readDescription(description) {
    if (typeof description !== 'string') return description;
    try {
        const parsed = JSON.parse(description);
        return typeof parsed === 'string' ? { content: parsed } : parsed;
    } catch {
        return { content: description };
    }
}

function OcrModelOption({ model, disabled, onToggle }) {
    const runtime = OCR_RUNTIME_LABELS[model.runtime];
    const detail = model.selected && model.status !== 'ready' ? describeModelState(model) : null;
    const progress = model.selected && model.status === 'loading' && Number.isFinite(model.progress)
        ? Math.max(0, Math.min(100, Math.round(model.progress)))
        : null;

    return (
        <li>
            <label className="flex min-h-9 cursor-pointer items-center gap-3 rounded-sm text-[13px] text-slate-300 hover:text-white has-[:disabled]:cursor-default has-[:disabled]:hover:text-slate-300">
                <input
                    type="checkbox"
                    aria-label={`${model.name} · ${runtime}`}
                    checked={model.selected}
                    disabled={disabled}
                    onChange={() => onToggle(model.key)}
                    className="h-4 w-4 shrink-0 cursor-pointer [color-scheme:dark] accent-sky-400 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-sky-400 disabled:cursor-default"
                />
                <span className="min-w-0 flex-1 truncate">
                    {model.name}
                    {model.lifecycle === 'experimental' && <span className="ml-1.5 text-[11px] text-slate-400" title="Modèle expérimental : il peut être retiré">bêta</span>}
                </span>
                <span className="shrink-0 text-[11px] text-slate-400">{[runtime, model.size].filter(Boolean).join(' · ')}</span>
            </label>
            {detail && (
                <p
                    className={cn(
                        'mb-1.5 ml-7 text-[11px] leading-4',
                        model.status === 'setup' || model.status === 'unavailable' ? 'text-amber-200/80' : 'text-slate-400'
                    )}
                >
                    {detail}
                </p>
            )}
            {progress !== null && (
                <progress
                    aria-label={`Préparation de ${model.name}`}
                    value={progress}
                    max={100}
                    className="mb-2 ml-7 block h-1 w-[calc(100%-1.75rem)] accent-sky-400"
                />
            )}
        </li>
    );
}

export default function AnnotateLeftSidebar({
    fromSearch,
    mangaSlug,
    page,
    chapterPages,
    navContext = {},
    goToPrev,
    goToNext,
    isGuest,
    role,
    isSandbox = false,
    ocrModels = [],
    canUseOcr = false,
    toggleOcrModel,
    onPrepareModels,
    onCancelPreparation,
    detectionStatus,
    detectionError,
    detectionProgress,
    canRunPageOcr = false,
    isPageOcrRunning = false,
    isReviewingPage = false,
    reviewRemaining = 0,
    onRunPageOcr,
    onCancelPageOcr,
    isSubmitting = false,
    setShowDescModal,
    setShowApiKeyModal,
    canSubmit = false,
    submitBlocker = null,
    handleSubmitPage,
    handlePageStatusChange,
    isUpdatingPageStatus,
    isOpenOnMobile = false,
    onCloseMobile,
}) {
    const description = !canUseOcr && !isGuest && !isSandbox ? readDescription(page?.description) : null;
    const canInlineEditStatus =
        role === 'Admin' &&
        page?.statut &&
        handlePageStatusChange &&
        !isSandbox;
    const busy = Boolean(isSubmitting || isPageOcrRunning || isReviewingPage);
    const step = getPageOcrStep({
        models: ocrModels,
        detectionStatus,
        detectionProgress,
        isRunning: isPageOcrRunning,
        isReviewing: isReviewingPage,
        reviewRemaining,
    });
    const downloadNote = step.action === 'prepare' ? describeDownload(ocrModels, detectionStatus) : null;
    const StepIcon = step.pending ? Loader2 : STEP_ICONS[step.action];
    const runStep = {
        prepare: onPrepareModels,
        setup: () => setShowApiKeyModal(true),
        run: onRunPageOcr,
    }[step.action];
    const stepDisabled = !runStep || step.pending || (step.action === 'run' && (!canRunPageOcr || isSubmitting));

    return (
        <aside
            aria-label="Outils d’annotation"
            className={cn(
                'h-full w-[288px] max-w-[calc(100vw-3rem)] shrink-0 flex-col border-r border-white/10 bg-[#0b1420] text-sm text-slate-200 lg:relative lg:z-40 lg:flex',
                isOpenOnMobile ? 'fixed inset-y-0 left-0 z-[60] flex shadow-2xl shadow-black/60' : 'hidden'
            )}
        >
            <header className="relative shrink-0 border-b border-white/10 p-4">
                {isOpenOnMobile && (
                    <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        aria-label="Fermer les outils"
                        onClick={onCloseMobile}
                        className="absolute right-2 top-2 text-slate-300 hover:bg-white/10 hover:text-white lg:hidden"
                    >
                        <X />
                    </Button>
                )}
                <Link
                    href={
                        !mangaSlug
                            ? '/'
                            : fromSearch
                              ? `/${mangaSlug}/search`
                              : `/${mangaSlug}/dashboard`
                    }
                    className="mb-5 inline-flex items-center gap-2 rounded-sm text-xs text-slate-400 transition-colors hover:text-white focus-visible:outline-2 focus-visible:outline-sky-400"
                >
                    <ArrowLeft size={14} />
                    {!mangaSlug
                        ? 'Accueil'
                        : fromSearch
                          ? 'Recherche'
                          : 'Tableau de bord'}
                </Link>
                <h2 className="text-base font-semibold text-white">
                    {page.chapitres
                        ? `Chapitre ${page.chapitres.numero}`
                        : 'Page de test'}
                    {page.chapitres?.tomes && (
                        <span className="ml-2 text-xs font-normal text-slate-400">
                            Tome {page.chapitres.tomes.numero}
                        </span>
                    )}
                </h2>
                <div className="mt-3 flex items-center justify-between gap-2">
                    {!isGuest && !isSandbox && (
                        <Button
                            variant="ghost"
                            size="icon"
                            aria-label="Page précédente"
                            disabled={!navContext.prev}
                            onClick={goToPrev}
                            className="text-slate-300 hover:bg-white/10 hover:text-white"
                        >
                            <ChevronLeft />
                        </Button>
                    )}
                    <span className="flex-1 text-center text-sm tabular-nums text-slate-200">
                        Page {page.numero_page || 1}
                        {chapterPages.length > 0 && (
                            <span className="text-slate-400">
                                {' '}
                                / {chapterPages.length}
                            </span>
                        )}
                    </span>
                    {!isGuest && !isSandbox && (
                        <Button
                            variant="ghost"
                            size="icon"
                            aria-label="Page suivante"
                            disabled={!navContext.next}
                            onClick={goToNext}
                            className="text-slate-300 hover:bg-white/10 hover:text-white"
                        >
                            <ChevronRight />
                        </Button>
                    )}
                </div>
                {!isSandbox && (
                    <div className="mt-3 flex items-center justify-between gap-3 border-t border-white/[0.06] pt-3">
                        <span className="text-xs text-slate-400">Statut</span>
                        {canInlineEditStatus ? (
                            <Select
                                value={page.statut}
                                onValueChange={handlePageStatusChange}
                                disabled={isUpdatingPageStatus}
                            >
                                <SelectTrigger
                                    aria-label="État de la page"
                                    className="h-8 w-auto gap-3 border-white/10 bg-transparent text-xs text-slate-200 shadow-none"
                                >
                                    <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                    {PAGE_STATUS_OPTIONS.map((status) => (
                                        <SelectItem
                                            key={status.value}
                                            value={status.value}
                                        >
                                            {status.label}
                                        </SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                        ) : (
                            <span className="text-xs text-slate-300">
                                {page?.statut ? getPageStatusLabel(page.statut) : 'Lecture publique'}
                            </span>
                        )}
                    </div>
                )}
            </header>

            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
                {canUseOcr && (
                    <section aria-labelledby="page-ocr-heading" className="space-y-4 p-4">
                        <h3 id="page-ocr-heading" className="font-medium text-white">
                            OCR de la page
                        </h3>
                        {MODEL_GROUPS.map((group) => {
                            const models = ocrModels.filter((model) => model.scope === group.scope);
                            if (!models.length) return null;
                            return (
                                <fieldset key={group.scope}>
                                    <legend className="mb-1 text-xs text-slate-400">
                                        {group.title}
                                    </legend>
                                    <ul>
                                        {models.map((model) => (
                                            <OcrModelOption
                                                key={model.key}
                                                model={model}
                                                disabled={busy}
                                                onToggle={toggleOcrModel}
                                            />
                                        ))}
                                    </ul>
                                </fieldset>
                            );
                        })}
                        {detectionStatus === 'error' && (
                            <p role="alert" className="text-xs leading-relaxed text-amber-200">
                                Le détecteur de bulles n’a pas pu être chargé. {detectionError}
                            </p>
                        )}
                    </section>
                )}
                {description && (
                    <section className="p-4 text-sm leading-relaxed text-slate-300">
                        <h3 className="mb-3 font-medium text-white">Description</h3>
                        <p>{description.content || 'Aucune description.'}</p>
                        {description.metadata?.arc && (
                            <p className="mt-4">
                                <span className="text-slate-400">Arc : </span>
                                {description.metadata.arc}
                            </p>
                        )}
                        {description.metadata?.characters?.length > 0 && (
                            <p className="mt-2">
                                <span className="text-slate-400">Personnages : </span>
                                {description.metadata.characters.join(', ')}
                            </p>
                        )}
                    </section>
                )}
            </div>

            {canUseOcr && (
                <footer className="shrink-0 border-t border-white/10 p-3">
                    <Button
                        onClick={runStep}
                        disabled={stepDisabled}
                        className="h-10 w-full bg-[#dbe5ef] text-[13px] font-medium text-[#0b1420] shadow-none hover:bg-[#f1f5f9]"
                    >
                        {StepIcon && <StepIcon className={step.pending ? 'animate-spin' : undefined} />}
                        {step.label}
                    </Button>
                    {downloadNote && <p className="mt-2 text-[11px] leading-4 text-slate-400">{downloadNote}</p>}
                    {step.cancellable && onCancelPreparation && (
                        <Button
                            variant="ghost"
                            onClick={onCancelPreparation}
                            className="mt-1 h-9 w-full text-[13px] text-slate-400 hover:bg-white/5 hover:text-white"
                        >
                            Annuler le chargement
                        </Button>
                    )}
                    {isPageOcrRunning && onCancelPageOcr && (
                        <Button
                            variant="ghost"
                            onClick={onCancelPageOcr}
                            className="mt-1 h-9 w-full text-[13px] text-slate-400 hover:bg-white/5 hover:text-white"
                        >
                            Annuler
                        </Button>
                    )}
                    <div className="mt-3 border-t border-white/[0.06] pt-2">
                        {!isSandbox && (
                            <Button
                                variant="ghost"
                                onClick={() => setShowDescModal(true)}
                                className="h-10 w-full justify-start text-[13px] text-slate-300 hover:bg-white/5 hover:text-white"
                            >
                                <FileText />
                                Métadonnées
                                <ChevronRight className="ml-auto text-slate-500" />
                            </Button>
                        )}
                        <Button
                            variant="ghost"
                            onClick={() => setShowApiKeyModal(true)}
                            className="h-10 w-full justify-start text-[13px] text-slate-300 hover:bg-white/5 hover:text-white"
                        >
                            <Settings2 />
                            Réglages API
                            <ChevronRight className="ml-auto text-slate-500" />
                        </Button>
                    </div>
                    {!isSandbox && (
                        <>
                            <Button
                                onClick={handleSubmitPage}
                                disabled={busy || !canSubmit || Boolean(submitBlocker)}
                                className="mt-2 h-10 w-full border border-white/20 bg-transparent text-[13px] font-medium text-slate-200 shadow-none hover:bg-white/10"
                            >
                                {page.statut === 'completed'
                                    ? 'Page validée'
                                    : page.statut === 'pending_review'
                                      ? 'En attente de validation'
                                      : 'Envoyer en validation'}
                            </Button>
                            {canSubmit && submitBlocker && <p role="status" className="mt-2 text-xs leading-relaxed text-amber-200">{submitBlocker}</p>}
                        </>
                    )}
                </footer>
            )}
        </aside>
    );
}
