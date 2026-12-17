// Only the empty catalog reply is a miss. Preserve messages, access prompts and RCH.
function rezkaMiss(json) {
  return json && !json.rch && json.accsdb === true && json.msg === '';
}
function rezkaEnglishTitle(movie) {
  var tmdb = L.Api && L.Api.sources && L.Api.sources.tmdb;
  var tv = !!movie.name, id = movie.tmdb_id || ((!movie.source || movie.source === 'tmdb') && movie.id);
  var original = movie.original_title || movie.original_name;
  var year = String(movie.release_date || movie.first_air_date || '').slice(0, 4);
  if (!tmdb || typeof tmdb.get !== 'function' || !/^[1-9]\d*$/.test(id) || !/^\d{4}$/.test(year) ||
      !original || !movie.original_language || /^(en|ru)(-|$)/i.test(movie.original_language)) return Promise.resolve();
  return new Promise(function (resolve) {
    var timer = setTimeout(finish, 3500);
    function finish(data) {
      clearTimeout(timer);
      var title = data && (tv ? data.name : data.title);
      var date = data && (tv ? data.first_air_date : data.release_date);
      if (!data || +data.id !== +id || String(date).slice(0, 4) !== year ||
          (tv ? data.original_name : data.original_title) !== original ||
          typeof title !== 'string' || !/[a-z]/i.test(title) || title.length > 250 ||
          title.trim() === original) return resolve();
      resolve(title.trim());
    }
    try { tmdb.get((tv ? 'tv/' : 'movie/') + id, {langs: 'en-US'}, finish, function () { finish(); }); }
    catch (_) { finish(); }
  });
}
