// Inserted inside Lampac's private Timecode closure by patch-timecode.py.
function startOwnedTimecode(code) {
  var started = false;
  function start() {
    if (started) return;
    started = true;
    var nativeProfile = code.profileId, nativeAdd = code.add;
    var nativeWait = code.awaitBookmarks, silent = code.network.silent;
    var owner, epoch = 0;

    function routed() {
      return window.HomelabSync && typeof window.HomelabSync.profileId === 'function';
    }
    function available() {
      return routed() ? typeof code.profileId() === 'string' :
        !window.homelabSyncConfig && !window.homelabBootstrap;
    }
    code.profileId = function () {
      return routed() ? window.HomelabSync.profileId() : nativeProfile.call(code);
    };
    code.cardsKey = function () {
      var sync = window.HomelabSync;
      return 'lampac_timecode_cards:' + (sync && sync.ownerKey ? sync.ownerKey() : code.profileId() + ':' + code.filename());
    };
    function canImport() {
      if (!available()) return false;
      var sync = window.HomelabSync;
      if (sync && sync.canImport) return sync.canImport();
      return code.filename() !== 'file_view' || !code.profileId();
    }
    function current() {
      var sync = window.HomelabSync, account = Lampa.Storage.get('account', {}) || {};
      var key = JSON.stringify([code.filename(), code.profileId(), account.id, account.email,
        account.profile && account.profile.id, sync && sync.scope && sync.scope(),
        sync && sync.generation && sync.generation()]);
      if (key !== owner) {
        owner = key;
        epoch++;
        clearTimeout(code.bookmarkTimer);
        code.misses = null;
        window.lampac_timecode_migrated = false;
        if (epoch > 1 && code.network.clear) code.network.clear();
      }
      return epoch;
    }

    // Only the native all/dump reads use this instance. Never cancel POSTs:
    // migration batches already captured their destination before the switch.
    code.network.silent = function (url, success, failure) {
      var request = current();
      if (!canImport()) return;
      return silent.call(this, url, function (result) {
        if (current() === request && canImport()) success(result);
      }, failure && function () {
        if (current() === request) failure.apply(this, arguments);
      });
    };
    code.add = function (event) {
      current();
      if (available()) nativeAdd.call(this, event);
    };
    code.scheduleBookmarks = function (attempt) {
      var pending = current();
      code.bookmarkTimer = setTimeout(function () {
        if (current() === pending) code.awaitBookmarks(attempt);
      }, 2000);
    };
    code.awaitBookmarks = function (attempt) {
      current();
      clearTimeout(code.bookmarkTimer);
      if (canImport()) nativeWait.call(this, attempt);
    };
    function changed() {
      var previous = epoch;
      if (current() !== previous) code.awaitBookmarks(0);
    }
    Lampa.Storage.listener.follow('change', function (event) {
      if (event.name === 'account_bookmarks') {
        window.lampac_timecode_migrated = false;
        code.awaitBookmarks(0);
      } else if (['account', 'account_use', 'lampac_profile_id', 'lampac_unic_id', 'homelab_legacy_cub_account'].indexOf(event.name) >= 0) changed();
    });
    if (Lampa.Account && Lampa.Account.listener && Lampa.Account.listener.follow) {
      Lampa.Account.listener.follow('profile_select', changed);
      Lampa.Account.listener.follow('profile_check', changed);
    }
    if (available() && !code.profileId() && typeof migrateLegacyIdentity === 'function') migrateLegacyIdentity();
    code.init();
  }

  // The router installs in its own ready listener. Run after all ready listeners.
  if (!window.appready && Lampa.Listener && Lampa.Listener.follow) {
    Lampa.Listener.follow('app', function (event) {
      if (event.type === 'ready') setTimeout(start, 0);
    });
  } else start();
}
