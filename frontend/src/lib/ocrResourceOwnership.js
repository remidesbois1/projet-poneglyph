// @ts-check
// Shared by annotation, batch and native consumers in this JS application session.
// Native inference remains serialized a second time by FastAPI's inference_lock.
let owner = null;
let active = 0;
function assertOcrAccess(requester = null) {
    if (owner && owner !== requester) throw new Error('Un lot OCR utilise les ressources locales. Mettez-le en pause avant une annotation.');
}
export function beginOcrOperation(requester = null) {
    assertOcrAccess(requester); active++;
    let released = false;
    return () => { if (!released) { active--; released = true; } };
}
export async function withOcrOperation(requester, operation) {
    const release = beginOcrOperation(requester);
    try { return await operation(); } finally { release(); }
}
export function claimOcrResources(requester) {
    if (!requester || owner || active) throw new Error('Une inférence ou un chargement est déjà actif. Attendez sa fin.');
    owner = requester;
    return () => { if (owner === requester) owner = null; };
}
