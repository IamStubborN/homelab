function withMetadata(base, data) {
  var tv = !!base.name;
  if (!data || +data.id !== base.id || !!(data.name || data.original_name || data.number_of_seasons) !== tv) return null;
  var original = data.original_title || (tv ? data.original_name : null);
  if (typeof original !== 'string' || !original || (tv && !(data.number_of_seasons > 0))) return null;
  var value = Object.assign({}, base, data, {id: base.id});
  // Native torrent hashes depend on the canonical title, including punctuation.
  value.original_title = original;
  if (tv) { value.original_name = data.original_name || original; value.title = value.name; }
  var ids = data.external_ids || {};
  ['imdb_id', 'kinopoisk_id', 'tmdb_id'].forEach(function (key) { if (!value[key] && ids[key]) value[key] = ids[key]; });
  delete value.params;
  return value;
}
