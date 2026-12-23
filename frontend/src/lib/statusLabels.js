// Single vocabulary for page, chapter and bubble statuses. Database values stay as keys.
export const PAGE_STATUS_LABELS = Object.freeze({
    not_started: 'Non commencée',
    in_progress: 'En cours',
    pending_review: 'En attente de validation',
    completed: 'Validée',
});

export const PAGE_STATUS_OPTIONS = Object.freeze(
    Object.entries(PAGE_STATUS_LABELS).map(([value, label]) => ({ value, label })),
);

export const BUBBLE_STATUS_LABELS = Object.freeze({
    'Proposé': 'En attente de validation',
    'Validé': 'Validée',
    'Rejeté': 'Refusée',
});

export const BUBBLE_ACTION_LABELS = Object.freeze({
    create: 'Création',
    validate: 'Validation',
    reject: 'Refus',
    update: 'Modification',
    update_text: 'Modification du texte',
    update_geometry: 'Modification de la zone',
    delete: 'Suppression',
    batch_apply: 'Lot OCR appliqué',
});

export const UNKNOWN_STATUS_LABEL = 'Statut indisponible';

export function getPageStatusLabel(status) {
    return PAGE_STATUS_LABELS[status] || UNKNOWN_STATUS_LABEL;
}

export function getBubbleStatusLabel(status) {
    return BUBBLE_STATUS_LABELS[status] || UNKNOWN_STATUS_LABEL;
}

export function getBubbleActionLabel(action) {
    return BUBBLE_ACTION_LABELS[action] || 'Action enregistrée';
}
