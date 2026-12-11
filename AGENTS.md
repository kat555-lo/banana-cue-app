# AGENTS.md — Banana Cue

## Architecture
- `public/index.html` holds the whole front-end (markup, CSS, one IIFE script) with no build step and no framework. Keep it that way unless asked.
- `public/sw.js` is the offline cache. Bump `CACHE` when you change precached assets. It never caches `/api/*`.
- `public/manifest.webmanifest` plus the PNG icons, which are generated from `public/img/banana-cue-logo.jpg`.
- `netlify/server/index.mjs` is a Netlify Server handler on `/api/presets` and `/api/presets/*`.
  - `POST` validates and sanitizes a preset, then stores it in the Netlify Blobs store `presets` under a 6-character code.
  - `GET /api/presets/:code` returns the preset. The response is CDN-cached because presets are immutable.
- `netlify.toml` publishes `public/`.
- The data page (`#dview`, a full-screen overlay opened from the 🎵 ดาต้า tab or key D) plays stereo backing tracks where one channel is the click and the other the music. Audio files are stored only on the device in IndexedDB (`bananacue_data` / store `files`, key = track id, value = ArrayBuffer); the current file is decoded to an AudioBuffer, split with a ChannelSplitter, and each half has its own gain + StereoPanner into a master that follows `mix.track` vol/mute.

## State
- All user state lives in `localStorage` under the key `bananacue_v1`. The app reads the legacy `bandcue_v1` key once as a fallback.
- The fields are pads, targets, voice settings, `theme`, `presetName` and `presets` (the on-device library).
- More fields: `setlists:[{name,songs:[{title,bpm,sig,key,note}]}]` with `sl`/`song` (active indexes), `grid` (pad page size), `filter` (pad category), metronome prefs (`metSound` click|beep|wood|stick, `metVol`, `subVol`, `metSub` 1–4, `metAccent`, `metFlash`, `metDuck`, `metWake`, `countBars` 1|2, `countKeep`), `mode` (`cue`|`met`, which page the stage shows), `metPads:[{label,bpm,sig,sub,color}]` (max 60), `mix:{met:{pan,mute},chime:{pan,vol,mute},track:{pan,vol,mute}}`, `autoAnnounce`, `resetTarget`, `clockMode`/`showStart`.
- `data:{tracks:[{id,title,bpm,key,dur,clickCh 0|1,marks:[{t,n}]}],cur,zoom,autoNext,autoPlay,ch:{click:{vol,pan,mute},music:{vol,pan,mute}}}` is the data page. Click side and BPM are auto-detected on import. Data tracks are not part of presets.
- `metDuck` defaults to false (`duckOff` marks the one-time migration). iOS interrupts Web Audio while `speechSynthesis` talks, so `keepAlive()` resumes the context whenever the metronome or a data track is running.
- The preset format is `{v:1,name,pads:[{label,text,color}],targets:[],settings:{rate,pitch,volume,repeat,chime,prefix},setlist?:{name,songs}}`. `setlist` is optional (max 100 songs, 60-char title, BPM 30–300, sig from a fixed list). `metPads` is optional (max 60, label 40, BPM 30–300, sub 1–4).
- The client and the server each sanitize presets with matching limits: 100 pads, 40/300-character label/text, 12 targets.

## Conventions
- The UI language is Thai.
- Theme colours are CSS variables. `--acc` is an RGB triplet used as `rgb(var(--acc) / a)`. Themes are `[data-theme=…]` blocks.
  - The pad colour `amber` follows the theme accent.
  - A tiny inline script in `<head>` applies the saved theme before first paint.
- Landscape-first for iPhone 14 (844×390). The app is a fixed full-screen grid with no page scroll: top bar (LCD — tapping it opens the typed-message sheet, clock, ON AIR, replay, STOP, ☰ settings drawer), left column (members top-to-bottom, setlist + metronome card), stage (category filters, pager, pads). Portrait shows a rotate hint plus a stacked fallback layout. The manifest orientation is `landscape`.
  - Inputs are at least 16px so iOS does not zoom.
  - Safe-area insets are respected.
  - Sheets are limited to the viewport height.
- Pads are one horizontal scroll-snap grid. Each pad gets an explicit `grid-row`/`grid-column` (page × columns), so a swipe moves one page. A hidden `.filler` keeps the last page full width.
- In edit mode the whole pad drags freely (a fixed `.ghost` follows the finger, with `touch-action:none` on pads only in edit mode). Holding at the left/right edge flips the page. The ‹ › buttons nudge by one. Reordering inside a category filter writes back into those pads' original slots.
- The metronome uses a Web Audio look-ahead scheduler. BPM and time signature come from the current song. It ducks while TTS is speaking and can hold a wake lock.
- The AudioContext uses `latencyHint:"playback"` (steady output beats low latency for a backing-track player). `navigator.audioSession.type` is set only once, before the context is created — changing it mid-playback makes iOS reconfigure the hardware.
- A clock watchdog compares the context clock with real time (`getOutputTimestamp`) while audio plays. If it runs >3% off (the iOS stale-sample-rate fault after a route change), `rebuildAudio()` recreates the context, buses and nodes and continues the metronome / data track from the same spot (max 2 automatic rebuilds in a row; then it only warns). The health readout and a manual reset are in the data mixer sheet.
- The top-bar clock: tap toggles time / show timer, hold 0.7 s stops the show timer (`showStart=0`). The show timer is only a timestamp, no extra timer runs. The metronome card has an audio-clock badge (`#slHealth`) that opens the main mixer, which also shows the health readout (`.ahbox`) and a reset.
- The data page header has the same 3-tab page switch as the main toolbar, plus the current track name, BPM/key and next track. Markers form tappable section chips; 🔁 loops the current section with the source's native `loop`/`loopStart`/`loopEnd` (`dp.loop`, not saved).
- Audio: every Web Audio source goes through its own bus (`getBus(k)`: gain → StereoPanner → destination) so it can be panned in the mixer sheet. Buses are `met`, `chime` and `track` (reserved for a future song/backing-track player). `speechSynthesis` cannot be routed through Web Audio, so the voice is always centre.
- The metronome plays pre-rendered AudioBuffers at exact context times. Tick k is at `aT + (k − aK) × dur` (never accumulated); tempo/subdivision changes re-anchor at the next tick. A Blob Web Worker drives the scheduler (setInterval fallback).
- The stage has two pages switched by the `.modes` pill (or key M): cue pads and metronome pads. Both share the same grid/paging/drag code via `LIST()`/`setList()`.
