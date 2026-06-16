# Jukebox music

Drop your in-game background tracks **in this folder** and they show up in the
jukebox automatically — no code changes.

- **Audio:** `.mp3`, `.ogg`, `.opus`, `.m4a`, `.flac`, `.wav`
- **Cover art (optional):** an image with the **same base name** as the track,
  e.g. `nightdrive.mp3` + `nightdrive.jpg`. Accepts `.jpg` `.jpeg` `.png` `.webp` `.gif`.
- **Title:** taken from the filename (`_`/`-` become spaces, Title Cased). Name the
  file how you want it displayed, e.g. `Daft Punk - Aerodynamic.mp3`.

Tracks are sorted by filename. The **host** controls playback for everyone (skip /
previous / play-pause); everyone hears the same track.

If this folder is empty, the jukebox falls back to the bundled themes in
`client/public/music/`.

> Files here are bundled by Vite at build time. After adding files, the dev server
> picks them up on reload; for a production build run `npm run build`.
