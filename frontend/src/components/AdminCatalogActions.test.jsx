import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { deleteCatalogItem, updateCatalogItem } from '@/lib/adminApi';
import { toast } from 'sonner';
import AdminCatalogActions from './AdminCatalogActions';

vi.mock('@/lib/adminApi', () => ({ deleteCatalogItem: vi.fn(), updateCatalogItem: vi.fn() }));
vi.mock('sonner', () => ({ toast: { success: vi.fn() } }));

const onChanged = vi.fn();
const onDeleted = vi.fn();
const show = () => render(
    <AdminCatalogActions kind="chapter" item={{ id: 5, numero: 12, titre: 'Titre fautif' }} pageCount={20} onChanged={onChanged} onDeleted={onDeleted} />,
);

describe('AdminCatalogActions', () => {
    beforeEach(() => vi.clearAllMocks());

    it('sends only what changed and keeps the form open on a number conflict', async () => {
        updateCatalogItem.mockRejectedValueOnce({ response: { status: 409, data: { error: 'Le chapitre 13 existe déjà.' } } }).mockResolvedValue({ data: {} });
        show();
        fireEvent.click(screen.getByRole('button', { name: 'Modifier le chapitre 12' }));
        expect(screen.getByRole('button', { name: 'Enregistrer' })).toBeDisabled();
        fireEvent.change(screen.getByLabelText('Numéro'), { target: { value: '13' } });
        fireEvent.click(screen.getByRole('button', { name: 'Enregistrer' }));
        expect(await screen.findByRole('alert')).toHaveTextContent('Le chapitre 13 existe déjà.');
        expect(updateCatalogItem).toHaveBeenCalledWith('chapter', 5, { numero: 13 });
        expect(onChanged).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole('button', { name: 'Enregistrer' }));
        await waitFor(() => expect(onChanged).toHaveBeenCalledOnce());
    });

    it('forces the deletion of validated work only after the typed confirmation', async () => {
        deleteCatalogItem
            .mockRejectedValueOnce({ response: { status: 409, data: { code: 'HAS_VALIDATED_BUBBLES', validatedBubbles: 34 } } })
            .mockResolvedValue({ data: { deletedPages: 20, deletedBubbles: 40 } });
        show();
        fireEvent.click(screen.getByRole('button', { name: 'Supprimer le chapitre 12' }));
        const confirm = screen.getByRole('button', { name: 'Supprimer définitivement' });
        fireEvent.click(confirm);
        expect(await screen.findByRole('alert')).toHaveTextContent('34 bulle(s) déjà validée(s)');
        expect(deleteCatalogItem).toHaveBeenLastCalledWith('chapter', 5, { force: false });
        expect(confirm).toBeDisabled();
        fireEvent.change(screen.getByLabelText(/Pour confirmer/), { target: { value: 'supprimer chapitre 13' } });
        expect(confirm).toBeDisabled();
        fireEvent.change(screen.getByLabelText(/Pour confirmer/), { target: { value: 'Supprimer chapitre 12' } });
        fireEvent.click(confirm);
        await waitFor(() => expect(onDeleted).toHaveBeenCalledOnce());
        expect(deleteCatalogItem).toHaveBeenLastCalledWith('chapter', 5, { force: true });
        expect(toast.success).toHaveBeenCalledWith('Chapitre 12 supprimé.', { description: '20 page(s) et 40 bulle(s) supprimées.' });
    });

    it('shows a refusal that cannot be forced', async () => {
        deleteCatalogItem.mockRejectedValue({ response: { status: 409, data: { code: 'IN_USE', error: 'Un lot OCR utilise ce chapitre.' } } });
        show();
        fireEvent.click(screen.getByRole('button', { name: 'Supprimer le chapitre 12' }));
        fireEvent.click(screen.getByRole('button', { name: 'Supprimer définitivement' }));
        expect(await screen.findByRole('alert')).toHaveTextContent('Un lot OCR utilise ce chapitre.');
        expect(screen.queryByLabelText(/Pour confirmer/)).not.toBeInTheDocument();
    });
});
