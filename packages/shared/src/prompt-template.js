// @ts-check
const UNKNOWN_SERIES = 'ce manga';

/**
 * Prompts customized before {{series_title}} existed have no placeholder and are returned unchanged.
 * @param {string} content
 * @param {{ seriesTitle?: string }} [variables]
 */
function renderPrompt(content, { seriesTitle } = {}) {
  return content.replaceAll('{{series_title}}', () => String(seriesTitle || '').trim() || UNKNOWN_SERIES);
}

module.exports = { renderPrompt };
