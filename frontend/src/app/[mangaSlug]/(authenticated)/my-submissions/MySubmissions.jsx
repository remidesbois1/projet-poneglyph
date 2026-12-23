"use client";

import SubmissionsList from '@/components/moderation/SubmissionsList';
import styles from '@/components/moderation/Review.module.css';
import { useManga } from '@/context/MangaContext';

/** Open to every logged-in account; AuthenticatedGate sends everyone else to the login page. */
export default function MySubmissions() {
    const { currentManga } = useManga();
    return (
        <div className={styles.overview}>
            <header className={styles.heading}>
                <div>
                    <p className={styles.eyebrow}>{currentManga?.titre}</p>
                    <h1>Mes soumissions</h1>
                </div>
            </header>
            <SubmissionsList />
        </div>
    );
}
