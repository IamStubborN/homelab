(function () {
  'use strict';
  // Install before app ready where possible. CUB can start its own sync during startup.
  var L = window.Lampa;
  if (!L || !L.Account || !L.Account.Permit || window.homelabNativeOwner === L) return;
  window.homelabNativeOwner = L;
  var key, generation = 0, parsing = null;

  function current() {
    var permit = L.Account.Permit, account = permit.account || {};
    var next = JSON.stringify([account.id, account.profile && account.profile.id, !!permit.sync,
      L.Storage.get('lampac_profile_id', ''), L.Storage.get('homelab_legacy_cub_account', '')]);
    if (key !== next) { key = next; generation++; }
    return generation;
  }
  function follow(bus, name, fn) {
    if (bus && bus.follow) bus.follow(name, fn);
  }
  follow(L.Storage.listener, 'change', function (e) {
    if (['account', 'account_use', 'lampac_profile_id', 'homelab_legacy_cub_account'].indexOf(e.name) >= 0) current();
  });
  follow(L.Account.listener, 'profile_check', current);
  follow(L.Account.listener, 'profile_select', current);

  // The returned Promises are private to each native call. Guard their first
  // continuation, including rejection, before CUB can run its cache fallback.
  function protect(object, method, match) {
    if (!object || typeof object[method] !== 'function') return;
    var original = object[method];
    object[method] = function () {
      var route = match.apply(null, arguments);
      if (!route) return original.apply(this, arguments);
      if (route === 'stale') return Promise.reject(new Error('Bookmark owner changed'));
      var owner = current(), result = original.apply(this, arguments);
      if (!result || typeof result.then !== 'function') return result;
      var then = result.then;
      result.then = function (success, failure) {
        return then.call(this, function (value) {
          if (owner !== current()) return;
          if (!success) return value;
          var previous = parsing;
          parsing = { owner: owner, route: route };
          try {
            var output = success(value);
            if (route === 'bookmarks/changelog') replay(owner);
            return output;
          }
          finally { parsing = previous; }
        }, function (error) {
          if (owner !== current()) return;
          if (failure) return failure(error);
          throw error;
        });
      };
      return result;
    };
  }
  // CUB serializes favorite changes. Capture ownership *before* dispatch:
  // the first listener may start a request synchronously or leave it queued.
  var queue = [], deferred = [], favorite = L.Favorite && L.Favorite.listener;
  var refreshed = 0;
  function cubOwner() {
    var account = L.Account.Permit.account || {};
    return account.id && account.profile && account.profile.id ?
      JSON.stringify([account.id, account.profile.id]) : '';
  }
  // The native queue chooses the row id only when it sends. Re-enter it
  // with the original card after that profile's bookmark map has loaded.
  function replay(owner) {
    if (owner !== current() || !L.Account.Permit.sync || !bookmarks || !bookmarks.push) return;
    refreshed = owner;
    var active = cubOwner();
    if (!active) return;
    var batch = deferred;
    deferred = [];
    batch.forEach(function (item) {
      if (item.cub !== active || current() !== owner) deferred.push(item);
      else bookmarks.push(item.method, item.type, item.card);
    });
  }
  function sameBookmark(item, cub, type, id) {
    return item.cub === cub && item.type === type && String(item.id) === String(id);
  }
  function postpone(item) {
    // The native FIFO has popped this action. Replaying it at the tail would
    // reverse the user's decision if a newer action is already waiting.
    if (queue.some(function (next) { return sameBookmark(next, item.cub, item.type, item.id); })) return 'stale';
    if (item.cub && bookmarks && bookmarks.push) {
      deferred.push(item);
      if (refreshed === current() && item.cub === cubOwner()) replay(refreshed);
      else if (L.Noty && L.Noty.show) L.Noty.show('Закладка ждёт возврата в исходный профиль. Не закрывайте Lampa.');
    } else if (L.Noty && L.Noty.show) L.Noty.show('Закладка не сохранена. Повторите действие в исходном профиле.');
    return 'stale';
  }
  function enqueue(method, type, card) {
    if (card && L.Account.Permit.sync) {
      var cub = cubOwner();
      // A newer explicit action supersedes a deferred one for the same card.
      deferred = deferred.filter(function (item) {
        return !sameBookmark(item, cub, type, card.id);
      });
      queue.push({ route: 'bookmarks/' + method, method: method, type: type, id: card.id,
        owner: current(), cub: cub, card: card });
    }
  }
  if (favorite && favorite.send) {
    var send = favorite.send;
    favorite.send = function (name, event) {
      if (event && (name === 'add' || name === 'added' || name === 'remove' && event.method === 'id')) {
        enqueue(name === 'remove' ? 'remove' : 'add', event.where, event.card);
      }
      return send.apply(this, arguments);
    };
  }
  var bookmarks = L.Account.Bookmarks;
  if (bookmarks && bookmarks.push) {
    var push = bookmarks.push;
    bookmarks.push = function (method, type, card) {
      enqueue(method, type, card);
      return push.apply(this, arguments);
    };
  }
  protect(L.Account.Api, 'load', function (url, params, post) {
    if (post && (url === 'bookmarks/add' || url === 'bookmarks/remove')) {
      var index = queue.findIndex(function (item) {
        return item.route === url && item.type === post.type && item.id === post.card_id;
      });
      if (index >= 0) {
        var item = queue.splice(index, 1)[0];
        if (item.owner !== current()) return postpone(item);
      }
      return url;
    }
    var route = /^(timeline|bookmarks)\/(dump|changelog)(?:\?|$)/.exec(url);
    return route && route[0].split('?')[0];
  });
  ['getData', 'getDataAnyCase', 'rewriteData'].forEach(function (method) {
    protect(L.Cache, method, function (store, name) {
      // getDataAnyCase delegates internally to getData. Guard only its outer
      // Promise so the internal resolve still runs on account changes.
      if (store !== 'other') return false;
      return method === 'getDataAnyCase' ? name === 'account_bookmarks_sync' : /^account_bookmarks_\d+$/.test(name);
    });
  });

  // AppWorker completes later than the network Promise. Only inherit the
  // owner inside the corresponding native dump handler.
  function protectWorker(method, route, type) {
    if (!L.Worker || typeof L.Worker[method] !== 'function') return;
    var original = L.Worker[method];
    L.Worker[method] = function (job, done) {
      if (parsing && parsing.route === route && job && job.type === type && typeof done === 'function') {
        var owner = parsing.owner;
        arguments[1] = function () {
          if (owner !== current()) return;
          // Even before app ready, never let a CUB dump seed a new profile
          // from the unassigned file_view.
          if (route === 'timeline/dump' && L.Storage.value) {
            var name = 'file_view_' + L.Account.Permit.account.profile.id;
            if (!L.Storage.value(name)) L.Storage.set(name, {}, true);
          }
          var output = done.apply(this, arguments);
          if (route === 'bookmarks/dump') replay(owner);
          return output;
        };
      }
      return original.apply(this, arguments);
    };
  }
  protectWorker('json', 'timeline/dump', 'parse');
  protectWorker('utils', 'bookmarks/dump', 'account_bookmarks_parse');

  // WorkerArray uses a private Request. Lampa runs request_before again on
  // mirror retries with the same params, so retain the original owner.
  follow(L.Listener, 'request_before', function (event) {
    var params = event && event.params, complete = params && params.complite;
    if (typeof complete !== 'function' || complete.homelabOwned ||
        !/\/api\/storage\/data\/(online_view|torrents_view)\/array_string(?:\?|$)/.test(params.url)) return;
    var owner = current(), headers = params.headers;
    if (!headers || !headers.token || !headers.profile) return;
    params.complite = function () {
      var account = L.Account.Permit.account || {};
      if (owner === current() && account.profile && String(account.profile.id) === String(headers.profile) &&
          account.token === headers.token) return complete.apply(this, arguments);
    };
    params.complite.homelabOwned = true;
  });

  // External players capture playlist callbacks before "external" and can
  // skip "start" altogether. Keep start for internal and replacement items.
  function protectPlayback(work) {
    if (!work) return;
    var owner = current();
    function protectItem(item) {
      var road = item && item.timeline, handler = road && road.handler;
      if (typeof handler !== 'function' || handler.homelabOwned) return;
      road.handler = function () {
        if (owner === current()) return handler.apply(this, arguments);
      };
      road.handler.homelabOwned = true;
    }
    protectItem(work);
    if (Array.isArray(work.playlist)) work.playlist.forEach(protectItem);
  }
  follow(L.Player && L.Player.listener, 'create', function (event) {
    protectPlayback(event && event.data);
  });
  follow(L.Player && L.Player.listener, 'start', protectPlayback);
})();
