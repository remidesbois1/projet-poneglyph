import { describe, expect, it } from 'vitest';
import { buildContentSecurityPolicy, buildSecurityHeaders } from './securityHeaders.mjs';

const environment = { backendUrl: 'https://api.poneglyph.fr/api', supabaseUrl: 'https://projet.supabase.co' };
const directive = (policy, name) => policy.split('; ').find(part => part.startsWith(`${name} `)).split(' ').slice(1);

describe('Content Security Policy', () => {
    it('opens the API and Supabase by origin, realtime included', () => {
        const sources = directive(buildContentSecurityPolicy(environment), 'connect-src');
        expect(sources).toEqual(expect.arrayContaining(['https://api.poneglyph.fr', 'https://projet.supabase.co', 'wss://projet.supabase.co']));
    });

    it('never opens a directive to any host, nor eval in production', () => {
        const policy = buildContentSecurityPolicy(environment);
        expect(policy).not.toMatch(/ (\*|https:|http:)( |;|$)/);
        expect(policy).not.toContain("'unsafe-eval'");
        expect(directive(buildContentSecurityPolicy({ ...environment, isDevelopment: true }), 'script-src')).toContain("'unsafe-eval'");
    });

    it('lets nobody frame the pages, and keeps the commands of the desktop application', () => {
        expect(directive(buildContentSecurityPolicy(environment), 'frame-ancestors')).toEqual(["'none'"]);
        expect(directive(buildContentSecurityPolicy(environment), 'connect-src')).toEqual(expect.arrayContaining(['ipc:', 'http://ipc.localhost']));
    });

    it('stays valid when an address is missing from the environment', () => {
        expect(buildContentSecurityPolicy({})).not.toMatch(/undefined|null|false/);
    });

    it('is enforced, next to the isolation headers WebAssembly threads need', () => {
        const headers = Object.fromEntries(buildSecurityHeaders(environment).map(({ key, value }) => [key, value]));
        expect(headers).toMatchObject({
            'Content-Security-Policy': expect.any(String),
            'Cross-Origin-Embedder-Policy': 'require-corp',
            'X-Content-Type-Options': 'nosniff',
        });
    });
});
