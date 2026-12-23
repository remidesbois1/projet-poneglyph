import { describe, expect, it } from 'vitest';
import { getSafeNextPath } from './safeNextPath';

describe('getSafeNextPath', () => {
    it.each([
        ['/one-piece/dashboard', '/one-piece/dashboard'],
        ['/one-piece/search?q=luffy#top', '/one-piece/search?q=luffy#top'],
    ])('keeps internal path %s', (next, expected) => {
        expect(getSafeNextPath(next)).toBe(expected);
    });

    it.each([
        null,
        '',
        'javascript:alert(1)',
        ' javascript:alert(1)',
        'java\nscript:alert(1)',
        '//evil.example',
        '/\\evil.example',
        '/\t/evil.example',
        '/.//evil.example',
        'https://evil.example/path',
        'data:text/html,x',
    ])('rejects %j', (next) => {
        expect(getSafeNextPath(next)).toBe('/');
    });
});
