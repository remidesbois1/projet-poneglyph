import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { updateBubble } from '@/lib/api';
import ValidationForm from './ValidationForm';

vi.mock('@/lib/api', () => ({ updateBubble: vi.fn() }));

const bubble = { id: 7, texte_propose: 'Texte lu' };
const field = () => screen.getByRole('textbox', { name: 'Texte de la bulle' });
const type = (value) => fireEvent.change(field(), { target: { value } });

describe('ValidationForm', () => {
    beforeEach(() => { vi.clearAllMocks(); });

    it('stays open with the typed text when a correction is refused, then reports success once', async () => {
        const onValidationSuccess = vi.fn();
        updateBubble.mockRejectedValueOnce({ response: { data: { error: 'Cette bulle a déjà été modérée.' } } });
        render(<ValidationForm annotationData={bubble} onValidationSuccess={onValidationSuccess} />);
        type('Texte corrigé');
        await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Mettre à jour' })));
        expect(screen.getByRole('alert')).toHaveTextContent('Cette bulle a déjà été modérée.');
        expect(field()).toHaveValue('Texte corrigé');
        expect(onValidationSuccess).not.toHaveBeenCalled();

        updateBubble.mockResolvedValueOnce({ data: { ...bubble, texte_propose: 'Texte corrigé' } });
        await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Mettre à jour' })));
        expect(updateBubble).toHaveBeenLastCalledWith(7, { texte_propose: 'Texte corrigé' });
        expect(onValidationSuccess).toHaveBeenCalledExactlyOnceWith({ ...bubble, texte_propose: 'Texte corrigé' });
    });

    it('offers a late reading without erasing what was typed', () => {
        const onDirtyChange = vi.fn();
        const annotation = { id: 'manual-1', texte_propose: '' };
        const view = render(<ValidationForm annotationData={annotation} onSave={vi.fn()} onDirtyChange={onDirtyChange} />);
        type('Ma saisie');
        expect(onDirtyChange).toHaveBeenLastCalledWith(true);
        view.rerender(<ValidationForm annotationData={{ ...annotation, texte_propose: 'Lecture', ocr_candidates: [{ label: 'Indra OCR', text: 'Lecture' }] }} onSave={vi.fn()} onDirtyChange={onDirtyChange} />);
        expect(field()).toHaveValue('Ma saisie');
        fireEvent.click(screen.getByRole('button', { name: /Indra OCR/ }));
        expect(field()).toHaveValue('Lecture');
    });
});
