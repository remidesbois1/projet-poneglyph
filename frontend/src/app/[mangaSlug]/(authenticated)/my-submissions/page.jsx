import { getEnabledManga } from '@/lib/server/mangas';
import MySubmissions from './MySubmissions';

export async function generateMetadata({ params }) {
    const manga = await getEnabledManga((await params).mangaSlug);
    return { title: manga ? `Mes soumissions - ${manga.titre}` : 'Mes soumissions' };
}

export default function Page() {
    return <MySubmissions />;
}
