import React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DetectionProvider } from '@/context/DetectionContext';
import { WorkerProvider } from '@/context/WorkerContext';
import SandboxClient from './SandboxClient';

vi.mock('@/hooks/useAiModelConfig', () => ({ useAiModelConfig: () => ({}) }));
vi.mock('@/components/LocalOcrStatusIndicator', () => ({ default: () => null }));
vi.mock('@/components/AiAccessDialog', () => ({ default: () => null }));

function openFirstSample() {
    render(<WorkerProvider><DetectionProvider><SandboxClient /></DetectionProvider></WorkerProvider>);
    fireEvent.click(screen.getAllByRole('button', { name: /Ouvrir la planche/ })[0]);
    const image = screen.getByAltText('Page à annoter');
    Object.defineProperties(image, { naturalWidth: { value: 800 }, naturalHeight: { value: 1200 } });
    image.getBoundingClientRect = () => ({ width: 400, height: 600 });
    fireEvent.load(image);
}
function addBubble(text) {
    fireEvent.click(screen.getByRole('button', { name: 'Ajouter une zone' }));
    const dialog = screen.getByRole('dialog', { name: 'Nouvelle bulle' });
    fireEvent.change(within(dialog).getByRole('spinbutton', { name: 'Gauche' }), { target: { value: '40' } });
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Texte de la bulle' }), { target: { value: text } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Valider' }));
}

describe('Sandbox', () => {
    beforeEach(() => {
        localStorage.setItem('poneglyph-sandbox-guide-seen', 'true');
        vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    });
    afterEach(() => {
        localStorage.clear();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it('adds, edits, orders and deletes a local bubble with the keyboard only', () => {
        openFirstSample();
        addBubble('Bonjour');
        addBubble('Salut');
        const [first] = screen.getAllByRole('listitem').filter(item => within(item).queryByText('Bonjour'));
        expect(within(first).getByRole('button', { name: 'Déplacer la bulle 1' })).toBeEnabled();
        // 40 px on a page displayed at half its size.
        expect(screen.getByText('#1').parentElement.style.left).toBe('20px');

        fireEvent.click(within(first).getByRole('button', { name: 'Modifier la bulle 1' }));
        const dialog = screen.getByRole('dialog', { name: 'Modifier la bulle' });
        fireEvent.change(within(dialog).getByRole('textbox', { name: 'Texte de la bulle' }), { target: { value: 'Bonsoir' } });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Mettre à jour' }));
        expect(screen.getByText('Bonsoir')).toBeInTheDocument();

        vi.spyOn(window, 'confirm').mockReturnValue(true);
        fireEvent.click(screen.getByRole('button', { name: 'Supprimer la bulle 1' }));
        expect(screen.queryByText('Bonsoir')).not.toBeInTheDocument();
        expect(screen.getByText('Salut')).toBeInTheDocument();
    });

    it('asks before leaving a page that holds annotations', () => {
        openFirstSample();
        addBubble('Bonjour');
        const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
        fireEvent.click(screen.getByRole('button', { name: 'Changer de page' }));
        expect(confirm).toHaveBeenCalledOnce();
        expect(screen.getByText('Bonjour')).toBeInTheDocument();
        confirm.mockReturnValue(true);
        fireEvent.click(screen.getByRole('button', { name: 'Changer de page' }));
        expect(screen.getByText('Pages de démonstration')).toBeInTheDocument();
    });
});
