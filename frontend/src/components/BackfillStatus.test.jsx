import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getBackfills, stopBackfill } from '@/lib/adminApi';
import { triggerGeminiBackfill } from '@/lib/api';
import { toast } from 'sonner';
import BackfillStatus from './BackfillStatus';

vi.mock('@/lib/adminApi', () => ({ getBackfills: vi.fn(), stopBackfill: vi.fn() }));
vi.mock('@/lib/api', () => ({ triggerF2llmBackfill: vi.fn(), triggerGeminiBackfill: vi.fn(), triggerVoyageBackfill: vi.fn() }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const idle = (provider) => ({ provider, status: 'idle', processed: 0, total: null, skipped: 0, failed: 0, manga: null, error: null });
const answer = (gemini) => ({ data: { backfills: [idle('voyage'), { ...idle('gemini'), ...gemini }, idle('f2llm')] } });
const row = () => within(screen.getByRole('listitem', { name: /Gemini/ }));
const settle = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));

describe('BackfillStatus', () => {
    beforeEach(() => { vi.clearAllMocks(); vi.useFakeTimers(); });
    afterEach(() => vi.useRealTimers());

    it('follows a running calculation, stops it and refreshes the statistics at the end', async () => {
        const onSettled = vi.fn();
        getBackfills.mockResolvedValue(answer({ status: 'running', processed: 3, total: 10, failed: 1, manga: 'one-piece' }));
        stopBackfill.mockResolvedValue({ data: {} });
        render(<BackfillStatus mangaSlug="one-piece" onSettled={onSettled} />);
        await settle();
        expect(row().getByText('3/10 page(s) calculée(s) · 1 en erreur · série one-piece')).toBeInTheDocument();
        expect(row().queryByRole('button', { name: 'Lancer' })).not.toBeInTheDocument();
        fireEvent.click(row().getByRole('button', { name: 'Arrêter' }));
        await settle();
        expect(stopBackfill).toHaveBeenCalledWith('gemini', 'one-piece');
        expect(onSettled).not.toHaveBeenCalled();
        getBackfills.mockResolvedValue(answer({ status: 'stopped', processed: 4, total: 10 }));
        await settle(4000);
        expect(row().getByText('Arrêté')).toBeInTheDocument();
        expect(onSettled).toHaveBeenCalledOnce();
    });

    it('shows why the server refused to start and stops polling once closed', async () => {
        getBackfills.mockResolvedValue(answer({}));
        triggerGeminiBackfill.mockRejectedValue({ response: { status: 503, data: { error: 'Clé Gemini absente.' } } });
        const { unmount } = render(<BackfillStatus mangaSlug="one-piece" />);
        await settle();
        fireEvent.click(row().getByRole('button', { name: 'Lancer' }));
        await settle();
        expect(toast.error).toHaveBeenCalledWith('Clé Gemini absente.');
        unmount();
        getBackfills.mockClear();
        await settle(60_000);
        expect(getBackfills).not.toHaveBeenCalled();
    });
});
