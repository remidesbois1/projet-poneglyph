import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { confirmLosingWork, useUnsavedWork } from './useUnsavedWork';

function Screen({ active, onNavigate }) {
    useUnsavedWork(active, 'Perdre le travail ?');
    return (
        <>
            <a href="https://example.org/" onClick={(event) => { event.preventDefault(); onNavigate(); }}>Quitter</a>
            <a href="#detail" onClick={(event) => { event.preventDefault(); onNavigate(); }}>Ancre</a>
        </>
    );
}
const reload = () => {
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
};

beforeEach(() => { vi.spyOn(window, 'confirm').mockReturnValue(false); });
afterEach(() => { vi.restoreAllMocks(); });

it('blocks a reload and a link while work is in progress, then lets go', () => {
    const onNavigate = vi.fn();
    const { rerender } = render(<Screen active onNavigate={onNavigate} />);
    expect(reload()).toBe(true);
    fireEvent.click(screen.getByText('Quitter'));
    expect(onNavigate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Ancre'));
    expect(onNavigate).toHaveBeenCalledOnce();
    window.confirm.mockReturnValue(true);
    fireEvent.click(screen.getByText('Quitter'));
    expect(onNavigate).toHaveBeenCalledTimes(2);
    window.confirm.mockClear();
    rerender(<Screen active={false} onNavigate={onNavigate} />);
    expect(reload()).toBe(false);
    fireEvent.click(screen.getByText('Quitter'));
    expect(window.confirm).not.toHaveBeenCalled();
});

it('covers navigation that is not a link while a screen has work', () => {
    const { unmount } = render(<Screen active onNavigate={() => {}} />);
    expect(confirmLosingWork()).toBe(false);
    expect(window.confirm).toHaveBeenCalledWith('Perdre le travail ?');
    unmount();
    expect(confirmLosingWork()).toBe(true);
});
