# AGENTS.md — Banana Cue

## Architecture
- `public/index.html` contains the complete front end: markup, CSS and one JavaScript IIFE. There is no build step or framework.
- `public/sw.js` caches the offline app shell. Bump its cache name when updating precached assets. It does not cache `/api/*`.
- `public/manifest.webmanifest` and the PNG icons define the installable PWA. The icons are generated from `public/img/banana-cue-logo.jpg`.
- `netlify/server/index.mjs` handles `/api/presets` and `/api/presets/*`. It validates shared setlists and metronome pads and stores them in the Netlify Blobs `presets` store under a short code.
- `netlify.toml` publishes `public/`.
- The data player (`#dview`) plays stereo backing tracks with click and music split into separate channels. Audio files are stored locally in IndexedDB (`bananacue_data`, store `files`, key = track id, value = ArrayBuffer). Each channel has gain and stereo pan nodes; `mix.track` controls the master.

## State and persistence
- User settings and setlists are stored in `localStorage` under `bananacue_v1`. The app reads `bandcue_v1` as a legacy fallback.
- The current state includes theme, preset library, setlists, selected song, grid size, metronome sound/volume/subdivision/accent/flash/count-in/wake-lock settings, metronome pads, mixer values, clock mode and show timer.
- Startup migration removes the retired quick-pad, member and speech settings while preserving metronome settings, setlists, theme and data files.
- Data tracks, markers, playback preferences and channel mixing are stored in `localStorage`; audio file bytes remain in IndexedDB. Do not clear or rename either store when changing the app.
- A shared preset contains `{v:1,name,pads:[],setlist?,metPads?}`. Setlists contain up to 100 songs. Metronome presets contain up to 60 pads. Presets do not include the user's local data audio files.

