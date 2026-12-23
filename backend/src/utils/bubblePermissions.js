// The rules themselves live in PostgreSQL (can_edit_bubble and the *_editable_bubble functions).
function mapBubbleMutationError(error, fallbackMessage) {
  const code = error?.code;
  if (code === 'P0002' || code === 'PGRST116') {
    return { status: 404, message: error?.message || 'Ressource introuvable.' };
  }
  if (code === '42501') {
    return { status: 403, message: error?.message || 'Action refusée.' };
  }
  if (code === '55000' || code === '40001' || code === '23505') {
    return { status: 409, message: error?.message || 'La ressource a changé.' };
  }
  if (['22003', '22023', '22P02', '23502', '23514'].includes(code)) {
    return { status: 400, message: error?.message || 'Données invalides.' };
  }
  return { status: 500, message: fallbackMessage };
}

module.exports = { mapBubbleMutationError };
