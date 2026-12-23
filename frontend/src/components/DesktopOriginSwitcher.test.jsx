import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import DesktopOriginSwitcher from './DesktopOriginSwitcher';

const tauri = vi.hoisted(() => ({ invoke: vi.fn(), isTauri: vi.fn(() => true) }));
vi.mock('@tauri-apps/api/core', () => tauri);

const answerInfo = (answer) => tauri.invoke.mockImplementation(async (command) => {
    if (command === 'get_desktop_info') return answer();
    return undefined;
});

describe('desktop origin switcher', () => {
    beforeEach(() => vi.clearAllMocks());

    it('is absent when the installed app refuses localhost', async () => {
        answerInfo(() => ({ app_version: '1.1.0', protocol_version: 2, local_origin_enabled: false }));
        const { container } = render(<DesktopOriginSwitcher />);
        await waitFor(() => expect(tauri.invoke).toHaveBeenCalledWith('get_desktop_info'));
        // Leaves the answer the time to reach the component.
        await act(() => new Promise(resolve => setTimeout(resolve, 20)));
        expect(container).toBeEmptyDOMElement();
    });

    it.each([
        ['1.0.1, which cannot describe itself', () => { throw 'Command get_desktop_info not found'; }],
        ['an app whose answer fails', () => { throw new Error('IPC interrompu'); }],
        ['a development build', () => ({ app_version: '1.1.0', protocol_version: 2, local_origin_enabled: true })],
    ])('still switches with %s', async (_, answer) => {
        answerInfo(answer);
        render(<DesktopOriginSwitcher />);
        fireEvent.click(await screen.findByRole('button', { name: 'poneglyph.fr' }));
        expect(tauri.invoke).toHaveBeenCalledWith('switch_frontend_origin', { target: 'production', path: '/' });
    });
});
