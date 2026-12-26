# Local Player

A Windows desktop app that plays the video files on your PC with YouTube-style controls. It works offline.

- Playback speed from 0.25x to 4x, and 2x while you hold Space or the mouse button
- The same keyboard shortcuts as YouTube: `←` / `→` skip 5 seconds, `J` / `L` skip 10, and `?` lists the rest
- Preview pictures on the progress bar, miniplayer, sleep timer, stable volume and ambient mode
- Resumes videos where you stopped, and autoplays the next video in the folder
- Loads `.srt` and `.vtt` subtitles with the same name as the video, or drop a file on the player

## Install

You need Windows and [Node.js](https://nodejs.org) 22.12 or later. In the project folder, run:

```
npm install
npm run build
```

Then open `dist\Local Player-win32-x64\Local Player.exe`. To open videos with it from File Explorer, click **Set as default player** on the start screen. Keep the whole folder together; if you move it, click that button again.

To run from source without building, use `npm start`.

## Supported files

MP4, M4V, MKV, WebM, MOV, OGV and 3GP. Sound in AC3 or DTS format (some MKV films) is not supported.
