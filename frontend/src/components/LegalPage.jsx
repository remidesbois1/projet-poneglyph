import Image from 'next/image';
import Link from 'next/link';
import { ArrowLeft } from 'lucide-react';
import LegalLinks from '@/components/LegalLinks';

export function LegalSection({ title, children }) {
    return (
        <section className="mt-10 space-y-4 text-sm leading-7 text-slate-300 sm:text-[15px] [&_a]:text-[#8dbbff] [&_a]:underline [&_a]:underline-offset-4 [&_li]:pl-1 [&_strong]:font-semibold [&_strong]:text-slate-100 [&_ul]:list-disc [&_ul]:space-y-2 [&_ul]:pl-5">
            <h2 className="text-xl font-bold tracking-tight text-white">{title}</h2>
            {children}
        </section>
    );
}

export default function LegalPage({ title, updatedAt, children }) {
    return (
        <div className="poneglyph-app min-h-screen">
            <header className="mx-auto flex max-w-3xl items-center justify-between gap-4 px-5 py-6">
                <Link href="/" className="flex items-center gap-3 font-semibold text-white">
                    <Image src="/favicon-96x96.png" alt="" width={32} height={32} className="rounded-md" />
                    Projet Poneglyph
                </Link>
                <Link href="/" className="inline-flex min-h-11 items-center gap-2 text-sm text-slate-300 transition hover:text-white">
                    <ArrowLeft size={16} aria-hidden="true" /> Accueil
                </Link>
            </header>
            <main className="mx-auto max-w-3xl px-5 pb-16 pt-6">
                <h1 className="poneglyph-title text-3xl font-black sm:text-4xl">{title}</h1>
                <p className="mt-3 text-xs text-slate-400">Dernière mise à jour : {updatedAt}</p>
                {children}
            </main>
            <footer className="mx-auto max-w-3xl border-t border-white/10 px-5 py-6 text-xs text-slate-400">
                <LegalLinks />
            </footer>
        </div>
    );
}
