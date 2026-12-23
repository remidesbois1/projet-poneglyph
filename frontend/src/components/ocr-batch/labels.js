export const outcomeLabel = value => ({
    text: 'Texte reçu', no_text: 'Abstention / sortie vide', timeout: 'Délai dépassé',
    cancelled: 'Annulée', unavailable: 'Moteur indisponible', invalid_response: 'Sortie invalide',
    provider_error: 'Erreur du moteur',
}[value] || 'En attente');
