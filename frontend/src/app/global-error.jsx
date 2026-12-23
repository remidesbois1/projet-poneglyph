"use client";

import "./globals.css";
import SystemMessage from "@/components/SystemMessage";

/** Replaces the root layout, so it brings its own document. */
export default function GlobalError({ error }) {
    return (
        <html lang="fr">
            <body className="antialiased">
                <SystemMessage role="alert" title="Le site a rencontré un problème" reference={error?.digest} onRetry={() => window.location.reload()}>
                    Une erreur inattendue empêche l’affichage du site. Rechargez la page ou revenez dans quelques instants.
                </SystemMessage>
            </body>
        </html>
    );
}
