import React, { useState } from 'react';
import {
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Loader2, MessageSquare } from "lucide-react";

const ModerationCommentModal = ({ isOpen, onClose, onSubmit, title, description, placeholder }) => {
    const [comment, setComment] = useState('');
    const [isSubmitting, setIsSubmitting] = useState(false);

    const [error, setError] = useState('');

    const close = () => {
        setComment('');
        setError('');
        onClose();
    };
    // Only « Annuler » may throw away a written reason.
    const keepDraft = (event) => { if (comment.trim()) event.preventDefault(); };

    const handleSubmit = async () => {
        setIsSubmitting(true);
        setError('');
        try {
            await onSubmit(comment.trim());
            close();
        } catch (failure) {
            console.error("Erreur lors de la soumission du commentaire:", failure);
            setError(failure?.response?.data?.error || 'Le refus n’a pas pu être enregistré. Votre commentaire est conservé.');
        } finally {
            setIsSubmitting(false);
        }
    };

    return (
        <Dialog open={isOpen} onOpenChange={(open) => !open && !isSubmitting && close()}>
            <DialogContent className="sm:max-w-md" onEscapeKeyDown={keepDraft} onInteractOutside={keepDraft}>
                <DialogHeader>
                    <DialogTitle className="flex items-center gap-2">
                        <MessageSquare className="h-5 w-5 text-red-500" />
                        {title || "Motif du refus"}
                    </DialogTitle>
                </DialogHeader>
                <div className="space-y-4 py-4">
                    {description && (
                        <p className="text-sm text-slate-500">
                            {description}
                        </p>
                    )}
                    <div className="space-y-2">
                        <Label htmlFor="moderation-comment">Votre commentaire</Label>
                        <Textarea
                            id="moderation-comment"
                            placeholder={placeholder || "Expliquez ici ce qui ne va pas (ex: erreur de traduction, bulle mal placée...)"}
                            value={comment}
                            onChange={(e) => setComment(e.target.value)}
                            className="min-h-[120px] resize-none"
                            autoFocus
                        />
                        {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
                    </div>
                </div>
                <DialogFooter>
                    <Button
                        variant="ghost"
                        onClick={close}
                        disabled={isSubmitting}
                    >
                        Annuler
                    </Button>
                    <Button
                        variant="destructive"
                        onClick={handleSubmit}
                        disabled={isSubmitting || !comment.trim()}
                        className="min-w-[100px]"
                    >
                        {isSubmitting ? (
                            <Loader2 className="h-4 w-4 animate-spin" />
                        ) : (
                            "Confirmer le refus"
                        )}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
};

export default ModerationCommentModal;
