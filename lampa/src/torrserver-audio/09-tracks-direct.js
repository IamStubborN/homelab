    // @include shared/direct-tracks.js

    // Direct streams use the panel's native selectors. Only supply translations:
    // replacing its list would discard external audio, Off and device setters.
    registerDirectTracks('unified', translateDirectTracks);
