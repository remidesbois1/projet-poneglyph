import SearchClient from './SearchClient';
import { getEnabledManga } from '@/lib/server/mangas';

export async function generateMetadata({ params }) {
    const { mangaSlug } = await params;
    const manga = await getEnabledManga(mangaSlug);
    if (!manga) return {};

    return {
        title: `Recherche ${manga.titre}`,
        description: `Retrouvez une scène, un dialogue ou un personnage dans ${manga.titre}. Une citation exacte ou une simple description suffit.`,
        alternates: { canonical: `/${manga.slug}/search` },
        openGraph: {
            title: `Recherche ${manga.titre}`,
            description: `Retrouvez une scène de ${manga.titre} à partir d’une réplique ou d’une description.`,
            type: 'website',
        },
    };
}

export default function Page() {
    return <SearchClient />;
}