## UI and audio
- The UI language is Thai. The app is landscape-first for phone use and respects safe-area insets.
- The stage grid contains metronome pads. The toolbar switches between the metronome and the data-player overlay. Metronome pads support paging, edit, reorder and setlist import.
- The setlist stores `{name,songs:[{title,bpm,sig,key,note}]}` and drives the metronome tempo and time signature.
- The metronome uses a Web Audio look-ahead scheduler with pre-rendered buffers and a Blob Web Worker (with interval fallback). A clock watchdog can rebuild the audio context after device route changes.
- Metronome voices (`SND`, `clickWave`) are `pro`, `pulse`, `block`, `bell` and `rim`. All voices and accents are matched in loudness; accents differ by pitch only. Keep every voice under 50 ms so hits never overlap. Retired sound ids are mapped by `migrateSnd` (local state, cloud state and presets).
- A metronome card owns its BPM. TAP and − + set the temporary `met.liveBpm` only; tapping the card or ↺ clears it, and only `#tsSave` or the card editor writes the card. Without a selected card they change `st.bpm`.
- `met.x2` (the ×2 button, not persisted) doubles the card's own subdivision through `effSub()`, capped at 20 hits per second. Subdivision changes always switch on a full beat; `met.plan` entries keep their own `sub`/`dur` for this.
- `st.subSound` sets how subdivided hits sound: `same` (default, identical to the beat), `soft` or `low` (both use `subVol`). Bar and 6/8, 12/8 group accents are kept in every mode.
- Synced metronome fields must be listed in both `SYNC_FIELD_PERMISSIONS` (client) and `STATE_FIELDS` (server). After a sync, `relinkCard` points `met.src` at the new card object.
- Loop step editor (`#loopEditor`, `renderLoopGrid`, `ed*` helpers) fills the screen and shows one bar per page (half a bar at 1/32), so it never scrolls sideways. Cells use `touch-action: pan-y`: sideways drag paints, vertical drag scrolls and undoes the first note. Read patterns through `edPat()`; cloud sync can replace `st.loop` at any time. Call `edPush()` before every pattern change so undo works.
- `st.loop.bars` is shared by all cards. `setLoopBars` repeats existing notes into bars that are still empty.
- Levels use `fader()` and EQ parameters use `eqKnob()`: both drag left ↔ right, relative to the finger, and double tap resets. Do not add vertical-drag knobs. `mixRow()` builds every mixer row.
- The settings drawer is split into tabs from its `.sec` headings (`menuTab`). Icons in new controls come from `ICO`/`ico()`.
- User-facing text calls metronome pads "การ์ด". The guide (`#guideModal`) opens its `quick` topic once per device (`bananacue_guide_v5`).
- Guide topics are `<article data-t data-g data-ic data-title data-sub>` in `#guideBody`; the tabs, topic list and "next" button are generated from them. `data-guide="<topic>"` on any button opens a topic, `data-gact` runs a `GUIDE_ACTS` shortcut. Keep the texts in step with button labels, limits and defaults when those change. `#guideModal` must stay after the other sheets so it opens on top.
- "คลิก L / เพลง R" on the data waveform is the side inside the file (`clickCh`, per song). Output side is the mixer pan (`D.ch.*.pan`, all songs; default click R, music and Loop L).
- Start times are rounded to whole sample frames. `MET_LOOK` seconds are queued ahead in `met.plan`; tempo and sound changes call `metRewind` to re-plan from the next tick. Loop uses the shorter `LOOK` because it cannot re-plan.
- The `met` bus connects straight to the destination. Do not route it through the shared limiter (`outNode`), which changes click level when music is loud.
- Web Audio has separate `met` and `track` buses. The data player splits click and music channels and routes them through its own channel mixer.
- The top-bar clock toggles between local time and the show timer. The audio health badge opens the mixer and recovery controls.
- Data songs are cards (`.dcard`) on sideways pages of 2 or 3 rows (`st.data.rows`; landscape grid is fixed at 2×3 or 3×4, rows × columns); each track has a `color` from `COLORS`. `pickTrack`: one tap on another card cues it (`dp.queued` = track id, warmed first), a later tap switches, a double tap (<380 ms) plays. A cued song takes priority for ⏭ and auto-next.
- Data markers can be used to jump to sections. Loop playback uses the source's native loop points.
- Data audio is never preloaded or analysed in the background: only the opened or tapped (cued) song is decoded, one decode at a time. Opened songs stay in an LRU cache bounded by the RAM budget (`bananacue_preload_v1.budgetMiB`), trimmed to 256 MiB when hidden. `bananacue_audio_busy` left over at startup limits that session to 256 MiB. Do not add neighbour preloading.
- Presets can be shared with the Netlify API, imported from JSON, or saved locally. The API accepts setlist and/or metronome-pad data only.

## Run locally

```bash
npm install
npx netlify dev --port 8889
```

Open `http://localhost:8889` in a browser. The Netlify Server preset API needs the Netlify development environment and Blobs support.

## Accounts, samples and the starter set

- A session is renewed while the app is in use. A 401 during playback must never stop the sound (`sessionLost`).
- `record.onlineMs` adds up the time between profile heartbeats that are at most 90 s apart. It is shown in the key manager.
- A cloud Loop sample is deleted only after the user removed it on a device (`bc_sample_removed_v1`), never because a device lacks it.
- The starter set is a normal shared preset whose code is stored in the `banana-cue-config` blob store (`/api/auth/starter`, owner-only writes). A new key receives it on its first sign-in.
- Login tries the key as typed, then upper case, then lower case.

## Prepared key/speed versions and click side

- A song with a changed key or speed is rendered once and kept as 16-bit WAV in IndexedDB under `ver:<trackId>` (`track.saved` = `id|semi|tempo`). One version per song. Call `dropVersion` when the file or click side changes. `pruneLocalFiles` must keep these keys.
- A prepared version plays through the WAV stream path (`buf.saved`); leaving it reloads the original first.
- "⚡ เตรียมคีย์" renders all pending songs one at a time, only on the user's tap.
- `analyse` picks the click side from how briefly each side is loud within every second that has sound. It runs at import.
