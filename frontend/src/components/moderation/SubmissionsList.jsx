"use client";

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { AlertCircle, ArrowUpRight, Check, ChevronLeft, ChevronRight, Clock3, FileText, Inbox, MessageSquareText, RefreshCcw, X } from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { useManga } from '@/context/MangaContext';
import { getRefusedPages } from '@/lib/adminApi';
import { createBubble, getMySubmissions } from '@/lib/api';
import { BUBBLE_STATUS_LABELS, UNKNOWN_STATUS_LABEL } from '@/lib/statusLabels';
import { getPageMiniatureUrl } from '@/lib/utils';
import reviewStyles from './Review.module.css';
import styles from './Submissions.module.css';

const RESULTS_PER_PAGE = 15;
const DATE_FORMAT = new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' });
const STATUSES = {
    'Validé': { tone: 'approved', Icon: Check },
    'Rejeté': { tone: 'rejected', Icon: X },
    'Proposé': { tone: 'pending', Icon: Clock3 },
};
const OPEN_PAGE_STATUSES = new Set(['not_started', 'in_progress']);

const zoneKey = (submission) => [submission.pages?.id, submission.x, submission.y, submission.w, submission.h].join(':');

/** A refused bubble is immutable: the corrected text becomes a new proposal at the same place. */
function ResubmitForm({ submission, onSubmitted, onCancel }) {
    const [text, setText] = useState(submission.texte_propose || '');
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');
    const submit = async (event) => {
        event.preventDefault();
        setSaving(true);
        setError('');
        try {
            const { x, y, w, h, order } = submission;
            await createBubble({ id_page: submission.pages.id, x, y, w, h, order: order || null, texte_propose: text });
            onSubmitted();
        } catch (failure) {
            setError(failure?.response?.data?.error || 'La correction n’a pas pu être envoyée. Votre texte est conservé.');
            setSaving(false);
        }
    };
    return (
        <form onSubmit={submit} className="mb-4 space-y-3">
            <label className="block text-xs text-slate-300">
                Texte corrigé
                <textarea className="mt-1 min-h-20 w-full rounded-md border border-white/15 bg-[#040d18] p-2 text-sm text-slate-100" value={text} onChange={(event) => setText(event.target.value)} />
            </label>
            {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
            <div className="flex gap-2">
                <button type="submit" className={reviewStyles.primary} disabled={saving || !text.trim()}>{saving ? 'Envoi…' : 'Proposer à nouveau'}</button>
                <button type="button" className={reviewStyles.quiet} disabled={saving} onClick={onCancel}>Annuler</button>
            </div>
        </form>
    );
}

function RefusedPages({ pages, mangaSlug }) {
    if (!pages.length) return null;
    return (
        <section aria-label="Pages refusées" className="mb-6">
            <h3 className="mb-3 text-sm font-semibold text-slate-200">Pages à corriger ({pages.length})</h3>
            <ul className={styles.list}>
                {pages.map((page) => (
                    <li key={page.id} className="rounded-xl border border-red-300/20 bg-red-500/5 px-5 py-3">
                        <p className={styles.locationDetail}>
                            Tome {page.chapitres?.tomes?.numero ?? '?'} · Chapitre {page.chapitres?.numero ?? '?'} · Page {page.numero_page}
                        </p>
                        <p className="my-2 whitespace-pre-wrap text-sm text-slate-100">{page.commentaire_moderation}</p>
                        <Link href={`/${page.chapitres?.tomes?.mangas?.slug || mangaSlug}/annotate/${page.id}`} prefetch={false} className={styles.pageLink}>
                            Reprendre la page {page.numero_page}<ArrowUpRight aria-hidden="true" />
                        </Link>
                    </li>
                ))}
            </ul>
        </section>
    );
}

function SubmissionCard({ submission, mangaSlug, alreadyResubmitted, onResubmitted }) {
    const page = submission.pages;
    const chapter = page?.chapitres;
    const volume = chapter?.tomes;
    const manga = volume?.mangas;
    const status = STATUSES[submission.statut] || { tone: 'unknown', Icon: AlertCircle };
    const [correcting, setCorrecting] = useState(false);
    const canResubmit = status.tone === 'rejected' && !alreadyResubmitted
        && Number.isFinite(submission.w) && OPEN_PAGE_STATUSES.has(page?.statut);
    const { Icon } = status;
    const preview = getPageMiniatureUrl(page?.id);
    const [failedPreview, setFailedPreview] = useState(null);
    const date = submission.created_at ? new Date(submission.created_at) : null;
    const validDate = date && !Number.isNaN(date.getTime());

    return (
        <li className={styles.card}>
            <div className={styles.preview}>
                {preview && failedPreview !== preview ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={preview} alt="" loading="lazy" decoding="async" crossOrigin="anonymous" onError={() => setFailedPreview(preview)} />
                ) : <FileText aria-hidden="true" className={styles.previewFallback} />}
                <span>Page {page?.numero_page ?? '?'}</span>
            </div>
            <article className={styles.body} aria-label={`Soumission, tome ${volume?.numero ?? '?'}, chapitre ${chapter?.numero ?? '?'}, page ${page?.numero_page ?? '?'}`}>
                <div className={styles.meta}>
                    <p className={styles.location}>
                        <span>{manga?.titre || 'Manga inconnu'}</span>
                        <span className={styles.locationDetail}>Tome {volume?.numero ?? '?'} · Chapitre {chapter?.numero ?? '?'} · Page {page?.numero_page ?? '?'}</span>
                    </p>
                    <span className={styles.status} data-tone={status.tone}><Icon aria-hidden="true" />{BUBBLE_STATUS_LABELS[submission.statut] || UNKNOWN_STATUS_LABEL}</span>
                </div>
                <p className={styles.text}>{submission.texte_propose || 'Aucun texte proposé.'}</p>
                {submission.commentaire_moderation && (
                    <div className={styles.feedback} data-tone={status.tone}>
                        <MessageSquareText aria-hidden="true" />
                        <div>
                            <p className={styles.feedbackTitle}>{status.tone === 'rejected' ? 'Corrections demandées' : 'Retour de modération'}</p>
                            <p>{submission.commentaire_moderation}</p>
                        </div>
                    </div>
                )}
                {correcting && (
                    <ResubmitForm submission={submission} onCancel={() => setCorrecting(false)} onSubmitted={onResubmitted} />
                )}
                <footer className={styles.footer}>
                    {validDate ? <time dateTime={date.toISOString()}>Soumis le {DATE_FORMAT.format(date)}</time> : <span>Date indisponible</span>}
                    {canResubmit && !correcting && (
                        <button type="button" className={styles.pageLink} onClick={() => setCorrecting(true)}>Corriger et reproposer</button>
                    )}
                    {page?.id != null && (
                        <Link href={`/${manga?.slug || mangaSlug}/annotate/${page.id}`} prefetch={false} className={styles.pageLink}>
                            {status.tone === 'rejected' ? 'Reprendre la page' : 'Voir la page'}<ArrowUpRight aria-hidden="true" />
                        </Link>
                    )}
                </footer>
            </article>
        </li>
    );
}

