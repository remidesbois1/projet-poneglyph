"use client";
import React, { useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { supabase } from '@/lib/supabaseClient';
import { useAuth } from '@/context/AuthContext';
import { getSafeNextPath } from '@/lib/safeNextPath';
import { GITHUB_ISSUES_URL } from '@/lib/site';
import AuthCard from '@/components/AuthCard';
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";

const MEMBER_PATH = /^\/([^/]+)\/(?:admin|moderation|my-submissions)(?=[/?#]|$)/;

// A guest sent to a members' page would come straight back here.
const getGuestPath = (path) => {
    const slug = path.match(MEMBER_PATH)?.[1];
    return slug ? `/${slug}/dashboard` : path;
};

const UNREACHABLE = 'Le serveur est injoignable. Vérifiez votre connexion, puis réessayez.';
const UNAVAILABLE = 'La connexion est momentanément indisponible. Réessayez dans quelques instants.';

// The API may forward the raw English message of Supabase, so the status decides the text.
function getLoginError(status, message) {
    if (/not confirmed/i.test(message ?? '')) return 'Votre adresse e-mail n’est pas encore confirmée. Ouvrez le lien reçu par e-mail.';
    if (status === 400 || status === 401) return 'E-mail ou mot de passe incorrect.';
    if (status === 429) return 'Trop de tentatives. Réessayez dans une minute.';
    return UNAVAILABLE;
}

export default function LoginClient() {
    const router = useRouter();
    const { loginAsGuest } = useAuth();
    const [email, setEmail] = useState('');
    const [password, setPassword] = useState('');
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState(null);
    const searchParams = useSearchParams();
    const nextUrl = getSafeNextPath(searchParams.get('next'));

    const login = async () => {
        const response = await fetch(`${process.env.NEXT_PUBLIC_BACKEND_URL}/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email, password }),
        }).catch(() => null);
        if (!response) return UNREACHABLE;

        const data = await response.json().catch(() => null);
        if (!response.ok) return getLoginError(response.status, data?.error);
        if (!data?.session) return UNAVAILABLE;

        const { error: sessionError } = await supabase.auth.setSession(data.session);
        return sessionError ? UNAVAILABLE : null;
    };

    const handleLogin = async (event) => {
        event.preventDefault();
        setLoading(true);
        setError(null);
        const problem = await login();
        setLoading(false);
        if (problem) setError(problem);
        else router.push(nextUrl);
    };

    const handleGuestLogin = () => {
        loginAsGuest();
        router.push(getGuestPath(nextUrl));
    };

    return (
        <AuthCard title="Connexion" description="Réservée aux membres de l’équipe.">
            <form onSubmit={handleLogin} className="space-y-4">
                <div className="space-y-2">
                    <Label htmlFor="email" className="text-slate-200">Adresse e-mail</Label>
                    <Input
                        id="email"
                        type="email"
                        autoComplete="username"
                        placeholder="exemple@email.com"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        required
                        className="poneglyph-input"
                    />
                </div>
                <div className="space-y-2">
                    <div className="flex items-center justify-between gap-3">
                        <Label htmlFor="password" className="text-slate-200">Mot de passe</Label>
                        <Link href="/reinitialiser-mot-de-passe" prefetch={false} className="text-xs text-[#8dbbff] underline underline-offset-4 hover:text-white">Mot de passe oublié ?</Link>
                    </div>
                    <Input
                        id="password"
                        type="password"
                        autoComplete="current-password"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        required
                        className="poneglyph-input"
                    />
                </div>

                {error && <p role="alert" className="text-center text-sm font-medium text-red-300">{error}</p>}

                <Button type="submit" className="poneglyph-blue-button w-full hover:bg-[#2f73dc]" disabled={loading}>
                    {loading ? 'Connexion en cours…' : 'Se connecter'}
                </Button>
            </form>

            <p className="mt-5 text-center text-xs leading-relaxed text-slate-300">
                Pas de compte ? L’équipe est fermée pour le moment. Un accès peut être demandé sur{' '}
                <a href={GITHUB_ISSUES_URL} target="_blank" rel="noopener noreferrer" className="text-[#8dbbff] underline underline-offset-4 hover:text-white">
                    GitHub<span className="sr-only"> (nouvel onglet)</span>
                </a>.
            </p>

            <div className="mt-6 flex items-center gap-4">
                <Separator className="flex-1" />
                <span className="text-xs uppercase text-slate-400">Ou</span>
                <Separator className="flex-1" />
            </div>

            <Button
                variant="outline"
                className="mt-6 w-full border-white/14 bg-white/8 text-slate-200 hover:bg-white/14 hover:text-white"
                onClick={handleGuestLogin}
            >
                Continuer en tant qu’invité
            </Button>
            <p className="mt-3 text-center text-xs leading-relaxed text-slate-400">
                Sans compte, vous pouvez chercher une scène et consulter les pages en version floutée. Annoter demande un compte.
            </p>
        </AuthCard>
    );
}
