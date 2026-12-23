import Link from 'next/link';
import { cn } from '@/lib/utils';

const LINKS = [
    { href: '/mentions-legales', label: 'Mentions légales' },
    { href: '/confidentialite', label: 'Confidentialité' },
];

export default function LegalLinks({ className }) {
    return (
        <nav aria-label="Informations légales" className={cn('flex flex-wrap gap-x-5 gap-y-1', className)}>
            {LINKS.map(({ href, label }) => (
                <Link key={href} href={href} prefetch={false} className="inline-flex min-h-6 items-center underline decoration-white/25 underline-offset-4 transition-colors hover:text-white">{label}</Link>
            ))}
        </nav>
    );
}
