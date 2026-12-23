"use client";

import { useState } from 'react';
import { Loader2, Pencil, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { deleteCatalogItem, updateCatalogItem } from '@/lib/adminApi';

const NAMES = { tome: 'tome', chapter: 'chapitre' };
const capitalize = (text) => text.charAt(0).toUpperCase() + text.slice(1);

function errorMessage(error, fallback) {
    return error?.response?.data?.error || fallback;
}

function EditDialog({ kind, item, onClose, onChanged }) {
    const [numero, setNumero] = useState(String(item.numero));
    const [titre, setTitre] = useState(item.titre || '');
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');
    const changes = {};
    if (Number(numero) !== item.numero) changes.numero = Number(numero);
    if (titre.trim() !== (item.titre || '')) changes.titre = titre.trim();
    const valid = Number.isInteger(Number(numero)) && Number(numero) >= 1 && titre.trim();

    const save = async (event) => {
        event.preventDefault();
        setSaving(true);
        setError('');
        try {
            await updateCatalogItem(kind, item.id, changes);
            toast.success(`${capitalize(NAMES[kind])} modifié.`);
            onClose();
            onChanged();
        } catch (failure) {
            setError(errorMessage(failure, 'La modification n’a pas été enregistrée.'));
            setSaving(false);
        }
    };

    return (
        <Dialog open onOpenChange={(open) => !open && !saving && onClose()}>
            <DialogContent className="sm:max-w-md">
                <form onSubmit={save} className="space-y-4">
                    <DialogHeader>
                        <DialogTitle>Modifier le {NAMES[kind]} {item.numero}</DialogTitle>
                        <DialogDescription>Les pages et leurs bulles ne changent pas.</DialogDescription>
                    </DialogHeader>
                    <div className="space-y-1.5">
                        <Label htmlFor="catalog-numero">Numéro</Label>
                        <Input id="catalog-numero" type="number" min="1" value={numero} onChange={(event) => setNumero(event.target.value)} disabled={saving} />
                    </div>
                    <div className="space-y-1.5">
                        <Label htmlFor="catalog-titre">Titre</Label>
                        <Input id="catalog-titre" value={titre} onChange={(event) => setTitre(event.target.value)} disabled={saving} />
                    </div>
                    {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
                    <DialogFooter>
                        <Button type="button" variant="ghost" onClick={onClose} disabled={saving}>Annuler</Button>
                        <Button type="submit" disabled={saving || !valid || !Object.keys(changes).length}>
                            {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />} Enregistrer
                        </Button>
                    </DialogFooter>
                </form>
            </DialogContent>
        </Dialog>
    );
}

function DeleteDialog({ kind, item, pageCount, onClose, onDeleted }) {
    const [deleting, setDeleting] = useState(false);
    const [error, setError] = useState('');
    const [validatedBubbles, setValidatedBubbles] = useState(null);
    const [typed, setTyped] = useState('');
    const phrase = `supprimer ${NAMES[kind]} ${item.numero}`;
    const needsPhrase = validatedBubbles !== null;

    const remove = async (event) => {
        event.preventDefault();
        setDeleting(true);
        setError('');
        try {
            const { data } = await deleteCatalogItem(kind, item.id, { force: needsPhrase });
            toast.success(`${capitalize(NAMES[kind])} ${item.numero} supprimé.`, {
                description: `${data.deletedPages} page(s) et ${data.deletedBubbles} bulle(s) supprimées.`,
            });
            onClose();
            onDeleted();
        } catch (failure) {
            const details = failure?.response?.data;
            if (details?.code === 'HAS_VALIDATED_BUBBLES') setValidatedBubbles(details.validatedBubbles);
            else setError(errorMessage(failure, 'La suppression a échoué. Actualisez la liste avant de réessayer.'));
            setDeleting(false);
        }
    };

    return (
        <Dialog open onOpenChange={(open) => !open && !deleting && onClose()}>
            <DialogContent className="sm:max-w-md">
                <form onSubmit={remove} className="space-y-4">
                    <DialogHeader>
                        <DialogTitle>Supprimer le {NAMES[kind]} {item.numero} ?</DialogTitle>
                        <DialogDescription>
                            {pageCount} page(s) et toutes leurs bulles seront supprimées. Cette action est définitive.
                        </DialogDescription>
                    </DialogHeader>
                    {needsPhrase && (
                        <div className="space-y-2">
                            <p role="alert" className="text-sm text-amber-200">
                                Rien n’a encore été supprimé. Ce {NAMES[kind]} contient {validatedBubbles} bulle(s) déjà validée(s), qui disparaîtront de la recherche.
                            </p>
                            <Label htmlFor="catalog-confirmation">Pour confirmer, écrivez « {phrase} »</Label>
                            <Input id="catalog-confirmation" value={typed} onChange={(event) => setTyped(event.target.value)} autoComplete="off" disabled={deleting} />
                        </div>
                    )}
                    {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
                    <DialogFooter>
                        <Button type="button" variant="ghost" onClick={onClose} disabled={deleting}>Annuler</Button>
                        <Button type="submit" variant="destructive" disabled={deleting || (needsPhrase && typed.trim().toLowerCase() !== phrase)}>
                            {deleting && <Loader2 className="mr-2 h-4 w-4 animate-spin" />} Supprimer définitivement
                        </Button>
                    </DialogFooter>
                </form>
            </DialogContent>
        </Dialog>
    );
}

/** Rename, renumber or delete a tome or a chapter. */
export default function AdminCatalogActions({ kind, item, pageCount, onChanged, onDeleted }) {
    const [dialog, setDialog] = useState(null);
    const close = () => setDialog(null);
    return (
        <span className="flex shrink-0 gap-1">
            <Button type="button" variant="ghost" size="icon" className="h-7 w-7 text-slate-300" aria-label={`Modifier le ${NAMES[kind]} ${item.numero}`} onClick={() => setDialog('edit')}>
                <Pencil className="h-3.5 w-3.5" />
            </Button>
            <Button type="button" variant="ghost" size="icon" className="h-7 w-7 text-slate-300 hover:text-red-300" aria-label={`Supprimer le ${NAMES[kind]} ${item.numero}`} onClick={() => setDialog('delete')}>
                <Trash2 className="h-3.5 w-3.5" />
            </Button>
            {dialog === 'edit' && <EditDialog kind={kind} item={item} onClose={close} onChanged={onChanged} />}
            {dialog === 'delete' && <DeleteDialog kind={kind} item={item} pageCount={pageCount} onClose={close} onDeleted={onDeleted} />}
        </span>
    );
}
