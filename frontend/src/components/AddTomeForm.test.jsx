import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { createTome } from '@/lib/api';
import AddTomeForm from './AddTomeForm';

vi.mock('@/lib/api', () => ({ createTome: vi.fn() }));
vi.mock('@/context/MangaContext', () => ({ useManga: () => ({ mangaSlug: 'one-piece' }) }));

it('keeps the fields on failure, then confirms the creation and announces the new tome', async () => {
    createTome.mockRejectedValueOnce({ response: { data: { error: 'Le tome 3 existe déjà.' } } }).mockResolvedValue({ data: {} });
    const onTomeAdded = vi.fn();
    render(<AddTomeForm onTomeAdded={onTomeAdded} />);
    fireEvent.change(screen.getByLabelText('Numéro'), { target: { value: '3' } });
    fireEvent.change(screen.getByLabelText('Titre'), { target: { value: 'Alabasta' } });
    fireEvent.click(screen.getByRole('button', { name: 'Créer le tome' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Le tome 3 existe déjà.');
    expect(screen.getByLabelText('Titre')).toHaveValue('Alabasta');
    fireEvent.click(screen.getByRole('button', { name: 'Créer le tome' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Tome 3 créé.');
    expect(screen.getByLabelText('Titre')).toHaveValue('');
    expect(onTomeAdded).toHaveBeenCalledOnce();
});
