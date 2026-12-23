import React, { useEffect, useState } from "react";
import Link from "next/link";
import { Check, History, ImageOff, Pencil } from "lucide-react";
import BubbleHistory from "@/components/moderation/BubbleHistory";
import styles from "@/components/moderation/Review.module.css";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Skeleton } from "@/components/ui/skeleton";
import { useAuth } from "@/context/AuthContext";
import { getBubbleCrop } from "@/lib/api";

function BubbleLocation({ page, mangaSlug }) {
  if (!page) return <span className="text-xs">Bulle proposée</span>;
  return (
    <Link
      href={`/${mangaSlug}/annotate/${page.id}`}
      prefetch={false}
      className="text-xs underline-offset-2 hover:underline"
    >
      Tome {page.chapitres?.tomes?.numero ?? "?"} · Chapitre{" "}
      {page.chapitres?.numero ?? "?"} · Page {page.numero_page}
    </Link>
  );
}

const BubbleReviewItem = ({
  bubble,
  mangaSlug,
  onAction,
  onEdit,
  disabled,
}) => {
  const { session } = useAuth();
  const userId = session?.user?.id;
  const [crop, setCrop] = useState({ loading: true, url: null });
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!userId) return undefined;
    let active = true;
    let url;
    getBubbleCrop(bubble.id)
      .then(({ data }) => {
        if (!active) return;
        url = URL.createObjectURL(data);
        setCrop({ loading: false, url });
      })
      .catch((error) => {
        console.error("Erreur image crop", error);
        if (active) setCrop({ loading: false, url: null });
      });
    return () => {
      active = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [bubble.id, userId]);

  const handleActionSequence = async (type) => {
    if (busy) return;
    setBusy(true);
    try {
      await onAction(type, bubble.id);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={styles.bubbleCard}>
      <div className={styles.crop}>
        {crop.loading ? (
          <Skeleton className="h-24 w-full rounded" />
        ) : crop.url ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={crop.url}
            alt="Extrait de la page autour de la bulle"
            className="max-w-full max-h-[120px] object-contain rounded shadow-sm bg-white"
          />
        ) : (
          <div className="flex flex-col items-center text-slate-300 text-xs">
            <ImageOff className="h-8 w-8 mb-1" />
            <span>Image indisponible</span>
          </div>
        )}
      </div>

      <div className={styles.bubbleBody}>
        <div className={styles.bubbleMeta}>
          <BubbleLocation page={bubble.pages} mangaSlug={mangaSlug} />

          <Dialog>
            <DialogTrigger asChild>
              <Button
                variant="ghost"
                aria-label="Historique de la bulle"
                size="icon"
                className="h-6 w-6 text-slate-400 hover:text-slate-200 -mt-1 -mr-1"
              >
                <History className="h-4 w-4" />
              </Button>
            </DialogTrigger>
            <DialogContent className="max-w-md max-h-[80vh] flex flex-col">
              <DialogHeader>
                <DialogTitle>Historique de la bulle</DialogTitle>
              </DialogHeader>
              <ScrollArea className="flex-1 pr-4">
                <BubbleHistory bubbleId={bubble.id} />
              </ScrollArea>
            </DialogContent>
          </Dialog>
        </div>
        <div className={styles.bubbleText}>{bubble.texte_propose}</div>
        <div className={styles.bubbleActions}>
          <button
            type="button"
            className={styles.quiet}
            onClick={() => handleActionSequence("reject")}
            disabled={busy || disabled}
          >
            Refuser
          </button>
          <button
            type="button"
            className={styles.action}
            onClick={() => onEdit(bubble)}
            disabled={busy || disabled}
          >
            <Pencil />
            Corriger
          </button>
          <button
            type="button"
            className={styles.primary}
            onClick={() => handleActionSequence("validate")}
            disabled={busy || disabled}
          >
            <Check />
            Valider
          </button>
        </div>
      </div>
    </div>
  );
};

export default BubbleReviewItem;
