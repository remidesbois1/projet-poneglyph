"use client";

import { useCallback, useEffect, useRef, useState } from 'react';
import { useAnnotationDetection } from '@/hooks/useAnnotationDetection';
import { useAnnotationInteractions } from '@/hooks/useAnnotationInteractions';
import { useAnnotationOCR } from '@/hooks/useAnnotationOCR';

const EMPTY_WORK = { pending: null, openId: null, imageDimensions: null, detectionDebug: null, isReading: false };
const resolve = (update, current) => (typeof update === 'function' ? update(current) : update);

/**
 * The editing session shared by the annotation page and the sandbox: the open annotation, drawing and
 * moving boxes, OCR, and the review queue of a page OCR. Storing bubbles is left to the caller through
 * `onSave(annotation)`, `onMoveBubble(bubble, box)` and `onMoveBubbleEnd(bubble, box)`.
 * Everything unsaved is dropped when `pageKey` changes; call `confirmDiscard` first.
 */
export function useAnnotationEditor({
    pageKey,
    canEdit,
    canEditBubble,
    bubbles,
    onSave,
    onMoveBubble,
    onMoveBubbleEnd,
    ocrEnabled = true,
    isSandbox = false,
    allowPageModels = false,
    detectionDebugEnabled = false,
    isBlocked = false,
}) {
    const imageRef = useRef(null);
    const containerRef = useRef(null);
    const [work, setWork] = useState({ ...EMPTY_WORK, pageKey });
    if (work.pageKey !== pageKey) setWork({ ...EMPTY_WORK, pageKey });
    const { pending, openId, imageDimensions, isReading } = work;
    const [loadingText, setLoadingText] = useState('');
    const [showApiKeyModal, setShowApiKeyModal] = useState(false);
    const [hasTypedText, setHasTypedText] = useState(false);

    const setPending = useCallback((update) => setWork(current => ({ ...current, pending: resolve(update, current.pending) })), []);
    const openEditor = useCallback((annotationId) => setWork(current => ({ ...current, openId: annotationId })), []);
    const setIsReading = useCallback((value) => setWork(current => ({ ...current, isReading: value })), []);
    const setImageDimensions = useCallback((dimensions) => setWork(current => ({ ...current, imageDimensions: dimensions })), []);
    const setDetectionDebug = useCallback((details) => setWork(current => ({ ...current, detectionDebug: details })), []);

    const ocr = useAnnotationOCR({
        imageRef, pageId: pageKey, pendingAnnotation: pending, setPendingAnnotation: setPending,
        setIsSubmitting: setIsReading, setLoadingText, openEditor, setShowApiKeyModal,
        enabled: ocrEnabled, isSandbox, allowPageModels,
    });
    const { runLocalOcr, refreshModelAccess, handleRetryWithCloud } = ocr;
    const detection = useAnnotationDetection({
        imageRef, pageId: pageKey, existingBubbles: bubbles, setPendingAnnotation: setPending,
        runLocalOcr, runBackgroundOcr: ocr.runBackgroundOcr, runPageModel: ocr.runPageModel, pageModels: ocr.pageModels,
        detectionDebugEnabled, setDetectionDebugData: setDetectionDebug,
    });
    const { isAutoDetecting, stopReview, processNextBubble, isPageOcrRunning } = detection;

    const remaining = isAutoDetecting ? detection.queueLength + (pending ? 1 : 0) : 0;
    const discardReason = [
        hasTypedText && 'Le texte saisi n’est pas enregistré.',
        remaining > 0 && `${remaining} bulle${remaining > 1 ? 's' : ''} détectée${remaining > 1 ? 's' : ''} reste${remaining > 1 ? 'nt' : ''} à vérifier.`,
    ].filter(Boolean).join(' ');
    /** True when nothing would be lost, or when the user accepts to lose it. */
    const confirmDiscard = useCallback(() => !discardReason
        || window.confirm(`${discardReason} Abandonner ce travail ?`), [discardReason]);

    const openAnnotation = useCallback((annotation, openNow) => {
        stopReview();
        setWork(current => ({ ...current, pending: annotation, openId: openNow ? annotation.id : null, isReading: false }));
    }, [stopReview]);

    const beginAnnotation = useCallback((box) => {
        if (!confirmDiscard()) return;
        const annotation = { id: `manual-${crypto.randomUUID()}`, ...box, texte_propose: '' };
        openAnnotation(annotation, false);
        runLocalOcr(box, annotation.id);
    }, [confirmDiscard, openAnnotation, runLocalOcr]);

    /** Keyboard path to a new bubble: a centred box whose position is then typed in the editor. */
    const addCentredAnnotation = useCallback(() => {
        const image = imageRef.current;
        if (!canEdit || !image?.naturalWidth || !confirmDiscard()) return;
        const w = Math.round(image.naturalWidth / 4);
        const h = Math.round(image.naturalHeight / 8);
        openAnnotation({
            id: `manual-${crypto.randomUUID()}`,
            x: Math.round((image.naturalWidth - w) / 2), y: Math.round((image.naturalHeight - h) / 2), w, h,
            texte_propose: '',
        }, true);
    }, [canEdit, confirmDiscard, openAnnotation]);

    const editBubble = useCallback((bubble) => {
        if (!canEdit || !canEditBubble(bubble)) return;
        if (pending?.id === bubble.id) { openEditor(bubble.id); return; }
        if (!confirmDiscard()) return;
        // A refused change is reopened as it was typed.
        openAnnotation({ ...bubble, ...bubble.save?.patch }, true);
    }, [canEdit, canEditBubble, confirmDiscard, openAnnotation, openEditor, pending?.id]);

    const skipAnnotation = useCallback(() => {
        setWork(current => ({ ...current, pending: null, openId: null, isReading: false }));
        if (isAutoDetecting) processNextBubble();
    }, [isAutoDetecting, processNextBubble]);

    const saveAnnotation = useCallback((text) => {
        onSave({ ...pending, texte_propose: text });
        skipAnnotation();
    }, [onSave, pending, skipAnnotation]);

    const closeEditor = useCallback(() => {
        if (!confirmDiscard()) return;
        stopReview();
        setWork(current => ({ ...current, pending: null, openId: null, isReading: false }));
    }, [confirmDiscard, stopReview]);

    useEffect(() => {
        if (!pending) return undefined;
        const handleKeyDown = (event) => {
            // Menus and dialogs opened over the editor handle Escape themselves.
            if (event.key === 'Escape' && !event.defaultPrevented) closeEditor();
        };
        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [closeEditor, pending]);

    const interactions = useAnnotationInteractions({
        containerRef, imageRef, canEdit, canEditBubble,
        disabled: isReading || isPageOcrRunning || showApiKeyModal || isBlocked,
        onDraw: beginAnnotation,
        onMove: (bubble, box) => (bubble ? onMoveBubble(bubble, box) : setPending(current => current && { ...current, ...box })),
        onMoveEnd: (bubble, box) => { if (bubble) onMoveBubbleEnd(bubble, box); },
    });

    const runPageOcr = () => {
        if (!confirmDiscard()) return;
        stopReview();
        setWork(current => ({ ...current, pending: null, openId: null }));
        void detection.runPageOcr();
    };
    const prepareModels = () => {
        detection.loadDetectionModel();
        ocr.prepareSelectedModels();
    };
    const cancelPreparation = () => {
        if (detection.detectionStatus === 'loading') detection.unloadDetectionModel();
        ocr.cancelModelLoading();
    };
    const closeApiDialog = () => {
        setShowApiKeyModal(false);
        void refreshModelAccess();
    };

    return {
        imageRef,
        isOpen: Boolean(pending) && openId === pending.id,
        isBusy: isReading || isPageOcrRunning,
        hasUnsavedWork: Boolean(discardReason),
        confirmDiscard,
        editBubble,
        addCentredAnnotation,
        showApiKeyModal,
        setShowApiKeyModal,
        closeApiDialog,
        /** A key was just stored: resume the reading that asked for it. */
        handleApiKeySaved: () => { closeApiDialog(); if (pending) void handleRetryWithCloud(); },
        canvasProps: {
            ...interactions,
            canEdit,
            canEditBubble,
            containerRef,
            imageRef,
            imageDimensions,
            setImageDimensions,
            isSubmitting: isReading || isPageOcrRunning,
            loadingText: isPageOcrRunning ? 'Lecture de la page…' : loadingText,
            pendingAnnotation: pending,
            isAutoDetecting,
            existingBubbles: bubbles,
            onOpenPending: () => pending && openEditor(pending.id),
            onEditBubble: editBubble,
            detectionDebugEnabled,
            detectionDebugData: work.detectionDebug,
        },
        ocrProps: {
            ocrModels: ocr.models,
            toggleOcrModel: ocr.toggleOcrModel,
            onPrepareModels: prepareModels,
            onCancelPreparation: cancelPreparation,
            detectionStatus: detection.detectionStatus,
            detectionError: detection.detectionError,
            detectionProgress: detection.detectionProgress,
            isPageOcrRunning,
            isReviewingPage: isAutoDetecting,
            reviewRemaining: detection.queueLength,
            onRunPageOcr: runPageOcr,
            onCancelPageOcr: detection.cancelPageOcr,
            isSubmitting: isReading,
            setShowApiKeyModal,
        },
        editorProps: {
            annotation: pending,
            imageDimensions,
            isReading: isReading || isPageOcrRunning,
            isReviewing: isAutoDetecting,
            ocrModelCount: ocr.bubbleModels.length,
            onSave: saveAnnotation,
            onSkip: skipAnnotation,
            onClose: closeEditor,
            onBoxChange: (box) => setPending(current => current && { ...current, ...box }),
            onRead: () => void runLocalOcr(),
            onReadWithGemini: () => void handleRetryWithCloud(),
            onDirtyChange: setHasTypedText,
        },
    };
}
