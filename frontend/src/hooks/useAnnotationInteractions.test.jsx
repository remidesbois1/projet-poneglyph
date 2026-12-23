import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { canCreateBubble } from '@/lib/bubblePermissions';
import { useAnnotationInteractions } from './useAnnotationInteractions';

vi.mock('@/lib/api', () => ({ updateBubbleGeometry: vi.fn() }));

describe('annotation drawing permissions', () => {
    it.each(['pending_review', 'completed'])('lets Admin draw a new region on a %s page', (statut) => {
        const context = { page: { statut }, user: { id: 'admin' }, role: 'Admin', isGuest: false };
        const setRectangle = vi.fn();
        const { result } = renderHook(() => useAnnotationInteractions({
            canEdit: canCreateBubble(context), pageStatus: statut, isMobile: false,
            containerRef: { current: { getBoundingClientRect: () => ({ left: 0, top: 0 }) } },
            imageRef: { current: { naturalWidth: 100, offsetWidth: 100 } },
            existingBubbles: [], setPendingAnnotation: vi.fn(), setRectangle,
        }));
        act(() => result.current.handleMouseDown({ clientX: 10, clientY: 20, preventDefault: vi.fn() }));
        expect(result.current.isDrawing).toBe(true);
        act(() => result.current.handleMouseMove({ clientX: 40, clientY: 60, preventDefault: vi.fn() }));
        act(() => result.current.handleMouseUp({ clientX: 40, clientY: 60, preventDefault: vi.fn() }));
        expect(setRectangle).toHaveBeenLastCalledWith({ x: 10, y: 20, w: 30, h: 40 });
    });

    it('keeps the same completed page locked for Modo', () => {
        const { result } = renderHook(() => useAnnotationInteractions({
            canEdit: canCreateBubble({ page: { statut: 'completed' }, user: { id: 'modo' }, role: 'Modo', isGuest: false }),
            isMobile: false,
        }));
        act(() => result.current.handleMouseDown({ preventDefault: vi.fn() }));
        expect(result.current.isDrawing).toBe(false);
    });
});
