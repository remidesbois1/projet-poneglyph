"use client";
import React, { useEffect } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { AUTH_STATUS, GuestScope, useAuth } from '@/context/AuthContext';

const READER_PATH = /^\/[^/]+\/annotate\/[^/]+\/?$/;

export default function AuthenticatedGate({ children }) {
    const { authStatus, hadSession, loading, error, retry } = useAuth();
    const pathname = usePathname();
    const router = useRouter();
    // The blurred reader is the only route open without an account.
    const isReader = READER_PATH.test(pathname ?? '');
    const isGuest = isReader && authStatus === AUTH_STATUS.GUEST;
    // Someone whose session ended is a member: they go through the login page even for the reader.
    const isNewVisitor = isReader && authStatus === AUTH_STATUS.UNAUTHENTICATED && !hadSession;
    const needsLogin = !isGuest && !isNewVisitor
        && (authStatus === AUTH_STATUS.UNAUTHENTICATED || authStatus === AUTH_STATUS.GUEST);

    useEffect(() => {
        if (needsLogin) {
            const currentUrl = encodeURIComponent(window.location.pathname + window.location.search);
            router.push(`/login?next=${currentUrl}`);
        }
    }, [needsLogin, router]);

    if (loading) {
        return (
            <div role="status" className="flex items-center justify-center min-h-[60vh]">
                <div className="flex flex-col items-center gap-4">
                    <div className="h-8 w-8 animate-spin border-4 border-slate-200 border-t-primary rounded-full"></div>
                    <p className="text-slate-400 text-sm font-medium">Chargement…</p>
                </div>
            </div>
        );
    }

    if (authStatus === AUTH_STATUS.ERROR) {
        return (
            <div className="flex min-h-[60vh] items-center justify-center px-4" role="alert">
                <div className="max-w-md rounded-2xl border border-red-400/25 bg-red-950/20 p-6 text-center">
                    <h2 className="text-lg font-bold text-white">Connexion indisponible</h2>
                    <p className="mt-2 text-sm text-slate-300">
                        {error?.message || 'Impossible de vérifier votre session.'}
                    </p>
                    <button
                        type="button"
                        onClick={() => void retry()}
                        className="mt-5 rounded-lg bg-white px-4 py-2 text-sm font-semibold text-slate-950 transition hover:bg-slate-200"
                    >
                        Réessayer
                    </button>
                </div>
            </div>
        );
    }

    if (isNewVisitor) return <GuestScope>{children}</GuestScope>;

    return isGuest || authStatus === AUTH_STATUS.AUTHENTICATED ? children : null;
}
