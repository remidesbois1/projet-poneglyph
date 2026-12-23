"use client";

import { useCallback, useEffect, useRef, useState } from 'react';

const MIN_DRAWN_SIZE = 10; // screen pixels
const CAPTURE_DISTANCE = 4;
const MIN_BOX_SIZE = 20; // image pixels

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

/** The box after dragging it, or one of its handles (n, s, e, w and their corners), by (dx, dy) image pixels. */
function transformBox({ type, handle, box }, dx, dy, image) {
    const { naturalWidth: imageWidth, naturalHeight: imageHeight } = image;
    if (type === 'move') {
        return {
            ...box,
            x: clamp(Math.round(box.x + dx), 0, Math.max(0, imageWidth - box.w)),
            y: clamp(Math.round(box.y + dy), 0, Math.max(0, imageHeight - box.h)),
        };
    }
    let left = box.x;
    let top = box.y;
    let right = box.x + box.w;
    let bottom = box.y + box.h;
    if (handle.includes('w')) left = clamp(Math.round(left + dx), 0, right - MIN_BOX_SIZE);
    if (handle.includes('e')) right = clamp(Math.round(right + dx), left + MIN_BOX_SIZE, imageWidth);
    if (handle.includes('n')) top = clamp(Math.round(top + dy), 0, bottom - MIN_BOX_SIZE);
    if (handle.includes('s')) bottom = clamp(Math.round(bottom + dy), top + MIN_BOX_SIZE, imageHeight);
    return { x: left, y: top, w: right - left, h: bottom - top };
}

/**
 * Pointer (mouse, touch, pen) drawing and moving of boxes, in image pixels.
 * `onDraw(box)` receives a new box. `onMove(bubble, box)` follows a drag and `onMoveEnd(bubble, box)`
 * ends it, `bubble` being null for the annotation open in the editor.
 */
export function useAnnotationInteractions({
    containerRef,
    imageRef,
    canEdit,
    canEditBubble = () => false,
    disabled = false,
    onDraw,
    onMove,
    onMoveEnd
}) {
    const [drawing, setDrawing] = useState(null);
    const [mousePos, setMousePos] = useState({ x: 0, y: 0 });
    const [isShiftPressed, setIsShiftPressed] = useState(false);
    const [interaction, setInteraction] = useState(null);
    const [hoveredBubble, setHoveredBubble] = useState(null);

    useEffect(() => {
        const handleKey = (event) => { if (event.key === 'Shift') setIsShiftPressed(event.type === 'keydown'); };
        const handleBlur = () => setIsShiftPressed(false);

        window.addEventListener('keydown', handleKey);
        window.addEventListener('keyup', handleKey);
        window.addEventListener('blur', handleBlur);
        return () => {
            window.removeEventListener('keydown', handleKey);
            window.removeEventListener('keyup', handleKey);
            window.removeEventListener('blur', handleBlur);
        };
    }, []);

    const getContainerCoords = useCallback((event) => {
        const rect = containerRef.current?.getBoundingClientRect();
        // A captured pointer keeps reporting positions outside the page.
        return rect ? {
            x: clamp(event.clientX - rect.left, 0, rect.width),
            y: clamp(event.clientY - rect.top, 0, rect.height),
        } : null;
    }, [containerRef]);

    const handlePointerDown = useCallback((event) => {
        if (!canEdit || disabled || event.button || drawing) return;
        const start = getContainerCoords(event);
        if (!start) return;
        event.preventDefault();
        setDrawing({ pointerId: event.pointerId, start, end: start });
    }, [canEdit, disabled, drawing, getContainerCoords]);

    const handlePointerMove = useCallback((event) => {
        const coords = getContainerCoords(event);
        if (!coords) return;
        setMousePos(coords);
        if (!drawing || event.pointerId !== drawing.pointerId) return;
        // Capturing on the first move only: an immediate capture would swallow clicks on the bubbles.
        if (Math.hypot(coords.x - drawing.start.x, coords.y - drawing.start.y) > CAPTURE_DISTANCE) {
            event.currentTarget?.setPointerCapture?.(event.pointerId);
        }
        setDrawing({ ...drawing, end: coords });
    }, [drawing, getContainerCoords]);

    const handlePointerUp = useCallback((event) => {
        if (!drawing || event.pointerId !== drawing.pointerId) return;
        setDrawing(null);
        const image = imageRef.current;
        if (!image?.naturalWidth || !image.offsetWidth) return;

        const end = getContainerCoords(event) || drawing.end;
        const width = Math.abs(drawing.start.x - end.x);
        const height = Math.abs(drawing.start.y - end.y);
        if (width <= MIN_DRAWN_SIZE || height <= MIN_DRAWN_SIZE) return;
        const scale = image.naturalWidth / image.offsetWidth;
        onDraw({
            x: Math.round(Math.min(drawing.start.x, end.x) * scale),
            y: Math.round(Math.min(drawing.start.y, end.y) * scale),
            w: Math.round(width * scale),
            h: Math.round(height * scale),
        });
    }, [drawing, getContainerCoords, imageRef, onDraw]);

    const handlePointerCancel = useCallback(() => setDrawing(null), []);

    /** Starts moving (`move`) or resizing (`resize` with a handle) a saved bubble, or the open annotation (`null`). */
    const handleInteractionStart = useCallback((event, type, handle, bubble, box) => {
        if (!canEdit || event.button || (bubble && !canEditBubble(bubble))) return;
        event.stopPropagation();
        event.preventDefault();
        setInteraction({
            type, handle, bubble,
            pointerId: event.pointerId,
            startX: event.clientX,
            startY: event.clientY,
            box: { x: box.x, y: box.y, w: box.w, h: box.h },
        });
    }, [canEdit, canEditBubble]);

    const callbacks = useRef({ onMove, onMoveEnd });
    useEffect(() => { callbacks.current = { onMove, onMoveEnd }; });

    useEffect(() => {
        if (!interaction) return undefined;
        const { bubble, box: initialBox, pointerId } = interaction;
        let box = initialBox;

        const handleMove = (event) => {
            const image = imageRef.current;
            if (event.pointerId !== pointerId || !image?.offsetWidth) return;
            const scale = image.naturalWidth / image.offsetWidth;
            box = transformBox(interaction, (event.clientX - interaction.startX) * scale, (event.clientY - interaction.startY) * scale, image);
            callbacks.current.onMove(bubble, box);
        };
        const handleEnd = (event) => {
            if (event.pointerId !== pointerId) return;
            setInteraction(null);
            if (event.type === 'pointercancel') callbacks.current.onMove(bubble, initialBox);
            else if (['x', 'y', 'w', 'h'].some(side => box[side] !== initialBox[side])) callbacks.current.onMoveEnd(bubble, box);
        };

        window.addEventListener('pointermove', handleMove);
        window.addEventListener('pointerup', handleEnd);
        window.addEventListener('pointercancel', handleEnd);
        return () => {
            window.removeEventListener('pointermove', handleMove);
            window.removeEventListener('pointerup', handleEnd);
            window.removeEventListener('pointercancel', handleEnd);
        };
    }, [imageRef, interaction]);

    return {
        drawing,
        mousePos,
        isShiftPressed,
        hoveredBubble,
        setHoveredBubble,
        handlePointerDown,
        handlePointerMove,
        handlePointerUp,
        handlePointerCancel,
        handleInteractionStart
    };
}
