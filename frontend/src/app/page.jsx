import LandingPageClient from "@/components/LandingPageClient";
import { listMangasForPrerender } from "@/lib/server/mangas";
import { SITE_DESCRIPTION } from "@/lib/site";

// Next.js only accepts a literal here; same value as CATALOG_REVALIDATE_SECONDS.
export const revalidate = 300;

export const metadata = {
    title: {
        absolute: "Projet Poneglyph | Recherche de scènes de manga"
    },
    alternates: {
        canonical: '/',
    },
};

const STRUCTURED_DATA = JSON.stringify({
    "@context": "https://schema.org",
    "@type": "SoftwareApplication",
    "name": "Projet Poneglyph",
    "description": SITE_DESCRIPTION,
    "applicationCategory": "MultimediaApplication",
    "offers": {
        "@type": "Offer",
        "price": "0",
        "priceCurrency": "EUR"
    }
});

export default async function LandingPage() {
    const mangas = await listMangasForPrerender();

    return (
        <div className="poneglyph-app flex min-h-screen flex-col font-sans text-slate-100">
            <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: STRUCTURED_DATA }} />
            <LandingPageClient mangas={mangas ?? []} catalogUnavailable={mangas === null} />
        </div>
    );
}
