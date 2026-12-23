"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import { arrayMove } from "@dnd-kit/sortable";
import { ArrowLeft, Check, FileText, GripVertical, Loader2 } from "lucide-react";
import { toast } from "sonner";
import AiAccessDialog from "@/components/AiAccessDialog";
import AnnotateMetadataModal from "@/components/AnnotateMetadataModal";
import ConfirmationDialog from "@/components/ConfirmationDialog";
import ModerationCommentModal from "@/components/ModerationCommentModal";
import SortableBubbleList from "@/components/SortableBubbleList";
import ValidationForm from "@/components/ValidationForm";
import ReviewPageImage from "@/components/moderation/ReviewPageImage";
import styles from "@/components/moderation/Review.module.css";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useAuth } from "@/context/AuthContext";
import { useManga } from "@/context/MangaContext";
import { useAnnotationMetadata } from "@/hooks/useAnnotationMetadata";
import {
  approvePage,
  getBubblesForPage,
  getPageById,
  rejectBubble,
  rejectPage,
  reorderBubbles,
} from "@/lib/api";

const sortBubbles = (bubbles) =>
  [...bubbles].sort(
    (a, b) => (a.order ?? Infinity) - (b.order ?? Infinity) || a.id - b.id,
  );

function describeApproval(proposedCount) {
  const consequence = "La page sera marquée « Validée » et deviendra publique.";
  if (proposedCount === 0) return consequence;
  return proposedCount === 1
    ? `${consequence} Sa bulle en attente sera publiée en même temps.`
    : `${consequence} Ses ${proposedCount} bulles en attente seront publiées en même temps.`;
}

