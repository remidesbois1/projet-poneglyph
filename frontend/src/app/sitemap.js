import { listMangasForPrerender } from "@/lib/server/mangas";
import { SITE_URL } from "@/lib/site";

// Next.js only accepts a literal here; same value as CATALOG_REVALIDATE_SECONDS.
export const revalidate = 300;

export default async function sitemap() {
    const mangas = await listMangasForPrerender() ?? [];

    return [
        { url: SITE_URL, changeFrequency: 'weekly', priority: 1 },
        ...mangas.flatMap(({ slug }) => [
            { url: `${SITE_URL}/${slug}/dashboard`, changeFrequency: 'daily', priority: 0.8 },
            { url: `${SITE_URL}/${slug}/search`, changeFrequency: 'weekly', priority: 0.8 },
        ]),
        { url: `${SITE_URL}/sandbox`, changeFrequency: 'monthly', priority: 0.5 },
        { url: `${SITE_URL}/mentions-legales`, changeFrequency: 'yearly', priority: 0.1 },
        { url: `${SITE_URL}/confidentialite`, changeFrequency: 'yearly', priority: 0.1 },
    ];
}
