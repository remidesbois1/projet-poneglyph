"use client";
import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Download, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { AUTH_STATUS, ROLE_STATUS, useAuth } from '@/context/AuthContext';
import { DELETION_CONFIRMATION, deleteAccount, exportAccount, getUsername } from '@/lib/accountApi';
import AuthCard from '@/components/AuthCard';
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

const ROLE_LABELS = { Admin: 'Administrateur', Modo: 'Modérateur', User: 'Contributeur' };
const UNREADABLE = 'Indisponible';
const EXPORT_FAILED = 'L’export a échoué. Vérifiez votre connexion, puis réessayez.';
const DELETION_UNKNOWN = 'Le serveur n’a pas répondu. Rechargez la page pour vérifier si votre compte existe encore.';

// The API and the session manager already answer in French.
function getErrorText(error, fallback) {
    if (typeof error.response?.data?.error === 'string') return error.response.data.error;
    return error.code?.startsWith('SUPABASE_') ? error.message : fallback;
}

function downloadJson(data, filename) {
    const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.click();
    URL.revokeObjectURL(url);
}

function Section({ title, children }) {
    return (
        <section className="mt-6 space-y-3 border-t border-white/10 pt-6 text-sm leading-relaxed text-slate-300">
            <h2 className="text-base font-bold text-white">{title}</h2>
            {children}
        </section>
    );
}

function ErrorText({ children }) {
    return children && <p role="alert" className="text-sm font-medium text-red-300">{children}</p>;
}

function Identity({ user, role, roleStatus }) {
    const [username, setUsername] = useState('…');
    useEffect(() => {
        let active = true;
        const show = (name) => { if (active) setUsername(name ?? UNREADABLE); };
        getUsername(user.id).then(show, () => show(null));
        return () => { active = false; };
    }, [user.id]);

    return (
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm [&_dd]:min-w-0 [&_dd]:break-words [&_dd]:text-slate-100 [&_dt]:text-slate-400">
            <dt>Nom d’utilisateur</dt><dd>{username}</dd>
            <dt>Adresse e-mail</dt><dd>{user.email}</dd>
            <dt>Rôle</dt><dd>{ROLE_LABELS[role] ?? (roleStatus === ROLE_STATUS.ERROR ? UNREADABLE : '…')}</dd>
        </dl>
    );
}

function ExportSection() {
    const [exporting, setExporting] = useState(false);
    const [error, setError] = useState(null);

    const exportData = async () => {
        setExporting(true);
        setError(null);
        try {
            downloadJson(await exportAccount(), 'poneglyph-mes-donnees.json');
        } catch (failure) {
            setError(getErrorText(failure, EXPORT_FAILED));
        } finally {
            setExporting(false);
        }
    };

    return (
        <Section title="Mes données">
            <p>Le fichier JSON contient votre profil, vos bulles et l’historique de vos actions.</p>
            <ErrorText>{error}</ErrorText>
            <Button type="button" onClick={exportData} disabled={exporting} className="poneglyph-blue-button w-full hover:bg-[#2f73dc]">
                <Download aria-hidden="true" />
                {exporting ? 'Export en cours…' : 'Exporter mes données'}
            </Button>
        </Section>
    );
}

