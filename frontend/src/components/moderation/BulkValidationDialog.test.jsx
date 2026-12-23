import React from 'react';
import { render, screen, within, fireEvent, waitFor, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import BubbleReviewList from '@/components/BubbleReviewList';
import PageReviewList from '@/components/PageReviewList';
import { approvePagesOfManga, getBubblesToReview, getPagesToReview, validateBubblesOfManga } from '@/lib/adminApi';
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ session: { access_token: 'test', user: { id: 'admin' } } }) }));
const manga = vi.hoisted(() => ({ current: null }));
vi.mock('@/context/MangaContext', () => ({ useManga: () => manga.current }));
vi.mock('@/hooks/useUserProfile', () => ({ useUserProfile: () => ({ profile: { role: 'Admin' } }) }));
vi.mock('@/lib/adminApi', () => ({ approvePagesOfManga: vi.fn(), getBubblesToReview: vi.fn(), getPagesToReview: vi.fn(), validateBubblesOfManga: vi.fn() }));
vi.mock('@/lib/api', () => ({ validateBubble: vi.fn(), rejectBubble: vi.fn() }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), warning: vi.fn(), error: vi.fn() } }));
vi.mock('@/components/BubbleReviewItem', () => ({ default: () => <div>Bulle</div> }));
vi.mock('@/components/moderation/ReviewPageThumbnail', () => ({ default: () => null }));
vi.mock('@/components/ValidationForm', () => ({ default: () => null }));
beforeEach(() => {
 vi.clearAllMocks();
 manga.current = { mangaSlug: 'one-piece', currentManga: { titre: 'One Piece' } };
 getBubblesToReview.mockResolvedValue({ data: { results: [{ id: 1 }], totalCount: 12 } });
 getPagesToReview.mockResolvedValue({ data: [{ id: 1, numero_page: 1, pending_bubbles: 3 }, { id: 2, numero_page: 2, pending_bubbles: 4 }] });
});
describe.each([
 ['bulles', BubbleReviewList, validateBubblesOfManga, '12 bulles en attente de « One Piece » seront publiées sans relecture. Les autres séries ne sont pas concernées.'],
 ['pages', PageReviewList, approvePagesOfManga, '2 pages en attente de « One Piece » seront validées et publiées, avec 7 bulles proposées. Les autres séries ne sont pas concernées.'],
])('bulk confirmation for %s', (resource, List, approve, effect) => {
 it('opens the shared modal with the total and cancels without approving', async () => {
  render(<List />);
  fireEvent.click(await screen.findByRole('button', { name: 'Tout valider' }));
  const dialog = screen.getByRole('dialog');
  expect(dialog).toHaveAccessibleName('Valider toutes les ' + resource + ' de « One Piece » ?');
  expect(dialog).toHaveTextContent(effect);
  expect(approve).not.toHaveBeenCalled();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Annuler' }));
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(approve).not.toHaveBeenCalled();
 });
 it('waits for success and blocks duplicate submissions', async () => {
  let finish;
  approve.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  render(<List />);
  fireEvent.click(await screen.findByRole('button', { name: 'Tout valider' }));
  const dialog = screen.getByRole('dialog');
  const submit = within(dialog).getByRole('button', { name: 'Tout valider' });
  fireEvent.click(submit); fireEvent.click(submit);
  expect(approve).toHaveBeenCalledOnce();
  expect(within(dialog).getByRole('button', { name: 'Validation en cours…' })).toBeDisabled();
  expect(within(dialog).getByRole('button', { name: 'Annuler' })).toBeDisabled();
  await act(async () => finish({ data: {} }));
  expect(approve).toHaveBeenCalledWith('one-piece');
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
 });
 it('keeps API failures inside the modal and allows retrying', async () => {
  approve.mockRejectedValueOnce({ response: { data: { error: 'Validation indisponible.' } } }).mockResolvedValue({ data: {} });
  render(<List />);
  fireEvent.click(await screen.findByRole('button', { name: 'Tout valider' }));
  const dialog = screen.getByRole('dialog');
  fireEvent.click(within(dialog).getByRole('button', { name: 'Tout valider' }));
  expect(await within(dialog).findByRole('alert')).toHaveTextContent('Validation indisponible.');
  fireEvent.click(within(dialog).getByRole('button', { name: 'Tout valider' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(approve).toHaveBeenCalledTimes(2);
 });
});

describe('moderation queues follow the displayed manga', () => {
 it.each([
  ['bulles', BubbleReviewList, getBubblesToReview, { data: { results: [], totalCount: 0 } }],
  ['pages', PageReviewList, getPagesToReview, { data: [] }],
 ])('reloads %s for the new manga and ignores the late answer of the previous one', async (_, List, load, empty) => {
  let resolveFirst;
  load.mockReturnValueOnce(new Promise(resolve => { resolveFirst = resolve; })).mockResolvedValueOnce(empty);
  const { rerender } = render(<List />);
  expect(load.mock.calls[0][0]).toBe('one-piece');
  manga.current = { mangaSlug: 'berserk', currentManga: { titre: 'Berserk' } };
  rerender(<List />);
  expect(await screen.findByText(/dans « Berserk »/)).toHaveTextContent(/^0 /);
  expect(load.mock.calls[1][0]).toBe('berserk');
  expect(load.mock.calls[0].at(-1).signal.aborted).toBe(true);
  await act(async () => resolveFirst({ data: List === PageReviewList ? [{ id: 9, numero_page: 9 }] : { results: [{ id: 9 }], totalCount: 1 } }));
  expect(screen.getByText(/dans « Berserk »/)).toHaveTextContent(/^0 /);
 });
});
