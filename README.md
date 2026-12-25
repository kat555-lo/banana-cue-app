# Banana Cue

Banana Cue is a stage metronome and stereo backing-track player for bands. The metronome, setlists and data playback work in a landscape-first interface that can be installed on a phone.

## Features

- **Metronome pads:** Each pad stores BPM, time signature, subdivision and colour. Tap a pad to start its tempo. Edit and reorder pads, or create them from the current setlist.
- **Temporary tempo:** Tap the BPM or use − + without changing the card. Tap the card to return to its own tempo, or save the new one to it.
- **×2 subdivision:** One button doubles the clicks. Subdivided clicks can sound identical to the beat, quieter, or lower.
- **User guide:** A quick start opens on first use. The menu opens the full guide, with illustrated topics for Loop, data playback, panning and cables, and the metronome.
- **Click sounds:** Five short synthesized voices (pro, pulse, woodblock, cowbell, rimshot), all matched in loudness, with accents by pitch only.
- **Loop:** Drum patterns in a one-screen step editor with drag painting, undo, ready-made beats, per-track samples, EQ and levels.
- **Setlists:** Store song title, BPM, time signature, key and notes. Use the setlist to set the metronome tempo.
- **Data player:** Play stereo backing tracks with click and music channels split for separate panning, volume and mute. Audio files remain on the device and can play offline.
- **Mixer:** One row per source with level, left/centre/right and mute, plus one-tap routing for stage or rehearsal.
- **Presets:** Share or save setlists and metronome pads using a code, a link or a JSON file.
- **Other controls:** Themes, wake lock, show timer, metronome count-in, audio recovery controls and keyboard/page-turner shortcuts.
- Works offline after the first visit through the service worker.

## Tech

- Plain HTML, CSS and JavaScript in `public/index.html`, with no build step.
- A Netlify Server at `netlify/server/index.mjs` handles preset sharing.
- Netlify Blobs stores shared presets.
- Netlify Image CDN serves the logo.
- Web Audio powers the metronome and stereo data playback.

## Run locally

```bash
npm install
npx netlify dev --port 8889
```

Then open http://localhost:8889. Node 24+ and Netlify CLI 27.17+ are required for the server.
