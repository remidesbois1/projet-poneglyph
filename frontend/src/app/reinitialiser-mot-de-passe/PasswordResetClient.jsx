"use client";
import React, { useState, useSyncExternalStore } from 'react';
import Link from 'next/link';
import { toast } from 'sonner';
import { useRouter } from 'next/navigation';
import { supabase } from '@/lib/supabaseClient';
import { useAuth } from '@/context/AuthContext';
import AuthCard from '@/components/AuthCard';
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";

const MIN_PASSWORD_LENGTH = 8;
const TRY_AGAIN = 'Le service est momentanément indisponible. Réessayez dans quelques instants.';

const noSubscription = () => () => {};
// Supabase reports an expired or already used link in the hash of the address.
const hasLinkError = () => /[#&]error(_code)?=/.test(window.location.hash);

function getUpdateError(error) {
    if (error.code === 'same_password') return 'Choisissez un mot de passe différent de l’ancien.';
    if (error.code === 'weak_password') return 'Ce mot de passe est trop faible. Choisissez-en un plus long ou plus varié.';
    if (error.status === 401 || error.status === 403) return 'Votre lien a expiré. Demandez-en un nouveau.';
    return TRY_AGAIN;
}

function RequestLinkForm() {
    const linkFailed = useSyncExternalStore(noSubscription, hasLinkError, () => false);
    const [email, setEmail] = useState('');
    const [state, setState] = useState({ status: 'idle', error: null });

    const requestLink = async (event) => {
        event.preventDefault();
        setState({ status: 'sending', error: null });
        const { error } = await supabase.auth.resetPasswordForEmail(email.trim(), {
            redirectTo: `${window.location.origin}/reinitialiser-mot-de-passe`,
        });
        if (!error) setState({ status: 'sent', error: null });
        else setState({ status: 'idle', error: error.status === 429 ? 'Trop de demandes. Patientez quelques minutes avant de réessayer.' : TRY_AGAIN });
    };

    if (state.status === 'sent') {
        return (
            <p role="status" className="text-center text-sm leading-relaxed text-slate-200">
                Si un compte existe pour <strong className="break-all">{email.trim()}</strong>, un e-mail vient d’être envoyé. Ouvrez le lien qu’il contient pour choisir un nouveau mot de passe. Pensez à vérifier les courriers indésirables.
            </p>
        );
    }

    return (
        <form onSubmit={requestLink} className="space-y-4">
            {linkFailed && !state.error && (
                <p role="alert" className="text-center text-sm font-medium text-amber-200">Ce lien a expiré ou a déjà servi. Demandez-en un nouveau.</p>
            )}
            <div className="space-y-2">
                <Label htmlFor="email" className="text-slate-200">Adresse e-mail du compte</Label>
                <Input id="email" type="email" autoComplete="username" required value={email} onChange={(event) => setEmail(event.target.value)} className="poneglyph-input" />
            </div>
            {state.error && <p role="alert" className="text-center text-sm font-medium text-red-300">{state.error}</p>}
            <Button type="submit" disabled={state.status === 'sending'} className="poneglyph-blue-button w-full hover:bg-[#2f73dc]">
                {state.status === 'sending' ? 'Envoi en cours…' : 'Recevoir le lien'}
            </Button>
        </form>
    );
}

function NewPasswordForm({ email }) {
    const router = useRouter();
    const [password, setPassword] = useState('');
    const [confirmation, setConfirmation] = useState('');
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState(null);

    const savePassword = async (event) => {
        event.preventDefault();
        if (password.length < MIN_PASSWORD_LENGTH) {
            setError(`Le mot de passe doit contenir au moins ${MIN_PASSWORD_LENGTH} caractères.`);
            return;
        }
        if (password !== confirmation) {
            setError('Les deux mots de passe sont différents.');
            return;
        }
        setSaving(true);
        setError(null);
        const { error: updateError } = await supabase.auth.updateUser({ password });
        setSaving(false);
        if (updateError) {
            setError(getUpdateError(updateError));
            return;
        }
        toast.success('Mot de passe modifié.');
        router.push('/');
    };

    return (
        <form onSubmit={savePassword} className="space-y-4">
            {/* Lets password managers attach the new password to the right account. */}
            <input type="email" autoComplete="username" value={email} readOnly hidden />
            <div className="space-y-2">
                <Label htmlFor="new-password" className="text-slate-200">Nouveau mot de passe</Label>
                <Input id="new-password" type="password" autoComplete="new-password" required aria-describedby="password-help" value={password} onChange={(event) => setPassword(event.target.value)} className="poneglyph-input" />
                <p id="password-help" className="text-xs text-slate-400">{MIN_PASSWORD_LENGTH} caractères au minimum.</p>
            </div>
            <div className="space-y-2">
                <Label htmlFor="confirm-password" className="text-slate-200">Confirmez le mot de passe</Label>
                <Input id="confirm-password" type="password" autoComplete="new-password" required value={confirmation} onChange={(event) => setConfirmation(event.target.value)} className="poneglyph-input" />
            </div>
            {error && <p role="alert" className="text-center text-sm font-medium text-red-300">{error}</p>}
            <Button type="submit" disabled={saving} className="poneglyph-blue-button w-full hover:bg-[#2f73dc]">
                {saving ? 'Enregistrement…' : 'Enregistrer le mot de passe'}
            </Button>
        </form>
    );
}

/** The link in the e-mail opens a session, so a signed-in visitor chooses a password and anyone else asks for the link. */
export default function PasswordResetClient() {
    const { user, loading } = useAuth();

    return (
        <AuthCard
            title={user ? 'Nouveau mot de passe' : 'Mot de passe oublié'}
            description={user ? `Compte ${user.email}` : 'Recevez un lien par e-mail pour en choisir un nouveau.'}
        >
            {loading
                ? <p role="status" className="text-center text-sm text-slate-300">Vérification du lien…</p>
                : user ? <NewPasswordForm email={user.email} /> : <RequestLinkForm />}
            <p className="mt-6 text-center text-xs">
                <Link href="/login" prefetch={false} className="text-[#8dbbff] underline underline-offset-4 hover:text-white">Retour à la connexion</Link>
            </p>
        </AuthCard>
    );
}