function SubmissionHistory({ userId, mangaSlug }) {
    const [page, setPage] = useState(1);
    const [refresh, setRefresh] = useState(0);
    const [result, setResult] = useState({ key: null, submissions: [], totalCount: 0, error: null });
    const [refusedPages, setRefusedPages] = useState([]);
    const requestKey = `${page}:${refresh}`;
    const loading = result.key !== requestKey;
    const totalPages = Math.max(1, Math.ceil(result.totalCount / RESULTS_PER_PAGE));

    useEffect(() => {
        if (!userId || !mangaSlug) return;
        let active = true;
        getMySubmissions(page, RESULTS_PER_PAGE, mangaSlug)
            .then(({ data }) => {
                if (!active) return;
                const lastPage = Math.max(1, Math.ceil(data.totalCount / RESULTS_PER_PAGE));
                if (page > lastPage) {
                    setPage(lastPage);
                    return;
                }
                setResult({ key: requestKey, submissions: data.results, totalCount: data.totalCount, error: null });
            })
            .catch(() => {
                if (active) setResult(previous => ({ ...previous, key: requestKey, error: 'Impossible de charger vos soumissions. Veuillez réessayer.' }));
            });
        return () => { active = false; };
    }, [userId, mangaSlug, page, requestKey]);

    useEffect(() => {
        if (!userId || !mangaSlug) return undefined;
        const controller = new AbortController();
        getRefusedPages(mangaSlug, { signal: controller.signal })
            .then(({ data }) => setRefusedPages(data))
            .catch((error) => { if (!controller.signal.aborted) console.error('Pages refusées indisponibles :', error); });
        return () => controller.abort();
    }, [userId, mangaSlug, refresh]);

    const resubmittedZones = new Set(result.submissions.filter((submission) => submission.statut !== 'Rejeté').map(zoneKey));

    return (
        <section className={reviewStyles.queue} aria-label="Mes soumissions" aria-busy={loading}>
            <div className={styles.toolbar}>
                <div>
                    <h2>Vos contributions{result.key !== null && <span className={styles.count}>{result.totalCount}</span>}</h2>
                    <p>Suivez vos textes proposés et les retours de modération.</p>
                </div>
                <button type="button" className={styles.refresh} disabled={loading} onClick={() => setRefresh(value => value + 1)} aria-label="Actualiser mes soumissions">
                    <RefreshCcw aria-hidden="true" /><span>Actualiser</span>
                </button>
            </div>
            <div className={reviewStyles.scroll}>
                {result.error && !loading ? (
                    <div className={styles.empty} role="alert">
                        <AlertCircle aria-hidden="true" />
                        <h3>Chargement indisponible</h3>
                        <p>{result.error}</p>
                        <button type="button" className={reviewStyles.action} onClick={() => setRefresh(value => value + 1)}><RefreshCcw aria-hidden="true" />Réessayer</button>
                    </div>
                ) : loading ? (
                    <div role="status" aria-label="Chargement des soumissions">
                        <span className="sr-only">Chargement des soumissions…</span>
                        <div aria-hidden="true" className={styles.skeletonList}>
                            {[0, 1, 2, 3].map(index => <div key={index} className={styles.skeleton}><div /><div><span /><span /><span /></div></div>)}
                        </div>
                    </div>
                ) : result.submissions.length === 0 ? (
                    <div className={styles.empty}>
                        <Inbox aria-hidden="true" />
                        <h3>Aucune soumission pour le moment</h3>
                        <p>Vos propositions apparaîtront ici après leur envoi depuis une page d’annotation.</p>
                        <Link href={`/${mangaSlug}/dashboard`} prefetch={false} className={reviewStyles.action}>Explorer la bibliothèque<ArrowUpRight aria-hidden="true" /></Link>
                    </div>
                ) : (
                    <>
                        <RefusedPages pages={refusedPages} mangaSlug={mangaSlug} />
                        <p role="status" aria-live="polite" className="sr-only">{result.totalCount} contributions, page {page} sur {totalPages}.</p>
                        <ul className={styles.list} aria-label="Historique des soumissions">
                            {result.submissions.map(submission => (
                                <SubmissionCard
                                    key={submission.id} submission={submission} mangaSlug={mangaSlug}
                                    alreadyResubmitted={resubmittedZones.has(zoneKey(submission))}
                                    onResubmitted={() => setRefresh((value) => value + 1)}
                                />
                            ))}
                        </ul>
                    </>
                )}
            </div>
            {result.totalCount > 0 && (
                <nav className={styles.pagination} aria-label="Pagination des soumissions">
                    <span className={styles.range}>{Math.min((page - 1) * RESULTS_PER_PAGE + 1, result.totalCount)}–{Math.min(page * RESULTS_PER_PAGE, result.totalCount)} sur {result.totalCount}</span>
                    <div>
                        <button type="button" className={styles.pageButton} disabled={loading || page <= 1} onClick={() => setPage(value => value - 1)} aria-label="Page précédente"><ChevronLeft aria-hidden="true" /></button>
                        <span>Page {page} <span className={styles.pageTotal}>/ {totalPages}</span></span>
                        <button type="button" className={styles.pageButton} disabled={loading || page >= totalPages} onClick={() => setPage(value => value + 1)} aria-label="Page suivante"><ChevronRight aria-hidden="true" /></button>
                    </div>
                </nav>
            )}
        </section>
    );
}

export default function SubmissionsList() {
    const { session } = useAuth();
    const { mangaSlug } = useManga();
    const userId = session?.user?.id;
    return <SubmissionHistory key={`${userId}:${mangaSlug}`} userId={userId} mangaSlug={mangaSlug} />;
}
