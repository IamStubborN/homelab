// TMDB keeps some series, mostly anime, as one long season. Lampa splits it where more than
// 90 days pass between episodes, and the sources number it the same way: E25 is S2 E1 there.
// Give the card data that numbering. A viewing past the first part (S1 E30) follows a source
// that does not split, so it keeps the numbers of TMDB. failed: the split could not be checked.
function splitCard(data, viewing, done) {
  var seasons = data && Array.isArray(data.seasons) ? data.seasons : [], split = L.Utils && L.Utils.splitEpisodesIntoSeasons;
  var regular = seasons.filter(function (season) { return season && season.season_number > 0 && season.episode_count > 0; });
  var tmdb = L.Api && L.Api.sources && L.Api.sources.tmdb;
  if (typeof split !== 'function' || regular.length !== 1 || regular[0].season_number !== 1 || !tmdb || typeof tmdb.get !== 'function') return done(data);
  function number(a, b) { return a - b; }
  function apply(answer) {
    var all = answer && answer.episodes_original, parts = answer && answer.seasons_count > 1 && Array.isArray(all) ? split.call(L.Utils, all) : null;
    if (!parts || !parts[1] || viewing && viewing.season === 1 && viewing.episode > parts[1].length) return done(data);
    // Splitting keeps the order of the original numbers.
    var originals = all.map(function (ep) { return ep.episode_number; }).sort(number), placed = {}, dates = {}, at = 0;
    var numbers = Object.keys(parts).map(Number).sort(number);
    numbers.forEach(function (season) {
      parts[season].forEach(function (ep) {
        placed[originals[at++]] = ep;
        dates[season + ':' + ep.episode_number] = ep.air_date || '';
      });
    });
    function moved(ep) { return ep && ep.season_number === 1 && placed[ep.episode_number] || ep; }
    done(Object.assign({}, data, {
      seasons: seasons.filter(function (season) { return season && season.season_number === 0; }).concat(numbers.map(function (season) {
        return {season_number: season, episode_count: parts[season].length};
      })),
      number_of_seasons: numbers.length, homelab_dates: dates,
      last_episode_to_air: moved(data.last_episode_to_air), next_episode_to_air: moved(data.next_episode_to_air)
    }));
  }
  tmdb.get('tv/' + data.id + '/season/1', {}, apply, function () { done(data, true); });
}
