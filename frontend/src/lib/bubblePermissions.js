const EDITABLE_PAGE_STATUSES = new Set(['not_started', 'in_progress']);
const REVIEWABLE_PAGE_STATUSES = new Set([...EDITABLE_PAGE_STATUSES, 'pending_review']);
const STAFF_ROLES = new Set(['Admin', 'Modo']);
const UNMODERATED_BUBBLE_STATUS = 'Proposé';

// These rules mirror the database functions (can_edit_bubble, submit_page_for_review), which have the last word.

export function isStaffRole(role) {
    return STAFF_ROLES.has(role);
}

/** Any account can propose bubbles while a page is open. */
export function canCreateBubble({ page, user, role, isGuest }) {
    return Boolean(page && user && !isGuest && (role === 'Admin' || EDITABLE_PAGE_STATUSES.has(page.statut)));
}

export function canEditBubble({ page, user, role, isGuest, bubble }) {
    if (!page || !user || isGuest || !bubble) return false;
    if (role === 'Admin') return true;
    if (bubble.statut !== UNMODERATED_BUBBLE_STATUS) return false;
    if (isStaffRole(role)) return REVIEWABLE_PAGE_STATUSES.has(page.statut);
    return bubble.id_user_createur === user.id && EDITABLE_PAGE_STATUSES.has(page.statut);
}

export function canDeleteBubble(context) {
    if (context?.role === 'Admin') return Boolean(!context.isGuest && context?.user && context?.bubble);
    return canEditBubble(context) && context.bubble.id_user_createur === context.user.id;
}

export function canReorderBubbles({ page, user, role, isGuest, bubbles }) {
    if (!page || isGuest || !user) return false;
    if (!Array.isArray(bubbles) || bubbles.length === 0) return false;
    if (role === 'Admin') return true;
    if (!EDITABLE_PAGE_STATUSES.has(page.statut)) return false;
    if (bubbles.some((bubble) => bubble.statut !== UNMODERATED_BUBBLE_STATUS)) return false;
    if (isStaffRole(role)) return true;
    return bubbles.every((bubble) => (
        bubble.id_user_createur === user.id
    ));
}

/** Only the team sends a whole page to moderation. Proposed bubbles reach the moderators without it. */
export function canSubmitPage({ page, user, role, isGuest }) {
    return Boolean(page && user && !isGuest && isStaffRole(role) && EDITABLE_PAGE_STATUSES.has(page.statut));
}