export default function PageReview() {
  const pageId = useParams()?.pageId;
  const router = useRouter();
  const { session } = useAuth();
  const { mangaSlug } = useManga();
  // The token changes on every refresh; reloading then would drop what is being typed.
  const userId = session?.user?.id;

  const [page, setPage] = useState(null);
  const [bubbles, setBubbles] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [attempt, setAttempt] = useState(0);
  const [selectedBubble, setSelectedBubble] = useState(null);
  const [editingBubble, setEditingBubble] = useState(null);
  const [savingOrder, setSavingOrder] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [confirmingApproval, setConfirmingApproval] = useState(false);
  const [showRejectModal, setShowRejectModal] = useState(false);
  const [rejectingBubbleId, setRejectingBubbleId] = useState(null);
  const [showDescModal, setShowDescModal] = useState(false);
  const [showApiKeyModal, setShowApiKeyModal] = useState(false);
  const imageRef = useRef(null);
  const orderLock = useRef(false);

  const metadata = useAnnotationMetadata({
    page,
    setPage,
    imageRef,
    showDescModal,
    setShowDescModal,
    setShowApiKeyModal,
  });

  useEffect(() => {
    if (!pageId || !userId) return undefined;
    let active = true;
    Promise.all([getPageById(pageId), getBubblesForPage(pageId)])
      .then(([pageResponse, bubblesResponse]) => {
        if (!active) return;
        setPage(pageResponse.data);
        setBubbles(sortBubbles(bubblesResponse.data));
        setLoadError(null);
      })
      .catch(() => {
        if (active) setLoadError("Impossible de charger cette page.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [pageId, userId, attempt]);

  const refreshBubbles = useCallback(async () => {
    try {
      const { data } = await getBubblesForPage(pageId);
      setBubbles(sortBubbles(data));
    } catch {
      toast.error("La liste des bulles n’a pas pu être actualisée.");
    }
  }, [pageId]);

  const handleDragEnd = async ({ active, over }) => {
    if (
      orderLock.current ||
      submitting ||
      page?.statut !== "pending_review" ||
      !over ||
      active.id === over.id
    )
      return;
    const from = bubbles.findIndex((b) => b.id === active.id);
    const to = bubbles.findIndex((b) => b.id === over.id);
    if (from < 0 || to < 0) return;
    const previous = bubbles;
    const ordered = arrayMove(bubbles, from, to).map((bubble, index) => ({
      ...bubble,
      order: index + 1,
    }));
    orderLock.current = true;
    setSavingOrder(true);
    setBubbles(ordered);
    setSelectedBubble(active.id);
    try {
      await reorderBubbles(
        pageId,
        ordered.map(({ id, order }) => ({ id, order })),
      );
    } catch (error) {
      setBubbles(previous);
      toast.error(
        error.response?.data?.error || "Impossible de sauvegarder cet ordre.",
      );
    } finally {
      orderLock.current = false;
      setSavingOrder(false);
    }
  };

  const selectBubble = (id) => {
    setSelectedBubble(id);
    document
      .getElementById("review-bubble-" + id)
      ?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  };

  const goToQueue = () => router.push(`/${mangaSlug}/moderation?view=pages`);

  const submitDecision = async (decide) => {
    setSubmitting(true);
    try {
      return await decide();
    } catch (error) {
      // A partial approval may already have published some bubbles.
      void refreshBubbles();
      throw error;
    } finally {
      setSubmitting(false);
    }
  };

  const handleApprove = async () => {
    const { data } = await submitDecision(() => approvePage(pageId));
    const published = data?.publishedBubbles;
    toast.success(
      Number.isInteger(published)
        ? `Page validée, ${published} bulle(s) publiée(s).`
        : "Page validée.",
    );
    goToQueue();
  };

  const handleReject = async (comment) => {
    await submitDecision(() => rejectPage(pageId, comment));
    toast.success("Page refusée. Son auteur verra votre commentaire.");
    goToQueue();
  };

  const handleRejectBubble = async (comment) => {
    await rejectBubble(rejectingBubbleId, comment);
    await refreshBubbles();
  };

  const handleEditSuccess = (saved) => {
    // The form announces the text before the server accepts it.
    if (saved?.isOptimistic) return;
    setEditingBubble(null);
    void refreshBubbles();
  };

  if (loading)
    return (
      <p role="status" className="p-8 text-muted-foreground">
        Chargement de la page…
      </p>
    );
  if (loadError)
    return (
      <div role="alert" className="flex items-center gap-4 p-8">
        {loadError}
        <Button
          variant="outline"
          onClick={() => {
            setLoading(true);
            setAttempt((value) => value + 1);
          }}
        >
          Réessayer
        </Button>
      </div>
    );
  if (!page) return <p className="p-8">Page introuvable.</p>;

  const { formData, isDirty, confirmLeave } = metadata;
  const canReview = page.statut === "pending_review";
  const busy = savingOrder || submitting || metadata.isSavingDesc;
  const proposedCount = bubbles.filter((b) => b.statut === "Proposé").length;

  return (
    <div className={styles.workspace}>
      <title>{"Relecture · Page " + page.numero_page}</title>
      <header className={styles.reviewHeader}>
        <div className={styles.reviewTitle}>
          <button
            type="button"
            className={styles.action}
            aria-label="Retour à la modération"
            onClick={() => confirmLeave() && goToQueue()}
          >
            <ArrowLeft />
          </button>
          <div>
            <h1>Page {page.numero_page}</h1>
            <p>
              Tome {page.chapitres?.tomes?.numero ?? "?"} · Chapitre{" "}
              {page.chapitres?.numero ?? "?"}
            </p>
          </div>
        </div>
        <div className={styles.headerActions}>
          <button
            type="button"
            className={styles.quiet}
            onClick={() => setShowDescModal(true)}
            disabled={busy}
          >
            <FileText />
            {isDirty ? "Description (non enregistrée)" : "Description"}
          </button>
          <button
            type="button"
            className={styles.action}
            onClick={() => confirmLeave() && setShowRejectModal(true)}
            disabled={busy || !canReview}
          >
            Refuser
          </button>
          <button
            type="button"
            className={styles.primary}
            onClick={() => confirmLeave() && setConfirmingApproval(true)}
            disabled={busy || !canReview}
          >
            <Check />
            Valider la page
          </button>
        </div>
      </header>
      {!canReview && (
        <p className={styles.count}>
          Cette page n’est plus en attente de validation.
        </p>
      )}
      {canReview && page.commentaire_moderation && (
        <p className={styles.count}>
          Motif du refus précédent : {page.commentaire_moderation}
        </p>
      )}
      <div className={styles.workPanels}>
        <ReviewPageImage
          key={page.id}
          page={page}
          bubbles={bubbles}
          selectedBubble={selectedBubble}
          onSelect={selectBubble}
          imageRef={imageRef}
        />
        <aside
          className={styles.readingPanel}
          aria-label="Relecture des bulles"
        >
          <div className={styles.panelHeader}>
            <h2>Ordre de lecture</h2>
            <span className={styles.count}>
              {bubbles.length} bulles, dont {proposedCount} en attente
            </span>
          </div>
          <div
            className={styles.scroll}
            data-testid="review-bubble-scroll"
            tabIndex={0}
            aria-label="Liste des bulles"
          >
            {bubbles.length === 0 ? (
              <p className={styles.empty}>Aucune bulle sur cette page.</p>
            ) : (
              <SortableBubbleList
                bubbles={bubbles}
                onDragEnd={handleDragEnd}
                className={styles.readingList}
                getItemProps={(bubble) => ({
                  variant: "review",
                  disabled: busy || !canReview,
                  selected: selectedBubble === bubble.id,
                  onSelect: setSelectedBubble,
                  onEdit: setEditingBubble,
                })}
              />
            )}
            {formData.content && (
              <section className={styles.description}>
                <h2>Description{isDirty && " (non enregistrée)"}</h2>
                <p>{formData.content}</p>
                <p>
                  {[formData.arc, ...formData.characters]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
              </section>
            )}
          </div>
          <div className={styles.readingFooter} role="status">
            {savingOrder ? (
              <>
                <Loader2 size={13} className="animate-spin" />
                Enregistrement de l’ordre…
              </>
            ) : (
              <>
                <GripVertical size={13} />
                Glissez les bulles pour changer l’ordre.
              </>
            )}
          </div>
        </aside>
      </div>

      <Dialog
        open={!!editingBubble}
        onOpenChange={(open) => !open && setEditingBubble(null)}
      >
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Correction rapide</DialogTitle>
          </DialogHeader>
          {editingBubble && (
            <ValidationForm
              annotationData={editingBubble}
              onValidationSuccess={handleEditSuccess}
              onCancel={() => setEditingBubble(null)}
              onReject={(id) => {
                setEditingBubble(null);
                setRejectingBubbleId(id);
              }}
            />
          )}
        </DialogContent>
      </Dialog>

      <AnnotateMetadataModal
        isOpen={showDescModal}
        onOpenChange={setShowDescModal}
        {...metadata}
      />

      <Dialog open={showApiKeyModal} onOpenChange={setShowApiKeyModal}>
        <AiAccessDialog
          onSave={() => setShowApiKeyModal(false)}
          onSaveDeepSeek={() => setShowApiKeyModal(false)}
          onSaveMistral={() => setShowApiKeyModal(false)}
        />
      </Dialog>

      {confirmingApproval && (
        <ConfirmationDialog
          eyebrow="MODÉRATION"
          title={`Valider la page ${page.numero_page} ?`}
          description={describeApproval(proposedCount)}
          confirmLabel="Valider et publier"
          busyLabel="Validation en cours…"
          errorMessage="La validation a échoué. Réessayez dans un instant."
          icon={Check}
          onClose={() => setConfirmingApproval(false)}
          onConfirm={handleApprove}
        />
      )}
      <ModerationCommentModal
        isOpen={showRejectModal}
        onClose={() => setShowRejectModal(false)}
        onSubmit={handleReject}
        title="Refuser cette page"
        description="L’auteur verra ce commentaire dans « Mes soumissions » pour comprendre les corrections nécessaires."
      />
      <ModerationCommentModal
        isOpen={!!rejectingBubbleId}
        onClose={() => setRejectingBubbleId(null)}
        onSubmit={handleRejectBubble}
        title="Refuser cette bulle"
        description="L’auteur verra votre commentaire dans « Mes soumissions »."
      />
    </div>
  );
}
