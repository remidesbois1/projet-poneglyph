import SandboxClient from './SandboxClient';
import { TauriLocalOcrProvider } from '@/context/TauriLocalOcrContext';

export const metadata = {
    title: 'Sandbox d’annotation',
    description: 'Testez la détection des bulles et la lecture du texte dans votre navigateur, sans compte.',
    alternates: { canonical: '/sandbox' },
};

export default function SandboxPage() {
    return (
        <TauriLocalOcrProvider>
            <SandboxClient />
        </TauriLocalOcrProvider>
    );
}
