import { listMangasForPrerender } from '@/lib/server/mangas';
import AccountClient from './AccountClient';

// Next.js only accepts a literal here; same value as CATALOG_REVALIDATE_SECONDS.
export const revalidate = 300;

export const metadata = {
    title: 'Mon compte',
    description: 'Vos informations, l’export de vos données et la suppression de votre compte.',
    robots: { index: false },
};

export default async function AccountPage() {
    const mangas = await listMangasForPrerender() ?? [];
    return <AccountClient mangas={mangas.map(({ slug, titre }) => ({ slug, titre }))} />;
}
