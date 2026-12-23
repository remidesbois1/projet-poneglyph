import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { toast } from 'sonner';
import LocalOcrStatusIndicator from './LocalOcrStatusIndicator';

const context = vi.hoisted(() => ({ current: {} }));
vi.mock('@/context/TauriLocalOcrContext', () => ({ useTauriLocalOcrContext: () => context.current }));
vi.mock('sonner', () => ({ toast: { error: vi.fn() } }));

const LOADED = { installed: true, loaded: true, ready: true };
const releaseButton = () => screen.queryByRole('button', { name: 'Libérer la mémoire' });

function renderIndicator(overrides) {
    context.current = {
        isTauri: true,
        localConnectionState: { status: 'online' },
        canUnloadLocalModels: true,
        unloadLocalOcrModels: vi.fn().mockResolvedValue({ ok: true }),
        localTextModelStatus: LOADED,
        ...overrides,
    };
    render(<LocalOcrStatusIndicator />);
    return context.current;
}

beforeEach(() => vi.clearAllMocks());

describe('memory release', () => {
    it('releases the loaded models', async () => {
        const { unloadLocalOcrModels } = renderIndicator();
        fireEvent.click(releaseButton());
        await waitFor(() => expect(unloadLocalOcrModels).toHaveBeenCalledWith());
        expect(toast.error).not.toHaveBeenCalled();
    });

    it.each([
        ['the installed app is too old', { canUnloadLocalModels: false }],
        ['nothing is loaded', { localTextModelStatus: { installed: true, loaded: false } }],
        ['a model is being loaded', { isLoadingLocalSuryaModel: true }],
    ])('is not offered when %s', (_, overrides) => {
        renderIndicator(overrides);
        expect(releaseButton()).toBeNull();
    });

    it('explains a refusal, reported or thrown while a batch owns the engines', async () => {
        renderIndicator({
            unloadLocalOcrModels: vi.fn().mockResolvedValueOnce({ ok: false, error: 'Moteur arrêté' }).mockRejectedValueOnce(new Error('Un lot OCR est en cours')),
        });
        fireEvent.click(releaseButton());
        await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Moteur arrêté'));
        fireEvent.click(releaseButton());
        await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Un lot OCR est en cours'));
    });
});

describe('diagnostics', () => {
    it('shows why the engine did not start', () => {
        renderIndicator({ localError: 'Aucun Python utilisable.\nJournal complet : C:/logs/ocr-local.log' });
        expect(screen.getByRole('alert')).toHaveTextContent(/Aucun Python utilisable\..*ocr-local\.log/);
    });

    it('tells when the GPU or its accelerated engine is not used', () => {
        renderIndicator({
            localHealth: { torch_available: true, cuda_available: false },
            localTextModelStatus: { ...LOADED, optimized_engine_error: 'noyau absent' },
            localSuryaModelStatus: { installed: true, loaded: false, optimized_engine_error: 'ancienne erreur' },
        });
        expect(screen.getByText(/aucune carte NVIDIA/)).toBeInTheDocument();
        expect(screen.getByText(/Accélération GPU inactive pour LightOnOCR 2 : noyau absent/)).toBeInTheDocument();
        expect(screen.queryByText(/ancienne erreur/)).toBeNull();
        expect(screen.queryByRole('alert')).toBeNull();
    });
});
