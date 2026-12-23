import React, { useEffect, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
} from "lucide-react";
import { toast } from "sonner";
import BulkValidationDialog from "@/components/moderation/BulkValidationDialog";
import styles from "@/components/moderation/Review.module.css";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { useAuth } from "@/context/AuthContext";
import { useManga } from "@/context/MangaContext";
import { useUserProfile } from "@/hooks/useUserProfile";
import { getBubblesToReview, validateBubblesOfManga } from "@/lib/adminApi";
import { rejectBubble, validateBubble } from "@/lib/api";
import BubbleReviewItem from "./BubbleReviewItem";
import ModerationCommentModal from "./ModerationCommentModal";
import ValidationForm from "./ValidationForm";

const RESULTS_PER_PAGE = 5;

function BubbleQueue({ userId, mangaSlug, mangaTitle, isAdmin }) {
  const [request, setRequest] = useState({ page: 1 });
  const [result, setResult] = useState({
    request: null,
    bubbles: [],
    totalCount: 0,
    error: null,
  });
  const [confirmationCount, setConfirmationCount] = useState(null);
  const [editingBubble, setEditingBubble] = useState(null);
  const [rejectingId, setRejectingId] = useState(null);

  const loading = result.request !== request;
  const { bubbles, totalCount } = result;
  const totalPages = Math.ceil(totalCount / RESULTS_PER_PAGE);

  useEffect(() => {
    if (!userId || !mangaSlug) return undefined;
    const controller = new AbortController();
    getBubblesToReview(mangaSlug, request.page, RESULTS_PER_PAGE, {
      signal: controller.signal,
    })
      .then(({ data }) => {
        if (controller.signal.aborted) return;
        // The last bubble of the last page has just been handled.
        if (!data.results.length && request.page > 1) {
          setRequest({ page: request.page - 1 });
          return;
        }
        setResult({
          request,
          bubbles: data.results,
          totalCount: data.totalCount,
          error: null,
        });
      })
      .catch((error) => {
        if (controller.signal.aborted) return;
        console.error(error);
        setResult((previous) => ({
          ...previous,
          request,
          error: "Impossible de récupérer les propositions.",
        }));
      });
    return () => controller.abort();
  }, [userId, mangaSlug, request]);

  const load = (page) => setRequest({ page });
  const reload = () => load(request.page);

  const handleAction = async (action, id) => {
    if (action === "reject") {
      setRejectingId(id);
      return;
    }
    try {
      await validateBubble(id);
    } catch (error) {
      console.error(error);
      toast.error(
        error.response?.data?.error || "La bulle n’a pas pu être validée.",
      );
    }
    reload();
  };

  const handleReject = async (comment) => {
    await rejectBubble(rejectingId, comment);
    reload();
  };

  const handleValidateAll = async () => {
    const { data } = await validateBubblesOfManga(mangaSlug);
    const left = (data?.failed || 0) + (data?.skipped || 0);
    const summary = `${data?.validated ?? 0} bulle(s) publiée(s).`;
    if (left)
      toast.warning(summary, {
        description: `${left} bulle(s) n’ont pas pu être validées.`,
      });
    else toast.success(summary);
    load(1);
  };

  if (result.error && !loading) {
    return (
      <div
        role="alert"
        className="flex items-center gap-2 rounded-lg border border-red-400/30 bg-red-500/10 p-4 text-red-200"
      >
        <AlertCircle className="h-5 w-5" />
        {result.error}
        <Button variant="outline" onClick={reload}>
          Réessayer
        </Button>
      </div>
    );
  }
  if (loading && bubbles.length === 0) {
    return (
      <div className="space-y-4" role="status" aria-label="Chargement des bulles">
        {[1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-40 w-full rounded-lg" />
        ))}
      </div>
    );
  }

  return (
    <div className={styles.queue} aria-busy={loading}>
      <div className={styles.toolbar}>
        <p className={styles.count}>
          <strong>{totalCount}</strong> bulles à vérifier dans « {mangaTitle} »
        </p>

        {isAdmin && totalCount > 0 && (
          <Button
            onClick={() => setConfirmationCount(totalCount)}
            disabled={loading}
            className={styles.action}
          >
            <CheckCircle2 className="mr-2 h-4 w-4" />
            Tout valider
          </Button>
        )}
      </div>

      {bubbles.length === 0 ? (
        <p className={styles.empty}>Aucune bulle en attente.</p>
      ) : (
        <div className={styles.scroll}>
          <div className={styles.bubbleQueue}>
            {bubbles.map((bubble) => (
              <BubbleReviewItem
                key={bubble.id}
                bubble={bubble}
                mangaSlug={mangaSlug}
                onAction={handleAction}
                onEdit={setEditingBubble}
                disabled={loading}
              />
            ))}
          </div>
        </div>
      )}

      {totalPages > 1 && (
        <div className={styles.pagination}>
          <Button
            variant="outline"
            onClick={() => load(request.page - 1)}
            disabled={loading || request.page === 1}
            className="w-32"
          >
            <ChevronLeft className="mr-2 h-4 w-4" /> Précédent
          </Button>
          <span className="text-sm font-medium">
            Page {request.page} / {totalPages}
          </span>
          <Button
            variant="outline"
            onClick={() => load(request.page + 1)}
            disabled={loading || request.page === totalPages}
            className="w-32"
          >
            Suivant <ChevronRight className="ml-2 h-4 w-4" />
          </Button>
        </div>
      )}

      <Dialog
        open={!!editingBubble}
        onOpenChange={(open) => !open && setEditingBubble(null)}
      >
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Correction de la proposition</DialogTitle>
          </DialogHeader>
          {editingBubble && (
            <ValidationForm
              annotationData={editingBubble}
              onValidationSuccess={(saved) => {
                // The form announces the text before the server accepts it.
                if (saved?.isOptimistic) return;
                setEditingBubble(null);
                reload();
              }}
              onCancel={() => setEditingBubble(null)}
              onReject={(id) => {
                setEditingBubble(null);
                setRejectingId(id);
              }}
            />
          )}
        </DialogContent>
      </Dialog>
      <ModerationCommentModal
        isOpen={!!rejectingId}
        onClose={() => setRejectingId(null)}
        onSubmit={handleReject}
        title="Refuser cette bulle"
        description="L’auteur verra votre commentaire dans « Mes soumissions »."
      />
      {confirmationCount !== null && (
        <BulkValidationDialog
          resource="bulles"
          count={confirmationCount}
          mangaTitle={mangaTitle}
          onClose={() => setConfirmationCount(null)}
          onConfirm={handleValidateAll}
        />
      )}
    </div>
  );
}

export default function BubbleReviewList() {
  const { session } = useAuth();
  const { currentManga, mangaSlug } = useManga();
  const { profile } = useUserProfile();
  const userId = session?.user?.id;
  return (
    <BubbleQueue
      key={`${userId}:${mangaSlug}`}
      userId={userId}
      mangaSlug={mangaSlug}
      mangaTitle={currentManga?.titre ?? mangaSlug}
      isAdmin={profile?.role === "Admin"}
    />
  );
}
