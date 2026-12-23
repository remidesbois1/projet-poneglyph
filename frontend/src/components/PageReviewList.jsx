import React, { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowUpRight, Layers } from "lucide-react";
import { toast } from "sonner";
import BulkValidationDialog from "@/components/moderation/BulkValidationDialog";
import ReviewPageThumbnail from "@/components/moderation/ReviewPageThumbnail";
import styles from "@/components/moderation/Review.module.css";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/context/AuthContext";
import { useManga } from "@/context/MangaContext";
import { useUserProfile } from "@/hooks/useUserProfile";
import { approvePagesOfManga, getPagesToReview } from "@/lib/adminApi";

const byReadingOrder = (a, b) =>
  (a.chapitres?.tomes?.numero ?? 0) - (b.chapitres?.tomes?.numero ?? 0) ||
  (a.chapitres?.numero ?? 0) - (b.chapitres?.numero ?? 0) ||
  a.numero_page - b.numero_page;

function countBubbles(pages) {
  return pages.every((page) => Number.isInteger(page.pending_bubbles))
    ? pages.reduce((sum, page) => sum + page.pending_bubbles, 0)
    : undefined;
}

export default function PageReviewList() {
  const { session } = useAuth();
  const { currentManga, mangaSlug } = useManga();
  const { profile } = useUserProfile();
  const userId = session?.user?.id;
  const [refresh, setRefresh] = useState(0);
  const [result, setResult] = useState({ key: null, pages: [], error: null });
  const [confirmation, setConfirmation] = useState(null);

  const requestKey = `${userId}:${mangaSlug}:${refresh}`;
  const loading = result.key !== requestKey;
  const pages = result.mangaSlug === mangaSlug ? result.pages : [];
  const mangaTitle = currentManga?.titre ?? mangaSlug;

  useEffect(() => {
    if (!userId || !mangaSlug) return undefined;
    const controller = new AbortController();
    getPagesToReview(mangaSlug, { signal: controller.signal })
      .then(({ data }) =>
        setResult({
          key: requestKey,
          mangaSlug,
          pages: [...data].sort(byReadingOrder),
          error: null,
        }),
      )
      .catch(() => {
        if (controller.signal.aborted) return;
        setResult({
          key: requestKey,
          mangaSlug,
          pages: [],
          error: "Impossible de charger les pages.",
        });
      });
    return () => controller.abort();
  }, [userId, mangaSlug, requestKey]);

  const reload = () => setRefresh((value) => value + 1);

  const approveAll = async () => {
    const { data } = await approvePagesOfManga(mangaSlug);
    const failed = data?.failedPages || 0;
    const summary = `${data?.pages ?? 0} page(s) validée(s), ${data?.publishedBubbles ?? 0} bulle(s) publiée(s).`;
    if (failed)
      toast.warning(summary, {
        description: `${failed} page(s) n’ont pas pu être validées et restent en attente.`,
      });
    else toast.success(summary);
    reload();
  };

  return (
    <section className={styles.queue} aria-busy={loading}>
      <div className={styles.toolbar}>
        <p className={styles.count}>
          <strong>{pages.length}</strong> pages à vérifier dans « {mangaTitle} »
        </p>
        {profile?.role === "Admin" && pages.length > 0 && (
          <Button
            className={styles.action}
            onClick={() =>
              setConfirmation({
                count: pages.length,
                bubbleCount: countBubbles(pages),
              })
            }
            disabled={loading}
          >
            Tout valider
          </Button>
        )}
      </div>
      {result.error && !loading ? (
        <div role="alert" className="flex items-center gap-4">
          {result.error}
          <Button variant="outline" onClick={reload}>
            Réessayer
          </Button>
        </div>
      ) : loading && pages.length === 0 ? (
        <p role="status" className="py-12 text-muted-foreground">
          Chargement des pages…
        </p>
      ) : pages.length === 0 ? (
        <p className={styles.empty}>
          <Layers />
          Aucune page en attente.
        </p>
      ) : (
        <div className={styles.scroll}>
          <div className={styles.pageGrid}>
            {pages.map((page) => (
              <Link
                key={page.id}
                href={"/" + mangaSlug + "/moderation/page/" + page.id}
                prefetch={false}
                className={styles.pageCard}
              >
                <div className={styles.pageImage}>
                  <ReviewPageThumbnail page={page} />
                </div>
                <div className={styles.pageDetails}>
                  <h3>Page {page.numero_page}</h3>
                  <p className="mt-1 text-muted-foreground">
                    Tome {page.chapitres?.tomes?.numero ?? "?"} · Ch.{" "}
                    {page.chapitres?.numero ?? "?"}
                    {Number.isInteger(page.pending_bubbles) &&
                      ` · ${page.pending_bubbles} bulle(s) à publier`}
                  </p>
                  <div className={styles.pageOpen}>
                    <span>Vérifier la page</span>
                    <ArrowUpRight size={15} />
                  </div>
                </div>
              </Link>
            ))}
          </div>
        </div>
      )}
      {confirmation && (
        <BulkValidationDialog
          resource="pages"
          {...confirmation}
          mangaTitle={mangaTitle}
          onClose={() => setConfirmation(null)}
          onConfirm={approveAll}
        />
      )}
    </section>
  );
}
