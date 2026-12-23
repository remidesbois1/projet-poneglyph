const VALIDATED_BUBBLE_STATUS = 'Validé';

function getPageImagePath(pageId) {
  if (pageId === null || pageId === undefined || pageId === '') return null;
  return `/api/pages/${encodeURIComponent(String(pageId))}/image`;
}

function toPageDto(page, { authenticated = false } = {}) {
  const dto = {
    id: page.id,
    numero_page: page.numero_page,
    url_image: getPageImagePath(page.id),
  };

  if (page.chapitres !== undefined) dto.chapitres = page.chapitres;
  if (page.statut !== undefined) dto.statut = page.statut;

  if (authenticated) {
    for (const field of [
      'id_chapitre',
      'description',
      'commentaire_moderation',
    ]) {
      if (page[field] !== undefined) dto[field] = page[field];
    }
  }

  return dto;
}

function toPublicBubbleDto(bubble) {
  return {
    id: bubble.id,
    x: bubble.x,
    y: bubble.y,
    w: bubble.w,
    h: bubble.h,
    texte_propose: bubble.texte_propose,
    order: bubble.order,
  };
}

module.exports = {
  VALIDATED_BUBBLE_STATUS,
  getPageImagePath,
  toPageDto,
  toPublicBubbleDto,
};
