# Banana Cue

Banana Cue is a stage talkback app for bands. Plug a phone into the mixer, tap a cue pad (or type a message) and the
phone speaks it in Thai into the band's monitor mix, so everyone hears "next song", "one more chorus" or "stop" without
shouting across the stage. It is built for an iPhone 14 held one-handed on stage and is installable to the home screen.

## Features

- **Quick cue pads** with colours by category. You can add, edit and delete pads, and reorder them by dragging the ⠿ handle or tapping ‹ ›.
- **Typed messages** with a recent-history row, sent to everyone or to one band member, with the name spoken first if you want.
- **Presets**
  - **Send**: upload the current pads, band list and voice settings to get a 6-character code and a share link (`/?preset=CODE`) that a bandmate can open.
  - **Load**: enter a code or paste a link, preview the preset, then replace or append pads and pick which parts to apply. Presets can also be loaded from a `.json` file.
  - **On this device**: a library of saved presets you can switch between offline. Before a preset replaces your pads, the current pads are saved here automatically.
  - **Offline sharing**: export the preset as a `.json` file to send over AirDrop or LINE.
- **Metronome page**: switch the pad area between cue pads and metronome pads. Each metronome pad stores BPM, time signature, subdivision and colour; tap to start, tap again to stop. Pads can be created from the current setlist.
- **Precise metronome**: sample-accurate pre-rendered clicks on a drift-free time grid, driven by a Web Worker; subdivisions, group accents for 6/8 and 12/8, beat flash, four click sounds.
- **Mixer**: pan the metronome, chime and (future) song track left/right independently, with volume and mute per source.
- **App themes**: Banana (default), Amber, Mint, Ice, Rose and Mono.
- Voice, speed, pitch, volume, repeat, a chime before each cue, and a screen wake lock.
- Works offline after the first visit (service worker).

## Tech

- Plain HTML, CSS and JS in `public/index.html`, with no build step.
- A **Netlify Server** (`netlify/server/index.mjs`) for the preset-sharing API.
- **Netlify Blobs** (`presets` store) to hold shared presets.
- **Netlify Image CDN** to serve the logo.
- The Web Speech API and Web Audio for speech and the chime.

## Run locally

```bash
npm install
npx netlify dev --port 8889
```

Then open http://localhost:8889. Node 24+ and Netlify CLI 27.17+ are required for the server.
