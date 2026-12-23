import { afterEach, describe, expect, it } from 'vitest';
import { cachePromptContents, getPrompt, invalidatePromptCache } from './promptConfig';

describe('getPrompt', () => {
    afterEach(invalidatePromptCache);

    it('names the current series in the page description prompt', async () => {
        cachePromptContents({});

        const prompt = await getPrompt('page_description', { seriesTitle: 'Vinland Saga' });

        expect(prompt).toContain('Analyse cette page de Vinland Saga afin');
        expect(prompt).not.toMatch(/One Piece|\{\{/);
    });

    it('stays usable when the series title is unknown', async () => {
        cachePromptContents({});

        expect(await getPrompt('page_description')).toContain('Analyse cette page de ce manga afin');
    });

    it('keeps prompts customized in the database, with or without the placeholder', async () => {
        cachePromptContents({ page_description: 'Décris cette page de One Piece.', ocr_bubble: 'Lis {{series_title}}.' });

        expect(await getPrompt('page_description', { seriesTitle: 'Naruto' })).toBe('Décris cette page de One Piece.');
        expect(await getPrompt('ocr_bubble', { seriesTitle: 'Naruto' })).toBe('Lis Naruto.');
    });
});
