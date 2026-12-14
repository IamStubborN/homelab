// Only a standalone label or a prefix followed by our title separator.
// Never strip an unrelated number from an episode name.
function episodePrefix(title) {
  if (typeof title !== 'string') return null;
  var match = /^(?:(?:[SСC](\d+)\s*(?:·\s*)?)?[EЕ](\d+)|(?:Сезон (\d+) · )?Серия (\d+)|Спецвыпуск (\d+)|(\d+) серия)(?: · |$)/i.exec(title);
  if (!match) return null;
  var season = match[1] || match[3];
  return {season: season ? +season : match[5] ? 0 : null, episode: +(match[2] || match[4] || match[5] || match[6]), name: title.slice(match[0].length)};
}
