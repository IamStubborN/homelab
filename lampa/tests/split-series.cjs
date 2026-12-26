'use strict';
// One TMDB season of 6 episodes that aired in three parts: 2 + 2 + 2.
const dates = ['2024-01-01', '2024-01-08', '2025-01-01', '2025-01-08', '2026-10-01', '2026-10-08'];
const episodes = dates.map((air_date, i) => ({season_number: 1, episode_number: i + 1, air_date}));
const card = {name: 'Series', original_name: 'Series', number_of_seasons: 1, seasons: [{season_number: 0, episode_count: 3}, {season_number: 1, episode_count: 6}],
  last_episode_to_air: episodes[4], next_episode_to_air: episodes[5]};
// The rule of Lampa.Utils.splitEpisodesIntoSeasons: a gap of more than 90 days starts a season.
function split(list) {
  const seasons = {}; let season = 1, last = 0;
  list.slice().sort((a, b) => a.episode_number - b.episode_number).forEach(ep => {
    const day = Date.parse(ep.air_date) / 86400000;
    if (last && day - last > 90) season++;
    last = day;
    (seasons[season] ||= []).push({...ep, season_number: season, episode_number: seasons[season].length + 1});
  });
  return seasons;
}
module.exports = {long: {card, episodes}, split};
