import { notFound } from 'next/navigation';
import { getEnabledManga } from '@/lib/server/mangas';
import MangaShell from './MangaShell';

export default async function MangaLayout({ children, params }) {
    const { mangaSlug } = await params;
    const manga = await getEnabledManga(mangaSlug);
    if (!manga) notFound();

    return <MangaShell manga={manga}>{children}</MangaShell>;
}
