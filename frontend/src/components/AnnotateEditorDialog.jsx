import React from 'react';
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { CloudLightning, RotateCcw } from "lucide-react";
import DraggableWrapper from '@/components/DraggableWrapper';
import ValidationForm from '@/components/ValidationForm';

const BOX_FIELDS = [
    { side: 'x', label: 'Gauche', size: 'w', limit: 'naturalWidth' },
    { side: 'y', label: 'Haut', size: 'h', limit: 'naturalHeight' },
    { side: 'w', label: 'Largeur', start: 'x', limit: 'naturalWidth' },
    { side: 'h', label: 'Hauteur', start: 'y', limit: 'naturalHeight' },
];

/** Position and size typed as numbers: the keyboard and touch counterpart of dragging the box. */
function BoxFields({ box, imageDimensions, onChange }) {
    return (
        <fieldset>
            <legend className="mb-2 text-sm font-medium text-slate-200">Zone sur l’image (en pixels)</legend>
            <div className="grid grid-cols-4 gap-2">
                {BOX_FIELDS.map(({ side, label, size, start, limit }) => {
                    const min = size ? 0 : 1;
                    const max = Math.max(min, (imageDimensions?.[limit] ?? 0) - (box[size ?? start] ?? 0));
                    return (
                        <label key={side} className="text-xs text-slate-400">
                            {label}
                            <Input
                                type="number"
                                inputMode="numeric"
                                step={5}
                                min={min}
                                max={max}
                                value={box[side]}
                                onChange={(event) => {
                                    const value = Math.round(event.target.valueAsNumber);
                                    if (Number.isFinite(value)) onChange({ [side]: Math.min(max, Math.max(min, value)) });
                                }}
                                className="mt-1 h-9 border-white/15 bg-slate-900 px-2 text-slate-50"
                            />
                        </label>
                    );
                })}
            </div>
        </fieldset>
    );
}

export default function AnnotateEditorDialog({
    annotation,
    imageDimensions,
    isReading = false,
    isReviewing = false,
    ocrModelCount = 0,
    onSave,
    onSkip,
    onClose,
    onBoxChange,
    onRead,
    onReadWithGemini,
    onDirtyChange,
}) {
    return (
        <div className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center p-4">
            <div
                role="dialog"
                aria-modal="false"
                aria-labelledby="annotation-editor-title"
                className="pointer-events-auto w-[min(28rem,calc(100vw-2rem))]"
            >
                <DraggableWrapper
                    title={<span id="annotation-editor-title">{typeof annotation.id === 'number' ? 'Modifier la bulle' : 'Nouvelle bulle'}</span>}
                    onClose={onClose}
                    className="w-full"
                    tone="dark"
                    storageKey="annotate-editor-dialog-pos"
                >
                    <div className="p-4 sm:p-6">
                        <ValidationForm
                            key={annotation.id}
                            annotationData={annotation}
                            onSave={onSave}
                            onCancel={isReviewing ? onSkip : onClose}
                            cancelLabel={isReviewing ? 'Ignorer cette bulle' : 'Annuler'}
                            onDirtyChange={onDirtyChange}
                            tone="dark"
                        >
                            <BoxFields box={annotation} imageDimensions={imageDimensions} onChange={onBoxChange} />
                        </ValidationForm>

                        <div className="mt-4 flex flex-wrap items-center justify-center gap-2 border-t border-white/10 pt-4">
                            {ocrModelCount > 0 && (
                                <Button
                                    type="button"
                                    variant="ghost"
                                    size="sm"
                                    disabled={isReading}
                                    className="text-xs text-slate-300 hover:bg-white/10 hover:text-white"
                                    onClick={onRead}
                                >
                                    <RotateCcw /> Relire avec {ocrModelCount > 1 ? `les ${ocrModelCount} modèles` : 'le modèle OCR'}
                                </Button>
                            )}
                            <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                disabled={isReading}
                                className="text-xs text-slate-300 hover:bg-white/10 hover:text-white"
                                onClick={onReadWithGemini}
                            >
                                <CloudLightning /> Relire avec Gemini
                            </Button>
                        </div>
                    </div>
                </DraggableWrapper>
            </div>
        </div>
    );
}
