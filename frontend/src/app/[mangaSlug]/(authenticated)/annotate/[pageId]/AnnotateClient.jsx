"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useParams, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { arrayMove } from '@dnd-kit/sortable';
import { AlertCircle, ArrowLeft, ChevronLeft, ChevronRight, FileText, Loader2, RefreshCcw, Send, Settings2, Shield } from 'lucide-react';
import { toast } from 'sonner';
import AiAccessDialog from '@/components/AiAccessDialog';
import AnnotateAnnotationSidebar from '@/components/AnnotateAnnotationSidebar';
import AnnotateCanvas from '@/components/AnnotateCanvas';
import AnnotateEditorDialog from '@/components/AnnotateEditorDialog';
import AnnotateLeftSidebar from '@/components/AnnotateLeftSidebar';
import AnnotateMetadataModal from '@/components/AnnotateMetadataModal';
import SubmitPageDialog from '@/components/SubmitPageDialog';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { useAuth } from '@/context/AuthContext';
import { useManga } from '@/context/MangaContext';
import { useAnnotatedPage } from '@/hooks/useAnnotatedPage';
import { useAnnotationEditor } from '@/hooks/useAnnotationEditor';
import { useAnnotationImage } from '@/hooks/useAnnotationImage';
import { useAnnotationMetadata } from '@/hooks/useAnnotationMetadata';
import { isLocalBubble, usePageBubbles } from '@/hooks/usePageBubbles';
import { getApiErrorMessage, usePageResource } from '@/hooks/usePageResource';
import { useUnsavedWork } from '@/hooks/useUnsavedWork';
import { getPageById, getPages, submitPageForReview, updatePageStatus } from '@/lib/api';
import { canCreateBubble, canDeleteBubble, canEditBubble, canReorderBubbles, canSubmitPage, isStaffRole } from '@/lib/bubblePermissions';
import { getProxiedImageUrl } from '@/lib/utils';
import { AnnotationBanner, AnnotationErrorState, AnnotationLoadingState } from './AnnotationStates';

const PREFETCH_BEHIND_COUNT = 1;
const PREFETCH_AHEAD_COUNT = 2;
const NO_BUBBLES = [];
const plural = (count, word) => `${count} ${word}${count > 1 ? 's' : ''}`;

const fetchPage = (pageId) => getPageById(pageId).then(({ data }) => {
    if (!data) throw new Error('Page non trouvée');
    return data;
});

/** Pages of the current chapter, in order. */
function useChapterPages(chapterId) {
    const [chapter, setChapter] = useState({ id: null, pages: [] });
    useEffect(() => {
        if (!chapterId) return undefined;
        let active = true;
        getPages(chapterId).then(
            ({ data }) => { if (active) setChapter({ id: chapterId, pages: data }); },
            () => { if (active) setChapter({ id: chapterId, pages: [] }); },
        );
        return () => { active = false; };
    }, [chapterId]);
    return chapter.id === chapterId ? chapter.pages : NO_BUBBLES;
}

/** Why the page cannot be sent yet, or null. */
function describeUnsaved({ pending, failed } = { pending: 0, failed: 0 }, isReordering) {
    if (failed) return `${plural(failed, 'bulle')} non enregistrée${failed > 1 ? 's' : ''}. Réessayez ou abandonnez avant l’envoi.`;
    if (pending || isReordering) return 'Enregistrement en cours. L’envoi sera possible dans un instant.';
    return null;
}

