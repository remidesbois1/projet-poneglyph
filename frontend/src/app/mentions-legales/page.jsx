import Link from 'next/link';
import LegalPage, { LegalSection } from '@/components/LegalPage';
import { GITHUB_ISSUES_URL, GITHUB_URL } from '@/lib/site';

export const metadata = {
    title: 'Mentions légales',
    description: 'Éditeur, hébergeur et propriété intellectuelle du Projet Poneglyph.',
    alternates: { canonical: '/mentions-legales' },
};

export default function LegalNoticePage() {
    return (
        <LegalPage title="Mentions légales" updatedAt="23 décembre 2026">
            <LegalSection title="Éditeur du site">
                <p>Le site poneglyph.fr est édité par Rémi Desbois, à titre personnel et sans but commercial. Il est aussi le responsable de la publication.</p>
                <p>Contact : par le dépôt du projet, <a href={GITHUB_URL} target="_blank" rel="noopener noreferrer">github.com/remidesbois1/projet-poneglyph</a>.</p>
            </LegalSection>

            <LegalSection title="Hébergement">
                <p>Le site et son API sont hébergés sur un serveur de Contabo GmbH, Welfenstraße 22, 81541 München, Allemagne. Téléphone : +49 89 356471771. Site : <a href="https://contabo.com" target="_blank" rel="noopener noreferrer">contabo.com</a>.</p>
                <p>Les images sont stockées chez Cloudflare (service R2), qui achemine aussi le trafic du site. La base de données et les comptes sont gérés par Supabase.</p>
            </LegalSection>

            <LegalSection title="Œuvres et droits d’auteur">
                <p>Projet Poneglyph est un moteur de recherche dans des mangas. C’est une démonstration technique et de recherche, sans lien avec les auteurs ni les éditeurs des œuvres indexées. Les œuvres, leurs personnages et leurs images appartiennent à leurs ayants droit.</p>
                <p>Le site n’est pas un lieu de lecture : sans compte, les pages sont montrées floutées, hors des bulles déjà transcrites.</p>
                <p>Ayant droit ? Vous pouvez demander le retrait d’un contenu en ouvrant une demande sur <a href={GITHUB_ISSUES_URL} target="_blank" rel="noopener noreferrer">GitHub</a>. Indiquez l’œuvre et l’adresse des pages concernées.</p>
            </LegalSection>

            <LegalSection title="Code et modèles">
                <p>Le code source du site est publié sous <a href={`${GITHUB_URL}/blob/master/LICENSE`} target="_blank" rel="noopener noreferrer">licence MIT</a>. Cette licence ne couvre ni les œuvres indexées, ni les modèles d’intelligence artificielle, qui ont leurs propres conditions. Elles sont détaillées dans les <a href={`${GITHUB_URL}/blob/master/THIRD_PARTY_NOTICES.md`} target="_blank" rel="noopener noreferrer">notices tierces</a>.</p>
            </LegalSection>

            <LegalSection title="Données personnelles">
                <p>Les données traitées par le site, leurs destinataires et vos droits sont décrits dans la page <Link href="/confidentialite">Confidentialité</Link>.</p>
            </LegalSection>
        </LegalPage>
    );
}
