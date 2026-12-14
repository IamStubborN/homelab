// Display only. A missing season is different from season zero (specials).
function episodeLabel(season, episode) {
  if (!/^\d+$/.test(episode) || +episode < 1) return '';
  return (/^\d+$/.test(season) ? 'S' + (+season) + ' ' : '') + 'E' + (+episode);
}
