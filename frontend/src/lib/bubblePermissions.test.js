import { describe, expect, it } from 'vitest';

import {
    canCreateBubble,
    canDeleteBubble,
    canEditBubble,
    canReorderBubbles,
    canSubmitPage,
} from './bubblePermissions';

const editablePage = { id: 1, statut: 'in_progress' };
const user = { id: 'user-1' };
const ownProposed = { id: 1, id_user_createur: 'user-1', statut: 'Proposé' };

describe('bubble reorder permissions', () => {
    it('allows admins to reorder moderated bubbles on every page; keeps moderator restrictions', () => {
        expect(canReorderBubbles({ page: editablePage, user, role: 'Admin', isGuest: false, bubbles: [ownProposed] })).toBe(true);
        expect(canReorderBubbles({ page: editablePage, user, role: 'Modo', isGuest: false, bubbles: [ownProposed] })).toBe(true);
        expect(canReorderBubbles({
            page: { ...editablePage, statut: 'pending_review' }, user, role: 'Admin', isGuest: false, bubbles: [ownProposed],
        })).toBe(true);
        expect(canReorderBubbles({
            page: editablePage, user, role: 'Admin', isGuest: false, bubbles: [{ ...ownProposed, statut: 'Validé' }],
        })).toBe(true);
        for (const statut of ['not_started', 'in_progress', 'pending_review', 'completed']) {
            const context = { page: { statut }, user, isGuest: false,
                bubbles: [ownProposed, { ...ownProposed, id: 2, statut: 'Validé', id_user_createur: 'other' },
                    { ...ownProposed, id: 3, statut: 'Rejeté' }] };
            expect(canReorderBubbles({ ...context, role: 'Admin' })).toBe(true);
            expect(canReorderBubbles({ ...context, role: 'Modo' })).toBe(false);
            expect(canReorderBubbles({ ...context, role: 'User' })).toBe(false);
            expect(canReorderBubbles({ ...context, role: 'Admin', isGuest: true })).toBe(false);
            expect(canReorderBubbles({ ...context, role: 'Admin', user: null })).toBe(false);
            expect(canReorderBubbles({ ...context, role: 'Admin', page: null })).toBe(false);
            expect(canReorderBubbles({ ...context, role: 'Admin', bubbles: [] })).toBe(false);
        }
    });

    it('allows a creator only for a complete set of own proposed bubbles', () => {
        expect(canReorderBubbles({
            page: editablePage,
            user,
            role: 'User',
            isGuest: false,
            bubbles: [ownProposed, { ...ownProposed, id: 2 }],
        })).toBe(true);
        expect(canReorderBubbles({
            page: editablePage,
            user,
            role: 'User',
            isGuest: false,
            bubbles: [ownProposed, { ...ownProposed, id: 2, id_user_createur: 'other' }],
        })).toBe(false);
        expect(canReorderBubbles({
            page: editablePage,
            user,
            role: 'User',
            isGuest: false,
            bubbles: [{ ...ownProposed, statut: 'Validé' }],
        })).toBe(false);
    });

    it('rejects guests, missing users and empty creator lists', () => {
        expect(canReorderBubbles({ page: editablePage, user, role: 'User', isGuest: true, bubbles: [ownProposed] })).toBe(false);
        expect(canReorderBubbles({ page: editablePage, user: null, role: 'User', isGuest: false, bubbles: [ownProposed] })).toBe(false);
        expect(canReorderBubbles({ page: editablePage, user, role: 'User', isGuest: false, bubbles: [] })).toBe(false);
    });
});

describe('bubble mutation permissions', () => {
    it('lets any account propose bubbles on an open page, and admins on every page', () => {
        expect(canCreateBubble({ page: editablePage, user, role: 'Admin', isGuest: false })).toBe(true);
        expect(canCreateBubble({ page: editablePage, user, role: 'Modo', isGuest: false })).toBe(true);
        expect(canCreateBubble({ page: editablePage, user, role: 'User', isGuest: false })).toBe(true);
        for (const statut of ['not_started', 'in_progress', 'pending_review', 'completed']) {
            const context = { page: { statut }, user, role: 'Admin', isGuest: false };
            expect(canCreateBubble(context)).toBe(true);
            for (const role of ['Modo', 'User']) {
                expect(canCreateBubble({ ...context, role })).toBe(['not_started', 'in_progress'].includes(statut));
            }
            expect(canCreateBubble({ ...context, isGuest: true })).toBe(false);
            expect(canCreateBubble({ ...context, user: null })).toBe(false);
            expect(canCreateBubble({ ...context, page: null })).toBe(false);
        }
    });

    it('lets only admins edit moderated bubbles, including completed pages', () => {
        const context = { page: editablePage, user, role: 'Admin', isGuest: false };
        expect(canEditBubble({ ...context, bubble: ownProposed })).toBe(true);
        expect(canEditBubble({ ...context, bubble: { ...ownProposed, statut: 'Validé' } })).toBe(true);
        expect(canEditBubble({ ...context, bubble: { ...ownProposed, statut: 'Rejeté' } })).toBe(true);
        expect(canEditBubble({ ...context, page:{statut:'completed'}, bubble:{...ownProposed,statut:'Validé'} })).toBe(true);
        expect(canEditBubble({ ...context, role:'Modo', bubble:{...ownProposed,statut:'Validé'} })).toBe(false);
        expect(canEditBubble({ ...context, isGuest:true, bubble:ownProposed })).toBe(false);
        expect(canEditBubble({
            ...context,
            page: { ...editablePage, statut: 'pending_review' },
            role: 'Modo',
            bubble: { ...ownProposed, id_user_createur: 'other' },
        })).toBe(true);
    });

    it('limits a contributor to their own proposals on an open page', () => {
        const context = { page: editablePage, user, role: 'User', isGuest: false };
        for (const isAllowed of [canEditBubble, canDeleteBubble]) {
            expect(isAllowed({ ...context, bubble: ownProposed })).toBe(true);
            expect(isAllowed({ ...context, bubble: { ...ownProposed, id_user_createur: 'other' } })).toBe(false);
            expect(isAllowed({ ...context, page: { statut: 'pending_review' }, bubble: ownProposed })).toBe(false);
        }
    });

    it('reserves sending a page to moderation to the team', () => {
        const context = { page: editablePage, user, isGuest: false };
        expect(['User', 'Modo', 'Admin'].map(role => canSubmitPage({ ...context, role }))).toEqual([false, true, true]);
        expect(canSubmitPage({ ...context, role: 'Modo', page: { statut: 'completed' } })).toBe(false);
    });

    it('keeps terminal deletion as an explicit admin override', () => {
        expect(canDeleteBubble({
            page: { ...editablePage, statut: 'completed' }, user, role: 'Admin', isGuest: false,
            bubble: { ...ownProposed, statut: 'Validé' },
        })).toBe(true);
        expect(canDeleteBubble({
            page: editablePage, user, role: 'User', isGuest: false,
            bubble: { ...ownProposed, statut: 'Validé' },
        })).toBe(false);
    });
});
