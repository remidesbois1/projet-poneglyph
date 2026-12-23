import { afterEach, describe, expect, it, vi } from 'vitest';
import { getDesktopInfo, getDesktopUpdateMessage, invokeDesktopCommand, isMissingDesktopCommand, resolveDesktopInvoke } from './desktopShell';

const tauri = vi.hoisted(() => ({ invoke: vi.fn(), isTauri: vi.fn(() => false) }));
vi.mock('@tauri-apps/api/core', () => tauri);

afterEach(() => {
    vi.useRealTimers();
    delete window.__TAURI_INTERNALS__;
    tauri.isTauri.mockReturnValue(false);
});

describe('desktop shell detection', () => {
    it('stays null in a browser and waits for a late bridge in the app', async () => {
        await expect(resolveDesktopInvoke()).resolves.toBeNull();

        vi.useFakeTimers();
        const late = resolveDesktopInvoke({ waitMs: 3000 });
        await vi.advanceTimersByTimeAsync(500);
        window.__TAURI_INTERNALS__ = {};
        await vi.advanceTimersByTimeAsync(200);
        await expect(late).resolves.toBe(tauri.invoke);
    });
});

describe('desktop protocol', () => {
    const missing = [
        'get_desktop_info not allowed. Command not found',
        'Command get_desktop_info not found',
        'Command get_desktop_info not allowed by ACL',
    ];

    it.each(missing)('reads an app that cannot report its version as protocol 1: %s', async (message) => {
        const info = await getDesktopInfo(vi.fn().mockRejectedValue(message));
        expect(info.protocolVersion).toBe(1);
        expect(getDesktopUpdateMessage(info)).toBeNull();
    });

    it('reads the version of recent apps', async () => {
        const invoke = vi.fn().mockResolvedValue({ app_version: '1.1.0', protocol_version: 2, local_origin_enabled: false });
        await expect(getDesktopInfo(invoke)).resolves.toEqual({ appVersion: '1.1.0', protocolVersion: 2, localOriginEnabled: false });
    });

    it('explains in French that an unsupported app must be updated', () => {
        const info = { appVersion: '1.1.0', protocolVersion: 2 };
        expect(getDesktopUpdateMessage(info, 2)).toBeNull();
        expect(getDesktopUpdateMessage(info, 3)).toMatch(/Desktop \(1\.1\.0\) n’est plus compatible.*Installez la dernière version/);
        expect(getDesktopUpdateMessage({ appVersion: null, protocolVersion: 1 }, 2)).toMatch(/Poneglyph Desktop n’est plus compatible/);
    });

    it('does not mistake a real failure for an old app', async () => {
        const failure = new Error('Mémoire GPU insuffisante.');
        expect(isMissingDesktopCommand(failure)).toBe(false);
        expect(isMissingDesktopCommand('Page not found')).toBe(false);
        await expect(invokeDesktopCommand(vi.fn().mockRejectedValue(failure), 'run_local_ocr')).rejects.toBe(failure);
        await expect(invokeDesktopCommand(vi.fn().mockRejectedValue(missing[0]), 'x')).rejects.toThrow(/Mettez l’application à jour/);
        await expect(getDesktopInfo(vi.fn().mockRejectedValue(failure))).rejects.toBe(failure);
    });
});
