// In-game jukebox playlist.
//
// HOW TO ADD YOUR OWN MUSIC: drop audio files into `client/src/jukebox/music/`
// (mp3 / ogg / opus / m4a / flac / wav). They're auto-discovered at build time and
// appear in the jukebox in filename order — no code changes needed. For cover art,
// add an image with the SAME base name next to the track (e.g. `nightdrive.mp3` +
// `nightdrive.jpg`); png / jpg / jpeg / webp / gif are accepted. The track title is
// derived from the filename (underscores/dashes → spaces, Title Cased) — so just
// name the file nicely, e.g. `Daft Punk - Aerodynamic.mp3`.
//
// If the folder is empty, the jukebox falls back to the bundled themes so it always
// has something to play.

export interface JukeboxTrack {
  title: string;
  url: string;
  cover: string | null;
}

// Vite globs: eager URL imports so the files are emitted as hashed assets.
const audioMods = import.meta.glob("./music/*.{mp3,ogg,opus,m4a,flac,wav}", {
  eager: true,
  query: "?url",
  import: "default",
}) as Record<string, string>;
const coverMods = import.meta.glob("./music/*.{jpg,jpeg,png,webp,gif}", {
  eager: true,
  query: "?url",
  import: "default",
}) as Record<string, string>;

function baseName(p: string): string {
  return (p.split("/").pop() ?? p).replace(/\.[^.]+$/, "");
}

function prettify(name: string): string {
  return name
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

const covers: Record<string, string> = {};
for (const [p, url] of Object.entries(coverMods)) covers[baseName(p).toLowerCase()] = url;

const discovered: JukeboxTrack[] = Object.entries(audioMods)
  .sort(([a], [b]) => a.localeCompare(b))
  .map(([p, url]) => ({
    title: prettify(baseName(p)),
    url,
    cover: covers[baseName(p).toLowerCase()] ?? null,
  }));

// Bundled fallback (the existing public-folder themes) so a fresh checkout still
// has a working in-game playlist before the host adds their own files.
const FALLBACK: JukeboxTrack[] = [
  { title: "Do You Feel Real", url: "/music/doyoufeelreal.mp3", cover: null },
  { title: "Theme", url: "/music/theme.mp3", cover: null },
];

export const JUKEBOX_TRACKS: JukeboxTrack[] = discovered.length ? discovered : FALLBACK;