function DeletionForm({ email, onCancel, onDeleted }) {
    const [confirmation, setConfirmation] = useState('');
    const [password, setPassword] = useState('');
    const [deleting, setDeleting] = useState(false);
    const [error, setError] = useState(null);

    const submit = async (event) => {
        event.preventDefault();
        setDeleting(true);
        setError(null);
        try {
            await deleteAccount({ confirmation, password });
        } catch (failure) {
            setError(getErrorText(failure, DELETION_UNKNOWN));
            setDeleting(false);
            return;
        }
        await onDeleted();
    };

    return (
        <form onSubmit={submit} className="space-y-4">
            {/* Lets password managers fill in the password of the right account. */}
            <input type="email" autoComplete="username" value={email} readOnly hidden />
            <div className="space-y-2">
                <Label htmlFor="deletion-confirmation" className="text-slate-200">Écrivez {DELETION_CONFIRMATION} pour confirmer</Label>
                <Input id="deletion-confirmation" autoFocus autoComplete="off" required value={confirmation} onChange={(event) => setConfirmation(event.target.value)} className="poneglyph-input" />
            </div>
            <div className="space-y-2">
                <Label htmlFor="deletion-password" className="text-slate-200">Mot de passe</Label>
                <Input id="deletion-password" type="password" autoComplete="current-password" required value={password} onChange={(event) => setPassword(event.target.value)} className="poneglyph-input" />
            </div>
            <ErrorText>{error}</ErrorText>
            <div className="flex flex-col gap-2 sm:flex-row-reverse">
                <Button type="submit" variant="destructive" disabled={deleting || confirmation !== DELETION_CONFIRMATION || !password} className="flex-1">
                    {deleting ? 'Suppression en cours…' : 'Supprimer définitivement'}
                </Button>
                <Button type="button" variant="ghost" disabled={deleting} onClick={onCancel} className="flex-1 text-slate-300 hover:bg-white/10 hover:text-white">Annuler</Button>
            </div>
        </form>
    );
}

function DeletionSection({ email, onDeleted }) {
    const [open, setOpen] = useState(false);

    return (
        <Section title="Supprimer mon compte">
            <p>Votre profil, votre adresse e-mail et votre accès sont effacés. Cette action est irréversible.</p>
            <p>Vos contributions restent dans l’index, de façon anonyme, sous le nom « Compte supprimé ». Pour en garder une copie, exportez d’abord vos données.</p>
            {open
                ? <DeletionForm email={email} onCancel={() => setOpen(false)} onDeleted={onDeleted} />
                : (
                    <Button type="button" variant="outline" onClick={() => setOpen(true)} className="w-full border-red-300/30 bg-red-400/10 text-red-200 hover:bg-red-400/20 hover:text-red-100">
                        <Trash2 aria-hidden="true" />
                        Supprimer mon compte
                    </Button>
                )}
        </Section>
    );
}

export default function AccountClient({ mangas }) {
    const { user, role, roleStatus, authStatus, error, retry, signOut } = useAuth();
    const router = useRouter();
    const [deleted, setDeleted] = useState(false);
    const needsLogin = !deleted && (authStatus === AUTH_STATUS.UNAUTHENTICATED || authStatus === AUTH_STATUS.GUEST);

    useEffect(() => {
        if (needsLogin) router.replace('/login?next=/mon-compte');
    }, [needsLogin, router]);

    const leave = async () => {
        // Set before the session ends, which would otherwise send the visitor to the login page.
        setDeleted(true);
        try {
            // Also erases the AI keys stored in this browser.
            await signOut();
        } finally {
            toast.success('Votre compte est supprimé.');
            router.replace('/');
        }
    };

    if (authStatus === AUTH_STATUS.ERROR) {
        return (
            <AuthCard title="Mon compte" description="Connexion indisponible">
                <div className="space-y-4 text-center">
                    <ErrorText>{error?.message}</ErrorText>
                    <Button type="button" onClick={() => void retry()} className="poneglyph-blue-button hover:bg-[#2f73dc]">Réessayer</Button>
                </div>
            </AuthCard>
        );
    }

    if (deleted || authStatus !== AUTH_STATUS.AUTHENTICATED) {
        return (
            <AuthCard title="Mon compte" description="Vos informations et vos données">
                <p role="status" className="text-center text-sm text-slate-300">{deleted ? 'Votre compte est supprimé.' : 'Chargement…'}</p>
            </AuthCard>
        );
    }

    return (
        <AuthCard title="Mon compte" description="Vos informations et vos données">
            <Identity user={user} role={role} roleStatus={roleStatus} />
            {mangas.length > 0 && (
                <Section title="Mes soumissions">
                    <ul className="space-y-2">
                        {mangas.map(({ slug, titre }) => (
                            <li key={slug}>
                                <Link href={`/${slug}/my-submissions`} prefetch={false} className="text-[#8dbbff] underline underline-offset-4 hover:text-white">{titre}</Link>
                            </li>
                        ))}
                    </ul>
                </Section>
            )}
            <ExportSection />
            <DeletionSection email={user.email} onDeleted={leave} />
        </AuthCard>
    );
}
