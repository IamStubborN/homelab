"""Patch the upstream template at build time. Fail closed on incompatible changes."""
from pathlib import Path
import sys


def patch(source):
    def replace(before, after, count=1):
        nonlocal source
        if source.count(before) != count:
            raise ValueError(f"Unexpected TimeCode template near {before!r}")
        source = source.replace(before, after)

    def remove(start, end):
        first = source.index(start)
        last = source.index(end, first)
        block = source[first:last]
        if len(block.splitlines()) > 8:
            raise ValueError(f"Unexpected TimeCode block near {start!r}")
        replace(block, "")

    # Keep Lampac's filename fallback, never seed it with another user's cache.
    remove("        if (name != 'file_view' && window.localStorage", "        return name;")
    remove("        Lampa.Storage.listener.follow('change'", '\n      }\n    }, {')
    replace("setTimeout(function() { _this5.awaitBookmarks(attempt + 1); }, 2000);",
            "this.scheduleBookmarks(attempt + 1);")
    replace("            viewed[i] = time;", """            if (viewed[i] && (viewed[i].updated || 0) > (time.updated || 0)) continue;
            viewed[i] = time;""")
    replace("          var known = {};", """          if (!dump || !Array.isArray(dump.rows)) {
            window.lampac_timecode_migrated = false;
            return;
          }
          var known = {};""")
    replace("_this4.resolve(known);\n        }, function() {});",
            "_this4.resolve(known);\n        }, function() { window.lampac_timecode_migrated = false; });")
    replace("'lampac_timecode_cards'", "this.cardsKey()", 2)
    replace("var profile_id = this.profileId();", "var profile_id = encodeURIComponent(this.profileId());", 2)
    replace("    migrateLegacyIdentity();", "")
    replace("      code.init();", "      startOwnedTimecode(code);")
    helper = Path(__file__).with_name("timecode-owner.js").read_text(encoding="utf-8")
    replace("  function startPlugin() {", helper + "\n  function startPlugin() {")
    return source


if __name__ == "__main__":
    sys.stdout.write(patch(Path(sys.argv[1]).read_text(encoding="utf-8")))
