import { cache } from 'react';
import { createClient } from '@supabase/supabase-js';

export const CATALOG_REVALIDATE_SECONDS = 300;

const PUBLIC_COLUMNS = 'id, slug, titre, description, cover_url';

// A separate client: these reads go through the Next.js data cache, browser reads must not.
const catalog = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: (url, options) => fetch(url, { ...options, next: { revalidate: CATALOG_REVALIDATE_SECONDS } }) },
});

/** Throws when the catalogue cannot be read: an outage must never look like an empty catalogue. */
export const listEnabledMangas = cache(async () => {
    const { data, error } = await catalog.from('mangas').select(PUBLIC_COLUMNS).eq('enabled', true).order('titre');
    if (error) throw new Error(`Catalogue indisponible : ${error.message}`);
    return data;
});

/** Returns null for an unknown or disabled series, throws when the catalogue cannot be read. */
export const getEnabledManga = cache(async (slug) => {
    const { data, error } = await catalog.from('mangas').select(PUBLIC_COLUMNS).eq('slug', slug).eq('enabled', true).maybeSingle();
    if (error) throw new Error(`Catalogue indisponible : ${error.message}`);
    return data;
});

/**
 * At build time an outage must not break the image: the page is generated without the catalogue and regenerated
 * a few minutes later. At runtime the error is rethrown, so Next.js keeps serving the last good version.
 */
export async function listMangasForPrerender() {
    try {
        return await listEnabledMangas();
    } catch (error) {
        if (process.env.NEXT_PHASE !== 'phase-production-build') throw error;
        console.error(error.message);
        return null;
    }
}
