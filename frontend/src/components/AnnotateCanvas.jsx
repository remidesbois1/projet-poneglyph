import React from 'react';
import BubbleOutline from '@/components/BubbleOutline';
import { cn } from "@/lib/utils";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";

export function measureRenderedImage(imageElement) {
    if (!imageElement?.naturalWidth || !imageElement?.naturalHeight) return null;
    const bounds = imageElement.getBoundingClientRect?.();
    const width = bounds?.width || imageElement.offsetWidth;
    const height = bounds?.height || imageElement.offsetHeight;
    if (!width || !height) return null;
    return {
        width,
        height,
        naturalWidth: imageElement.naturalWidth,
        naturalHeight: imageElement.naturalHeight,
    };
}

const RESIZE_HANDLES = [
    { handle: 'nw', className: 'top-0 left-0 cursor-nwse-resize' },
    { handle: 'n', className: 'top-0 left-1/2 cursor-ns-resize' },
    { handle: 'ne', className: 'top-0 left-full cursor-nesw-resize' },
    { handle: 'w', className: 'top-1/2 left-0 cursor-ew-resize' },
    { handle: 'e', className: 'top-1/2 left-full cursor-ew-resize' },
    { handle: 'sw', className: 'top-full left-0 cursor-nesw-resize' },
    { handle: 's', className: 'top-full left-1/2 cursor-ns-resize' },
    { handle: 'se', className: 'top-full left-full cursor-nwse-resize' },
];

function ResizeHandles({ onStart }) {
    return RESIZE_HANDLES.map(({ handle, className }) => (
        <div
            key={handle}
            className={cn("absolute z-50 h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border border-slate-900 bg-white shadow-sm transition-transform hover:scale-125", className)}
            onPointerDown={(event) => onStart(event, handle)}
        />
    ));
}

