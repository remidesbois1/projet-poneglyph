import React, { useRef } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useAnnotationInteractions } from './useAnnotationInteractions';

const bubble = { id: 7, x: 100, y: 100, w: 200, h: 100 };
const handlers = { onDraw: vi.fn(), onMove: vi.fn(), onMoveEnd: vi.fn() };

/** A 1000 × 1000 page displayed at half its size. */
function Page({ canEdit = true, canEditBubble = () => true, disabled = false, handle = null }) {
    const containerRef = useRef(null);
    const imageRef = useRef({ naturalWidth: 1000, naturalHeight: 1000, offsetWidth: 500 });
    const interactions = useAnnotationInteractions({ containerRef, imageRef, canEdit, canEditBubble, disabled, ...handlers });
    return (
        <div
            ref={(element) => {
                if (element) element.getBoundingClientRect = () => ({ left: 0, top: 0, width: 500, height: 500 });
                containerRef.current = element;
            }}
            data-testid="page"
            onPointerDown={interactions.handlePointerDown}
            onPointerMove={interactions.handlePointerMove}
            onPointerUp={interactions.handlePointerUp}
            onPointerCancel={interactions.handlePointerCancel}
        >
            {interactions.drawing && <span>tracé</span>}
            <button type="button" onPointerDown={event => interactions.handleInteractionStart(event, handle ? 'resize' : 'move', handle, bubble, bubble)}>bulle</button>
        </div>
    );
}
const at = (clientX, clientY, pointerType = 'mouse') => ({ clientX, clientY, pointerId: 1, pointerType, button: 0 });

describe('drawing a box', () => {
    beforeEach(() => { vi.clearAllMocks(); });

    it.each(['mouse', 'touch', 'pen'])('works with a %s, in image pixels', (pointerType) => {
        render(<Page />);
        const page = screen.getByTestId('page');
        fireEvent.pointerDown(page, at(10, 20, pointerType));
        fireEvent.pointerMove(page, at(60, 80, pointerType));
        expect(screen.getByText('tracé')).toBeInTheDocument();
        fireEvent.pointerUp(page, at(60, 80, pointerType));
        expect(handlers.onDraw).toHaveBeenCalledExactlyOnceWith({ x: 20, y: 40, w: 100, h: 120 });
    });

    it('stays inside the page when the pointer leaves it', () => {
        render(<Page />);
        const page = screen.getByTestId('page');
        fireEvent.pointerDown(page, at(450, 450));
        fireEvent.pointerUp(page, at(900, 700));
        expect(handlers.onDraw).toHaveBeenCalledWith({ x: 900, y: 900, w: 100, h: 100 });
    });

    it('ignores clicks, interrupted gestures and locked pages', () => {
        const view = render(<Page />);
        const page = screen.getByTestId('page');
        fireEvent.pointerDown(page, at(10, 10));
        fireEvent.pointerUp(page, at(12, 11));
        fireEvent.pointerDown(page, at(10, 10));
        fireEvent.pointerCancel(page, at(100, 100));
        for (const props of [{ canEdit: false }, { disabled: true }]) {
            view.rerender(<Page {...props} />);
            fireEvent.pointerDown(page, at(10, 10));
            fireEvent.pointerUp(page, at(100, 100));
        }
        expect(handlers.onDraw).not.toHaveBeenCalled();
    });
});

describe('moving a saved bubble', () => {
    beforeEach(() => { vi.clearAllMocks(); });

    it('follows the pointer, then hands over the final box once', () => {
        render(<Page />);
        fireEvent.pointerDown(screen.getByText('bulle'), at(100, 100));
        fireEvent.pointerMove(window, at(110, 90));
        fireEvent.pointerMove(window, at(130, 90));
        expect(handlers.onMove).toHaveBeenLastCalledWith(bubble, { x: 160, y: 80, w: 200, h: 100 });
        fireEvent.pointerUp(window, at(130, 90));
        expect(handlers.onMoveEnd).toHaveBeenCalledExactlyOnceWith(bubble, { x: 160, y: 80, w: 200, h: 100 });
        expect(handlers.onDraw).not.toHaveBeenCalled();
    });

    it('resizes from a corner without leaving the page or collapsing', () => {
        render(<Page handle="nw" />);
        fireEvent.pointerDown(screen.getByText('bulle'), at(100, 100));
        fireEvent.pointerMove(window, at(-900, 900));
        expect(handlers.onMove).toHaveBeenLastCalledWith(bubble, { x: 0, y: 180, w: 300, h: 20 });
    });

    it('saves nothing for a simple click or a bubble the account cannot edit', () => {
        const view = render(<Page />);
        fireEvent.pointerDown(screen.getByText('bulle'), at(100, 100));
        fireEvent.pointerUp(window, at(100, 100));
        view.rerender(<Page canEditBubble={() => false} />);
        fireEvent.pointerDown(screen.getByText('bulle'), at(100, 100));
        fireEvent.pointerMove(window, at(150, 150));
        fireEvent.pointerUp(window, at(150, 150));
        expect(handlers.onMoveEnd).not.toHaveBeenCalled();
    });
});
