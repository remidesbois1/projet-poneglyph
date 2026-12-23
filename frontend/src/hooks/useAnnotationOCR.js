"use client";

import { useEffect, useRef, useCallback, useMemo } from 'react';
import { useOcrModels } from '@/hooks/useOcrModels';
import { GOOGLE_API_KEY_STORAGE_KEY, readAiKey } from '@/lib/aiKeys';
import { analyzeBubble } from '@/lib/geminiClient';
import { capitalizeOcrSentenceStarts } from '@/lib/ocr-utils';
import { toast } from 'sonner';

/**
 * OCR inside the annotation editor. A bubble (hand-drawn or queued by the page pipeline) is read
 * by the selected bubble models only; page models contribute through the `pageCandidates` that
 * the page pipeline rallied onto that bubble.
 */
export function useAnnotationOCR({
    imageRef,
    pageId,
    pendingAnnotation,
    setPendingAnnotation,
    setIsSubmitting,
    setLoadingText,
    openEditor,
    setShowApiKeyModal,
    enabled = true,
    isSandbox = false,
    allowPageModels = false
}) {
    const {
        models, selectedOcrModelKeys, toggleOcrModel, prepareSelectedModels, cancelModelLoading,
        refreshModelAccess, runBubbleModel, runPageModel
    } = useOcrModels({ isSandbox, allowPageModels });
    // A bubble can always be typed by hand: models that are not loaded are simply not asked.
    const bubbleModels = useMemo(() => (enabled ? models.filter(model => model.selected && model.scope === 'bubble' && model.status === 'ready') : []), [enabled, models]);
    const pageModels = useMemo(() => (enabled ? models.filter(model => model.selected && model.scope === 'page') : []), [enabled, models]);
    const inFlightRequests = useRef(new Map());
    const completedRequests = useRef(new Map());
    const requestControllers = useRef(new Set());
    const pageGeneration = useRef(0);

    useEffect(() => {
        const controllers = requestControllers.current;
        const inFlight = inFlightRequests.current;
        const completed = completedRequests.current;
        return () => {
            pageGeneration.current += 1;
            if (controllers.size || inFlight.size) setIsSubmitting?.(false);
            for (const controller of controllers) controller.abort();
            controllers.clear();
            inFlight.clear();
            completed.clear();
        };
    }, [pageId, setIsSubmitting]);

    const executeSelectedOcr = useCallback((areaToCrop, requestId) => {
        // A detected bubble is first read in the background, then opened for review.
        // Reuse that result rather than charging for the same provider request twice.
        const jobKey = JSON.stringify([requestId, bubbleModels.map(model => model.key), areaToCrop.x, areaToCrop.y, areaToCrop.w, areaToCrop.h]);
        if (completedRequests.current.has(jobKey)) return Promise.resolve(completedRequests.current.get(jobKey));
        if (inFlightRequests.current.has(jobKey)) return inFlightRequests.current.get(jobKey);

        const generation = pageGeneration.current;
        const controller = new AbortController();
        requestControllers.current.add(controller);
        const job = Promise.allSettled(bubbleModels.map(async model => {
            const text = await runBubbleModel(model, imageRef.current, areaToCrop, { signal: controller.signal });
            return { modelKey: model.key, label: model.label,
                text: model.preserveTranscript ? text : capitalizeOcrSentenceStarts(text) };
        })).then(settled => {
            if (generation !== pageGeneration.current) throw new DOMException('Requête annulée.', 'AbortError');
            const candidates = settled
                .filter(result => result.status === 'fulfilled')
                .map(result => result.value);
            const failures = settled.flatMap((result, index) => result.status === 'rejected'
                ? [`${bubbleModels[index].label} : ${result.reason?.message || 'indisponible'}`]
                : []);
            const result = { candidates, failures };
            completedRequests.current.set(jobKey, result);
            if (completedRequests.current.size > 256) completedRequests.current.delete(completedRequests.current.keys().next().value);
            return result;
        }).finally(() => {
            requestControllers.current.delete(controller);
            if (inFlightRequests.current.get(jobKey) === job) inFlightRequests.current.delete(jobKey);
        });

        inFlightRequests.current.set(jobKey, job);
        return job;
    }, [bubbleModels, imageRef, runBubbleModel]);

    const openWithCandidates = useCallback((annotationId, candidates) => {
        // The reader may have opened another bubble while this one was being read.
        setPendingAnnotation(previous => previous?.id === annotationId ? {
            ...previous,
            texte_propose: candidates[0]?.text || previous.texte_propose || '',
            ocr_candidates: candidates
        } : previous);
        openEditor(annotationId);
    }, [openEditor, setPendingAnnotation]);

    const runBackgroundOcr = useCallback(async (areaToCrop, requestId) => {
        if (!bubbleModels.length) return;
        try {
            await executeSelectedOcr(areaToCrop, requestId);
        } catch (error) {
            if (error.name === 'AbortError') return;
            console.error('Background OCR error:', error);
        }
    }, [bubbleModels.length, executeSelectedOcr]);

    /**
     * Reads one bubble with the selected bubble models and opens the editor.
     * `pageCandidates` (page OCR) are offered alongside. Without a box, the open bubble is read again.
     */
    const runLocalOcr = useCallback(async (box = null, boxId = null, { pageCandidates } = {}) => {
        const area = box || pendingAnnotation;
        if (!area) return;
        const annotationId = box ? boxId : pendingAnnotation.id;
        const extraCandidates = pageCandidates ?? (box ? [] : pendingAnnotation.page_ocr_candidates ?? []);

        if (!bubbleModels.length) {
            openWithCandidates(annotationId, extraCandidates);
            return;
        }

        const generation = pageGeneration.current;
        setLoadingText(bubbleModels.length > 1
            ? `Lecture par ${bubbleModels.length} modèles…`
            : 'Lecture de la bulle…');
        setIsSubmitting(true);

        try {
            const requestId = box ? boxId : `${annotationId}:${crypto.randomUUID()}`;
            const { candidates, failures } = await executeSelectedOcr(area, requestId);
            if (failures.length) {
                toast.warning(`${failures.length} modèle${failures.length > 1 ? 's' : ''} OCR indisponible${failures.length > 1 ? 's' : ''}.`, {
                    description: failures.join(' · ')
                });
            }
            if (!candidates.length && !extraCandidates.length) toast.error('Aucun modèle OCR n’a pu lire cette bulle.');
            openWithCandidates(annotationId, [...candidates, ...extraCandidates]);
        } catch (error) {
            if (error.name === 'AbortError') return;
            console.error('OCR error:', error);
            toast.error(`Erreur OCR : ${error.message}`);
            openEditor(annotationId);
        } finally {
            if (generation === pageGeneration.current) setIsSubmitting(false);
        }
    }, [bubbleModels, executeSelectedOcr, openEditor, openWithCandidates, pendingAnnotation, setIsSubmitting, setLoadingText]);

    const handleRetryWithCloud = useCallback(async () => {
        if (!pendingAnnotation) return;
        const apiKey = readAiKey(GOOGLE_API_KEY_STORAGE_KEY);
        if (!apiKey) {
            setShowApiKeyModal(true);
            return;
        }
        const generation = pageGeneration.current;
        setLoadingText('Lecture par Gemini…');
        setIsSubmitting(true);
        try {
            const { data } = await analyzeBubble(imageRef.current, pendingAnnotation, apiKey);
            if (generation !== pageGeneration.current) return;
            openWithCandidates(pendingAnnotation.id, [
                { modelKey: 'gemini', label: 'Gemini', text: capitalizeOcrSentenceStarts(data.texte_propose) },
            ]);
        } catch (error) {
            console.error('Cloud OCR error:', error);
            toast.error(error.message === 'QUOTA_EXCEEDED'
                ? 'Quota de l’API Gemini dépassé.'
                : 'Gemini n’a pas pu lire cette bulle.', error.message === 'QUOTA_EXCEEDED' ? undefined : { description: error.message });
        } finally {
            if (generation === pageGeneration.current) setIsSubmitting(false);
        }
    }, [imageRef, openWithCandidates, pendingAnnotation, setIsSubmitting, setLoadingText, setShowApiKeyModal]);

    return {
        models,
        selectedOcrModelKeys,
        toggleOcrModel,
        prepareSelectedModels,
        cancelModelLoading,
        refreshModelAccess,
        bubbleModels,
        pageModels,
        runPageModel,
        runLocalOcr,
        runBackgroundOcr,
        handleRetryWithCloud,
    };
}
