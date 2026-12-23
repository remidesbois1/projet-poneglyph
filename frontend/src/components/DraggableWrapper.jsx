import React, { useCallback, useEffect, useState } from 'react';
import { GripHorizontal } from "lucide-react";
import { cn } from "@/lib/utils";

function readPosition(storageKey) {
    try {
        const saved = JSON.parse(localStorage.getItem(storageKey));
        if (typeof saved?.x === 'number' && typeof saved?.y === 'number') return saved;
    } catch {
        // An unreadable position only means starting from the centre.
    }
    return { x: 0, y: 0 };
}

const DraggableWrapper = ({ children, title, onClose, className, tone = 'light', storageKey }) => {
    const [position, setPosition] = useState(() => (storageKey ? readPosition(storageKey) : { x: 0, y: 0 }));
    const [drag, setDrag] = useState(null);

    const move = useCallback((next) => {
        setPosition(next);
        try {
            if (storageKey) localStorage.setItem(storageKey, JSON.stringify(next));
        } catch {
            // Storage is full or refused: the window still moves.
        }
    }, [storageKey]);

    const handlePointerDown = (event) => {
        if (event.button || event.target.closest('button')) return;
        event.preventDefault();
        setDrag({ pointerId: event.pointerId, x: event.clientX - position.x, y: event.clientY - position.y });
    };

    useEffect(() => {
        if (!drag) return undefined;
        const handleMove = (event) => {
            if (event.pointerId === drag.pointerId) move({ x: event.clientX - drag.x, y: event.clientY - drag.y });
        };
        const handleEnd = (event) => { if (event.pointerId === drag.pointerId) setDrag(null); };

        window.addEventListener('pointermove', handleMove);
        window.addEventListener('pointerup', handleEnd);
        window.addEventListener('pointercancel', handleEnd);
        return () => {
            window.removeEventListener('pointermove', handleMove);
            window.removeEventListener('pointerup', handleEnd);
            window.removeEventListener('pointercancel', handleEnd);
        };
    }, [drag, move]);

    return (
        <div
            style={{ transform: `translate(${position.x}px, ${position.y}px)`, position: 'relative', zIndex: 51 }}
            className={cn(
                "flex max-h-[calc(100dvh-2rem)] flex-col overflow-hidden rounded-lg shadow-2xl",
                tone === 'dark'
                    ? "border border-white/10 bg-slate-950 text-slate-100 shadow-black/40"
                    : "border border-slate-200 bg-white text-slate-900 shadow-xl",
                className
            )}
        >
            <div
                onPointerDown={handlePointerDown}
                className={cn(
                    "flex flex-none cursor-grab touch-none select-none items-center justify-between px-4 py-3 transition-colors active:cursor-grabbing",
                    tone === 'dark'
                        ? "border-b border-white/10 bg-slate-900 hover:bg-slate-800"
                        : "border-b border-slate-100 bg-slate-50 hover:bg-slate-100"
                )}
            >
                <div className={cn(
                    "flex items-center gap-2 text-sm font-semibold",
                    tone === 'dark' ? "text-slate-100" : "text-slate-700"
                )}>
                    <GripHorizontal aria-hidden="true" className={cn("h-4 w-4", tone === 'dark' ? "text-slate-500" : "text-slate-400")} />
                    <span>{title}</span>
                </div>
                {onClose && (
                    <button
                        type="button"
                        aria-label="Fermer"
                        onClick={onClose}
                        className={cn(
                            "rounded px-2 text-lg leading-none transition-colors",
                            tone === 'dark' ? "text-slate-300 hover:text-red-300" : "text-slate-500 hover:text-red-600"
                        )}
                    >
                        &times;
                    </button>
                )}
            </div>
            <div className="min-h-0 overflow-y-auto">{children}</div>
        </div>
    );
};

export default DraggableWrapper;
