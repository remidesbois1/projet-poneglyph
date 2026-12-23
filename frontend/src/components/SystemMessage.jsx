import Image from "next/image";
import Link from "next/link";

/** Full-screen message shared by the 404 and the unexpected-error pages. */
export default function SystemMessage({ title, children, reference, onRetry, role }) {
    return (
        <main role={role} className="poneglyph-app flex min-h-screen flex-col items-center justify-center px-4 py-16 text-center">
            <Image src="/favicon-96x96.png" alt="" width={52} height={52} className="rounded-lg" />
            <h1 className="poneglyph-title mt-6 text-3xl font-black sm:text-4xl">{title}</h1>
            <p className="poneglyph-muted mt-4 max-w-md text-sm leading-relaxed sm:text-base">{children}</p>
            {reference && <p className="mt-3 text-xs text-slate-400">Référence : {reference}</p>}
            <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
                {onRetry && (
                    <button type="button" onClick={onRetry} className="poneglyph-blue-button inline-flex h-11 cursor-pointer items-center rounded-lg px-5 text-sm font-semibold">
                        Réessayer
                    </button>
                )}
                <Link href="/" className="inline-flex h-11 items-center rounded-lg border border-white/16 bg-white/5 px-5 text-sm font-semibold text-slate-200 transition hover:bg-white/10 hover:text-white">
                    Retour à l’accueil
                </Link>
            </div>
        </main>
    );
}