export default function AnnotateCanvas({
    imageKey,
    canEdit,
    canEditBubble = () => false,
    imageDimensions,
    setImageDimensions,
    containerRef,
    imageRef,
    drawing,
    handlePointerDown,
    handlePointerMove,
    handlePointerUp,
    handlePointerCancel,
    handleInteractionStart,
    imageUrl,
    imageAlt = 'Page à annoter',
    isImageLoading = false,
    onImageLoad,
    onImageError,
    isSubmitting,
    loadingText,
    pendingAnnotation,
    isAutoDetecting,
    isShiftPressed,
    existingBubbles,
    setHoveredBubble,
    hoveredBubble,
    mousePos,
    onOpenPending,
    onEditBubble,
    detectionDebugEnabled = false,
    detectionDebugData = null
}) {
    React.useEffect(() => {
        const imageElement = imageRef.current;
        if (!imageElement) return undefined;

        const updateDimensions = () => {
            const dimensions = measureRenderedImage(imageElement);
            if (dimensions) setImageDimensions(dimensions);
        };
        const observer = typeof ResizeObserver === 'function'
            ? new ResizeObserver(updateDimensions)
            : null;
        observer?.observe(imageElement);
        imageElement.addEventListener('load', updateDimensions);
        if (imageElement.complete) updateDimensions();

        return () => {
            observer?.disconnect();
            imageElement.removeEventListener('load', updateDimensions);
        };
    }, [imageRef, imageUrl, setImageDimensions]);

    const scale = imageDimensions?.width && imageDimensions?.naturalWidth
        ? imageDimensions.width / imageDimensions.naturalWidth
        : 0;
    /** Screen position of a box given in image pixels, or null before the image is measured. */
    const toStyle = (box) => (scale && box ? {
        left: `${box.x * scale}px`,
        top: `${box.y * scale}px`,
        width: `${box.w * scale}px`,
        height: `${box.h * scale}px`,
    } : null);

    const copyText = async (bubble) => {
        try {
            await navigator.clipboard.writeText(bubble.texte_propose || '');
            toast.success('Texte copié.');
        } catch {
            toast.error('Le navigateur a refusé la copie du texte.');
        }
    };

    return (
        <main className="relative flex min-h-0 flex-1 cursor-default items-center justify-center overflow-hidden bg-[#020812]/82 p-2 sm:p-4">
            <div
                ref={containerRef}
                className={cn(
                    "relative inline-flex min-h-0 min-w-0 max-h-full max-w-full select-none flex-col bg-[#040d18] shadow-xl",
                    canEdit ? "cursor-crosshair touch-none" : "cursor-default"
                )}
                style={{
                    aspectRatio: imageDimensions?.naturalWidth ? `${imageDimensions.naturalWidth} / ${imageDimensions.naturalHeight}` : 'auto'
                }}
                onPointerDown={handlePointerDown}
                onPointerMove={handlePointerMove}
                onPointerUp={handlePointerUp}
                onPointerCancel={handlePointerCancel}
            >
                {isImageLoading && (
                    <div className="absolute inset-0 z-10 flex items-center justify-center bg-[#071625] text-sm font-semibold text-slate-300" role="status" aria-live="polite">
                        <Loader2 className="mr-2 h-4 w-4 animate-spin text-[#8dbbff]" />
                        Chargement de l’image…
                    </div>
                )}
                {/* eslint-disable-next-line @next/next/no-img-element -- boxes are measured on the original pixels, often a private blob */}
                <img
                    key={imageKey}
                    ref={imageRef}
                    src={imageUrl}
                    crossOrigin="anonymous"
                    alt={imageAlt}
                    className="block w-full h-full object-contain pointer-events-none"
                    onLoad={(event) => {
                        const dimensions = measureRenderedImage(event.currentTarget);
                        if (dimensions) setImageDimensions(dimensions);
                        onImageLoad?.(event);
                    }}
                    onError={onImageError}
                />

                {isSubmitting && (
                    <div className="pointer-events-none absolute inset-x-0 top-4 z-50 flex justify-center px-4">
                        <div className="flex max-w-[calc(100%-2rem)] items-center gap-2 rounded-md border border-white/10 bg-[#06111e]/92 px-3 py-2 text-xs font-semibold text-slate-100 shadow-lg">
                            <Loader2 className="h-4 w-4 shrink-0 animate-spin text-[#8dbbff]" />
                            <span className="truncate">{loadingText}</span>
                        </div>
                    </div>
                )}

                {pendingAnnotation && toStyle(pendingAnnotation) && (
                    <div
                        style={toStyle(pendingAnnotation)}
                        data-testid="pending-annotation"
                        className={cn(
                            "absolute z-30 border-2 border-dashed",
                            isAutoDetecting ? "border-indigo-500 bg-indigo-500/10" : "border-red-500 bg-red-500/10",
                            isShiftPressed ? "cursor-move" : "cursor-pointer"
                        )}
                        onPointerDown={(event) => {
                            if (isShiftPressed) handleInteractionStart(event, 'move', null, null, pendingAnnotation);
                        }}
                        onClick={() => { if (!isShiftPressed) onOpenPending(); }}
                    >
                        {isShiftPressed && <ResizeHandles onStart={(event, handle) => handleInteractionStart(event, 'resize', handle, null, pendingAnnotation)} />}
                    </div>
                )}

                {drawing && (
                    <div
                        style={{
                            left: Math.min(drawing.start.x, drawing.end.x),
                            top: Math.min(drawing.start.y, drawing.end.y),
                            width: Math.abs(drawing.start.x - drawing.end.x),
                            height: Math.abs(drawing.start.y - drawing.end.y),
                        }}
                        className="pointer-events-none absolute z-20 border-2 border-dashed border-red-500 bg-red-500/10"
                    />
                )}

                {detectionDebugEnabled && imageDimensions && (
                    <div className="pointer-events-none absolute inset-0 z-40">
                        <div className="absolute left-2 top-2 max-w-[calc(100%-1rem)] rounded-md border border-cyan-300/40 bg-slate-950/80 px-2.5 py-2 text-[11px] font-semibold leading-tight text-cyan-50 shadow-lg backdrop-blur-sm">
                            <div>debug detection</div>
                            {detectionDebugData ? (
                                <div className="mt-1 space-y-0.5 text-cyan-100/90">
                                    <div>mode: {detectionDebugData.mode}</div>
                                    <div>panels: {detectionDebugData.panelCount} · bulles: {detectionDebugData.bubbleCount}</div>
                                    <div>seuil bulle: {detectionDebugData.bubbleThreshold}</div>
                                </div>
                            ) : (
                                <div className="mt-1 text-cyan-100/80">lance une detection auto</div>
                            )}
                        </div>

                        {detectionDebugData?.panels?.map((panel) => {
                            const style = toStyle(panel.box);
                            if (!style) return null;
                            return (
                                <div
                                    key={`debug-panel-${panel.order}-${panel.id}`}
                                    style={style}
                                    className="absolute border-2 border-cyan-300/90 bg-cyan-300/5 shadow-[0_0_0_1px_rgba(8,47,73,0.75)]"
                                >
                                    <div className="absolute -left-[2px] -top-6 rounded-sm bg-cyan-300 px-1.5 py-0.5 text-[10px] font-black text-slate-950 shadow-sm">
                                        P{panel.order} {panel.score != null ? `· ${panel.score}` : ''}
                                    </div>
                                </div>
                            );
                        })}

                        {detectionDebugData?.bubbles?.map((bubble) => {
                            const style = toStyle(bubble.box);
                            if (!style) return null;
                            return (
                                <div
                                    key={`debug-bubble-${bubble.order}-${bubble.rawIndex}`}
                                    style={style}
                                    className="absolute border border-fuchsia-300/90 bg-fuchsia-500/10"
                                >
                                    <div className="absolute -right-[2px] -top-5 rounded-sm bg-fuchsia-500 px-1 py-0.5 text-[10px] font-black text-white shadow-sm">
                                        #{bubble.order}{bubble.panelOrder ? ` P${bubble.panelOrder}` : ' P?'}
                                    </div>
                                    <div className="absolute -bottom-5 left-0 max-w-[160px] truncate rounded-sm bg-slate-950/85 px-1 py-0.5 text-[9px] font-semibold text-fuchsia-50">
                                        raw {bubble.rawIndex}
                                        {bubble.localOrder ? ` · local ${bubble.localOrder}` : ''}
                                        {bubble.assignmentReason ? ` · ${bubble.assignmentReason}` : ''}
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                )}

                {existingBubbles.map((bubble, index) => {
                    const style = toStyle(bubble);
                    if (!style || pendingAnnotation?.id === bubble.id) return null;
                    const isEditable = canEdit && canEditBubble(bubble);
                    const isMovable = isEditable && !bubble.save;

                    return (
                        <BubbleOutline
                            bubble={bubble}
                            index={index}
                            key={bubble.id}
                            style={style}
                            className={cn(
                                bubble.save?.status === 'failed' && "border-dashed border-red-500 bg-red-500/15 hover:bg-red-500/25",
                                isMovable && isShiftPressed && "cursor-move"
                            )}
                            onPointerEnter={() => setHoveredBubble(bubble)}
                            onPointerLeave={() => setHoveredBubble(null)}
                            onPointerDown={(event) => {
                                if (isShiftPressed && isMovable) handleInteractionStart(event, 'move', null, bubble, bubble);
                            }}
                            onClick={() => {
                                if (isShiftPressed) return;
                                if (isEditable) onEditBubble(bubble);
                                else void copyText(bubble);
                            }}
                        >
                            {isMovable && isShiftPressed && (
                                <ResizeHandles onStart={(event, handle) => handleInteractionStart(event, 'resize', handle, bubble, bubble)} />
                            )}
                        </BubbleOutline>
                    );
                })}

                {hoveredBubble && (
                    <div
                        className="absolute z-50 pointer-events-none bg-slate-900/95 text-white p-3 rounded-lg shadow-xl border border-slate-700 backdrop-blur-sm max-w-[300px]"
                        style={{
                            left: 0, top: 0,
                            transform: `translate(${mousePos.x + 20}px, ${mousePos.y + 20}px)`
                        }}
                    >
                        <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-1">
                            Bulle #{existingBubbles.findIndex(b => b.id === hoveredBubble.id) + 1}
                        </div>
                        <p className="text-sm font-medium leading-relaxed">{hoveredBubble.texte_propose}</p>
                    </div>
                )}
            </div>
        </main>
    );
}
