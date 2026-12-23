import DashboardClient from './DashboardClient';
import { getEnabledManga } from '@/lib/server/mangas';

export async function generateMetadata({ params }) {
    const { mangaSlug } = await params;
    const manga = await getEnabledManga(mangaSlug);
    if (!manga) return {};

    return {
        title: `Bibliothèque ${manga.titre}`,
        description: `Parcourez les tomes, chapitres et pages indexés de ${manga.titre} sur le Projet Poneglyph.`,
        alternates: { canonical: `/${manga.slug}/dashboard` },
        openGraph: {
            title: `Bibliothèque ${manga.titre}`,
            description: `Tous les tomes indexés de ${manga.titre} sur le Projet Poneglyph.`,
            type: 'website',
        },
    };
}

export default function Page() {
    return <DashboardClient />;
}
