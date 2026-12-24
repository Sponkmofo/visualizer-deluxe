# Visualizer Deluxe

Turns one song into a music-player video, entirely in the browser. Drop a song, check the text, pick a format and a style, render, then share or download. Songs, covers and videos never leave the device.

| Format | Styles |
| --- | --- |
| 3:4, 9:16, 9:16 on a phone | Player, Full cover, Fluted glass |
| 1:1 | Record, Full cover, Fluted glass |
| 16:9 | Gallery wall, Open spectrum, Full cover, Fluted glass |

Input: MP3, M4A/AAC, FLAC, WAV, Ogg, Opus.

Works in current Chrome, Edge and Safari, on computers and phones. If a song has no cover, its artist and album (or title) are sent to Apple Music and MusicBrainz to find one. That is the only outside request. Without a cover, the video shows a plain record.

## Development

```
npm install
npm run dev      # local server
npm run build    # type-check and build to dist/
```

Every push to `main` is built and published by `.github/workflows/deploy.yml` (repository settings: Pages, Source: GitHub Actions).

| Folder | What it does |
| --- | --- |
| `src/audio` | decoding, silence trimming, spectrum analysis, preview playback |
| `src/render` | colours, layouts, drawing; the preview and the export share it |
| `src/export` | encoding to MP4 in a worker |
| `src/cover.ts`, `src/tags.ts` | cover search, song tags |

The site's name is set in `src/config.ts` and `index.html`.

## Credits

[Mediabunny](https://mediabunny.dev) and its AAC encoder (MPL-2.0, built on FFmpeg), [music-metadata](https://github.com/Borewit/music-metadata) (MIT), [Inter](https://rsms.me/inter/) and Noto Sans JP, KR and SC (SIL Open Font License, see `public/licenses`).