function AnnotateEditor() {
    const { user, isGuest, role } = useAuth();
    const { mangaSlug } = useManga();
    const params = useParams();
    const searchParams = useSearchParams();
    const userId = isGuest ? null : user?.id;
    const isStaff = !isGuest && isStaffRole(role);

    const pages = usePageResource(fetchPage);
    const bubbleStore = usePageBubbles(userId);
    const guardRef = useRef({ canLeave: () => true, hasUnsavedWork: false });
    const { pageId, goToPage } = useAnnotatedPage({ routePageId: params?.pageId, mangaSlug, guardRef });

    const { load: loadPage, update: updatePage } = pages;
    const { load: loadBubbles } = bubbleStore;
    const pageEntry = pages.entries[pageId];
    const page = pageEntry?.data;
    const bubblesEntry = bubbleStore.entries[pageId];
    const bubbles = useMemo(() => (bubblesEntry?.data ?? NO_BUBBLES).filter(bubble => bubble.save?.status !== 'deleting'), [bubblesEntry?.data]);
    const areBubblesReady = bubblesEntry?.status === 'ready';

    const chapterPages = useChapterPages(page?.id_chapitre);
    const pageIndex = chapterPages.findIndex(({ id }) => String(id) === String(pageId));
    const navContext = {
        prev: pageIndex > 0 ? chapterPages[pageIndex - 1] : null,
        next: pageIndex >= 0 ? chapterPages[pageIndex + 1] ?? null : null,
    };

    const image = useAnnotationImage(pageId, userId);
    const imageUrl = userId ? image.url : page && getProxiedImageUrl(page.url_image, pageId);
    const [imageRetry, setImageRetry] = useState(0);
    const imageKey = `${pageId}:${image.attempt}:${imageRetry}`;
    const [displayedImage, setDisplayedImage] = useState({ key: null, failed: false });
    const isImageReady = displayedImage.key === imageKey && !displayedImage.failed;

    const [showDescModal, setShowDescModal] = useState(false);
    const [showMobileTools, setShowMobileTools] = useState(false);
    const [reviewPage, setReviewPage] = useState(null);
    const [isUpdatingPageStatus, setIsUpdatingPageStatus] = useState(false);
    const [reorderingPageId, setReorderingPageId] = useState(null);

    const access = { page, user, role, isGuest };
    const canEdit = areBubblesReady && canCreateBubble(access);
    // A bubble whose write is running has no stable version to change yet.
    const isSettled = (bubble) => !bubble.save || bubble.save.status === 'failed';
    const canEditExisting = (bubble) => isSettled(bubble) && canEditBubble({ ...access, bubble });
    const canDeleteExisting = (bubble) => !bubble.save && canDeleteBubble({ ...access, bubble });
    const canReorder = areBubblesReady && !reorderingPageId && !bubbles.some(bubble => bubble.save)
        && canReorderBubbles({ ...access, bubbles });
    const canSubmit = canSubmitPage(access);

    const saveBubble = async (annotation) => {
        const original = bubbles.find(({ id }) => id === annotation.id);
        const isSaved = await bubbleStore.save(pageId, annotation, original);
        // The first bubble opens the page on the server too.
        if (isSaved) updatePage(pageId, current => (current.statut === 'not_started' ? { ...current, statut: 'in_progress' } : current));
    };

    const editor = useAnnotationEditor({
        pageKey: pageId,
        canEdit,
        canEditBubble: canEditExisting,
        bubbles,
        onSave: saveBubble,
        onMoveBubble: (bubble, box) => bubbleStore.move(pageId, bubble.id, box),
        onMoveBubbleEnd: (bubble, box) => void bubbleStore.change(pageId, bubble, box),
        ocrEnabled: isStaff,
        allowPageModels: !isGuest && role === 'Admin',
        detectionDebugEnabled: searchParams.get('debug') === '1',
        isBlocked: showDescModal,
    });
    const { imageRef, confirmDiscard, showApiKeyModal, setShowApiKeyModal } = editor;

    const metadata = useAnnotationMetadata({
        page,
        setPage: (change) => updatePage(pageId, change),
        imageRef, showDescModal, setShowDescModal, setShowApiKeyModal,
    });

    const hasUnsavedWork = editor.hasUnsavedWork || bubbleStore.unsavedPages.length > 0;
    useUnsavedWork(hasUnsavedWork);
    useEffect(() => {
        guardRef.current = { canLeave: confirmDiscard, hasUnsavedWork };
    }, [confirmDiscard, hasUnsavedWork]);

    useEffect(() => {
        if (!pageId || (!userId && !isGuest)) return;
        loadPage(pageId);
        loadBubbles(pageId);
    }, [isGuest, loadBubbles, loadPage, pageId, userId]);

    const { prefetch: prefetchImage } = image;
    useEffect(() => {
        if (!userId || pageIndex < 0) return;
        const nearby = chapterPages.slice(Math.max(0, pageIndex - PREFETCH_BEHIND_COUNT), pageIndex + PREFETCH_AHEAD_COUNT + 1);
        for (const { id } of nearby) {
            if (String(id) === String(pageId)) continue;
            loadPage(id);
            loadBubbles(id);
            prefetchImage(id);
        }
    }, [chapterPages, loadBubbles, loadPage, pageId, pageIndex, prefetchImage, userId]);

    const previousPageId = navContext.prev?.id;
    const nextPageId = navContext.next?.id;
    useEffect(() => {
        if (isGuest || reviewPage) return undefined;
        const handleKeyDown = (event) => {
            const target = { ArrowLeft: previousPageId, ArrowRight: nextPageId }[event.key];
            const inControl = event.target.closest?.('input, textarea, select, [contenteditable="true"], [role="dialog"], [role="menu"], [role="listbox"]');
            if (target && !inControl && !event.defaultPrevented && !event.altKey && !event.ctrlKey && !event.metaKey) goToPage(target);
        };
        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [goToPage, isGuest, nextPageId, previousPageId, reviewPage]);

    const commitPageStatus = useCallback((targetPageId, { statut, commentaire_moderation = null }) => {
        updatePage(targetPageId, current => ({ ...current, statut, commentaire_moderation }));
    }, [updatePage]);

    const unsavedHere = bubbleStore.unsavedPages.find(entry => entry.pageId === String(pageId));
    const unsavedElsewhere = bubbleStore.unsavedPages.filter(entry => entry.failed && entry.pageId !== String(pageId));
    const submitBlocker = areBubblesReady
        ? describeUnsaved(unsavedHere, reorderingPageId === pageId)
        : 'Les bulles de la page ne sont pas chargées.';

    const handleSubmitPage = () => {
        if (submitBlocker) toast.error(submitBlocker);
        else if (canSubmit && confirmDiscard()) setReviewPage({ id: pageId, number: page.numero_page });
    };
    const confirmSubmitPage = async () => {
        const { data } = await submitPageForReview(reviewPage.id);
        commitPageStatus(reviewPage.id, data);
        toast.success('Page envoyée en validation.');
    };

    const handlePageStatusChange = async (statut) => {
        if (role !== 'Admin' || statut === page.statut) return;
        const targetPageId = pageId;
        setIsUpdatingPageStatus(true);
        try {
            const { data } = await updatePageStatus(targetPageId, statut);
            commitPageStatus(targetPageId, data);
            toast.success('Statut de la page mis à jour.');
        } catch (error) {
            toast.error('Le statut de la page n’a pas été modifié.', { description: getApiErrorMessage(error) });
        } finally {
            setIsUpdatingPageStatus(false);
        }
    };

    const handleReorder = async ({ active, over }) => {
        if (!canReorder || !over || active.id === over.id) return;
        const from = bubbles.findIndex(({ id }) => id === active.id);
        const to = bubbles.findIndex(({ id }) => id === over.id);
        if (from < 0 || to < 0) return;
        setReorderingPageId(pageId);
        await bubbleStore.reorder(pageId, arrayMove(bubbles, from, to));
        setReorderingPageId(null);
    };

    const handleDelete = (bubble) => {
        if (window.confirm('Supprimer cette bulle ?')) void bubbleStore.remove(pageId, bubble);
    };
    const handleDiscard = (bubble) => {
        const message = isLocalBubble(bubble)
            ? 'Abandonner cette bulle ? Son texte sera perdu.'
            : 'Abandonner cette modification ?';
        if (window.confirm(message)) bubbleStore.discard(pageId, bubble);
    };

    if (pageEntry?.status === 'error' && !page) {
        return <AnnotationErrorState title="Page indisponible" message={pageEntry.error || 'Impossible de charger cette page.'} onRetry={() => pages.reload(pageId)} />;
    }
    if (!page) return <AnnotationLoadingState message="Chargement de la page…" />;
    if (image.error || (displayedImage.key === imageKey && displayedImage.failed)) {
        return (
            <AnnotationErrorState
                title="Image indisponible"
                message={image.error || 'Impossible d’afficher l’image de la page.'}
                onRetry={() => { if (userId) image.retry(); else setImageRetry(value => value + 1); }}
            />
        );
    }
    if (!imageUrl) return <AnnotationLoadingState message="Chargement sécurisé de l’image…" />;

    const isOpenForProposals = canCreateBubble(access);
    const contributorNotice = userId && !isStaff
        ? isOpenForProposals
            ? 'Vos propositions seront relues par l’équipe avant leur publication. Vous pouvez modifier ou supprimer les vôtres tant que la page est ouverte.'
            : 'Cette page n’accepte plus de propositions : elle est validée ou en cours de relecture.'
        : null;
    const chapterLabel = page.chapitres ? `T.${page.chapitres.tomes?.numero} · Ch.${page.chapitres.numero}` : '';

    return (
        <div className="relative -mx-4 -my-7 flex h-[calc(100%+3.5rem)] flex-col overflow-hidden bg-[#030a13] sm:-mx-8 lg:-mx-10 lg:flex-row">
            <AnnotateLeftSidebar
                {...editor.ocrProps}
                fromSearch={searchParams.get('from') === 'search'}
                mangaSlug={mangaSlug}
                page={page}
                chapterPages={chapterPages}
                navContext={navContext}
                goToPrev={() => goToPage(navContext.prev.id)}
                goToNext={() => goToPage(navContext.next.id)}
                isGuest={isGuest}
                role={role}
                canUseOcr={isStaff}
                canRunPageOcr={canEdit && isImageReady}
                setShowDescModal={setShowDescModal}
                canSubmit={canSubmit}
                submitBlocker={submitBlocker}
                handleSubmitPage={handleSubmitPage}
                handlePageStatusChange={handlePageStatusChange}
                isUpdatingPageStatus={isUpdatingPageStatus}
                isOpenOnMobile={showMobileTools}
                onCloseMobile={() => setShowMobileTools(false)}
            />

            <div className="relative flex min-w-0 flex-1 flex-col overflow-hidden bg-[#030a13]">
                <header className="z-20 flex flex-none items-center justify-between gap-2 border-b border-white/10 bg-[#06111e] px-3 py-2 text-slate-200 lg:hidden">
                    <div className="flex min-w-0 items-center gap-1">
                        <Button asChild variant="ghost" size="icon" className="hover:bg-white/10 hover:text-white">
                            <Link href={`/${mangaSlug}/dashboard`} aria-label="Retour à la bibliothèque"><ArrowLeft /></Link>
                        </Button>
                        <div className="min-w-0">
                            <h2 className="truncate text-sm font-bold text-white">{chapterLabel}</h2>
                            <span className="text-xs text-slate-400">Page {page.numero_page}</span>
                        </div>
                        {!isGuest && (
                            <>
                                <Button variant="ghost" size="icon" aria-label="Page précédente" disabled={!navContext.prev} onClick={() => goToPage(navContext.prev.id)} className="hover:bg-white/10 hover:text-white"><ChevronLeft /></Button>
                                <Button variant="ghost" size="icon" aria-label="Page suivante" disabled={!navContext.next} onClick={() => goToPage(navContext.next.id)} className="hover:bg-white/10 hover:text-white"><ChevronRight /></Button>
                            </>
                        )}
                    </div>
                    {isStaff && (
                        <div className="flex items-center gap-1">
                            <Button variant="ghost" size="icon" aria-label="Description de la page" onClick={() => setShowDescModal(true)} className="hover:bg-white/10 hover:text-white"><FileText /></Button>
                            <Button variant="ghost" size="icon" aria-label="Outils d’annotation" aria-expanded={showMobileTools} onClick={() => setShowMobileTools(true)} className="hover:bg-white/10 hover:text-white"><Settings2 /></Button>
                            {canSubmit && <Button size="sm" disabled={editor.isBusy} onClick={handleSubmitPage}><Send /> Envoyer</Button>}
                        </div>
                    )}
                </header>

                {!bubblesEntry || bubblesEntry.status === 'loading' ? (
                    <AnnotationBanner role="status" aria-live="polite">
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        Chargement des bulles…
                    </AnnotationBanner>
                ) : bubblesEntry.status === 'error' && (
                    <AnnotationBanner tone="warning" role="alert">
                        <AlertCircle className="h-4 w-4" />
                        <span>{bubblesEntry.error || 'Impossible de charger les bulles.'} Les modifications sont désactivées.</span>
                        <Button type="button" variant="outline" size="sm" onClick={() => bubbleStore.reload(pageId)} className="h-7 border-amber-200/30 bg-white/10 text-xs text-amber-50 hover:bg-white/15 hover:text-white">
                            <RefreshCcw />
                            Réessayer
                        </Button>
                    </AnnotationBanner>
                )}

                {unsavedElsewhere.length > 0 && (
                    <AnnotationBanner tone="error" role="alert">
                        Des bulles ne sont pas enregistrées sur une autre page.
                        {unsavedElsewhere.map(({ pageId: targetId }) => (
                            <button key={targetId} type="button" onClick={() => goToPage(targetId)} className="underline underline-offset-2">
                                Ouvrir la page {pages.entries[targetId]?.data?.numero_page ?? targetId}
                            </button>
                        ))}
                    </AnnotationBanner>
                )}

                {isGuest && (
                    <AnnotationBanner tone="warning">
                        <Shield className="h-4 w-4" />
                        <span>
                            Lecture seule. <Link href={`/login?next=${encodeURIComponent(`/${mangaSlug}/annotate/${pageId}`)}`} className="underline underline-offset-2">Connectez-vous</Link> avec un compte du projet pour proposer des bulles.
                        </span>
                    </AnnotationBanner>
                )}

                {page.commentaire_moderation && ['not_started', 'in_progress'].includes(page.statut) && (
                    <AnnotationBanner tone="error">
                        <span>Cette page a été refusée par la modération : « {page.commentaire_moderation} »</span>
                    </AnnotationBanner>
                )}

                <div className="flex min-h-0 flex-1 flex-col overflow-hidden lg:flex-row">
                    <AnnotateCanvas
                        {...editor.canvasProps}
                        imageKey={imageKey}
                        imageUrl={imageUrl}
                        imageAlt={`Page ${page.numero_page}`}
                        isImageLoading={!isImageReady}
                        onImageLoad={() => setDisplayedImage({ key: imageKey, failed: false })}
                        onImageError={() => setDisplayedImage({ key: imageKey, failed: true })}
                    />
                    <AnnotateAnnotationSidebar
                        bubbles={bubbles}
                        canEdit={canEdit}
                        canEditBubble={canEditExisting}
                        canDeleteBubble={canDeleteExisting}
                        canReorder={canReorder}
                        onReorder={handleReorder}
                        onEdit={editor.editBubble}
                        onDelete={handleDelete}
                        onAdd={editor.addCentredAnnotation}
                        onRetry={(bubble) => void bubbleStore.retry(pageId, bubble)}
                        onDiscard={handleDiscard}
                        notice={contributorNotice}
                    />
                </div>
            </div>

            {reviewPage && (
                <SubmitPageDialog pageNumber={reviewPage.number} onClose={() => setReviewPage(null)} onConfirm={confirmSubmitPage} />
            )}
            {editor.isOpen && <AnnotateEditorDialog {...editor.editorProps} />}

            <Dialog open={showApiKeyModal} onOpenChange={(open) => { if (!open) editor.closeApiDialog(); }}>
                <AiAccessDialog onSave={editor.handleApiKeySaved} onSaveDeepSeek={editor.closeApiDialog} onSaveMistral={editor.closeApiDialog} />
            </Dialog>

            {isStaff && (
                <AnnotateMetadataModal
                    isOpen={showDescModal}
                    onOpenChange={setShowDescModal}
                    tabMode={metadata.tabMode}
                    setTabMode={metadata.setTabMode}
                    formData={metadata.formData}
                    setFormData={metadata.setFormData}
                    charInput={metadata.charInput}
                    setCharInput={metadata.setCharInput}
                    suggestions={metadata.suggestions}
                    isGeneratingAI={metadata.isGeneratingAI}
                    handleGenerateAI={metadata.handleGenerateAI}
                    handleSaveDescription={metadata.handleSaveDescription}
                    isSavingDesc={metadata.isSavingDesc}
                    jsonInput={metadata.jsonInput}
                    handleJsonChange={metadata.handleJsonChange}
                    jsonError={metadata.jsonError}
                />
            )}
        </div>
    );
}

/** Another account starts from a clean editor. A renewed token keeps the same one, with its typed text. */
export default function AnnotateClient() {
    const { user, isGuest } = useAuth();
    return <AnnotateEditor key={isGuest ? 'guest' : user?.id} />;
}
