import { Suspense } from 'react';
import LoginClient from './LoginClient';

export const metadata = {
    title: 'Connexion',
    description: 'Accès des membres de l’équipe du Projet Poneglyph.',
    robots: { index: false },
};

export default function LoginPage() {
    return (
        <Suspense
            fallback={(
                <div className="poneglyph-app flex min-h-screen items-center justify-center">
                    <div className="h-8 w-8 animate-spin rounded-full border-4 border-slate-700 border-t-white" />
                </div>
            )}
        >
            <LoginClient />
        </Suspense>
    );
}
