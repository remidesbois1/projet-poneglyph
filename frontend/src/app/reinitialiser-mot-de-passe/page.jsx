import PasswordResetClient from './PasswordResetClient';

export const metadata = {
    title: 'Réinitialiser le mot de passe',
    description: 'Recevez un lien par e-mail pour choisir un nouveau mot de passe.',
    robots: { index: false },
};

export default function PasswordResetPage() {
    return <PasswordResetClient />;
}
