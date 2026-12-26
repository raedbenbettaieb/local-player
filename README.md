# Local Player: YouTube-style local video player for Windows

A free desktop video player that plays the video files on your PC with the look, controls and keyboard shortcuts of the YouTube player. It works offline.

- Playback speed from 0.25x to 4x, and 2x while you hold Space or the mouse button
- The same keyboard shortcuts as YouTube: `←` / `→` skip 5 seconds, `J` / `L` skip 10, and `?` lists the rest
- Preview pictures on the progress bar, miniplayer, sleep timer, stable volume and ambient mode
- Resumes videos where you stopped, and autoplays the next video in the folder
- Loads `.srt` and `.vtt` subtitles with the same name as the video, or drop a file on the player

## Install

1. Download the zip from the [latest release](https://github.com/raedbenbettaieb/local-player/releases/latest) (Windows, 64-bit).
2. Right-click it, choose **Extract All**, and open `Local Player.exe` in the extracted folder.
3. To open videos with it from File Explorer, click **Set as default player** on the start screen.

Windows may warn about an unknown publisher, because the app is not signed. Keep the whole folder together; if you move it, click **Set as default player** again.

## Build from source

You need Windows and [Node.js](https://nodejs.org) 22.12 or later. In the project folder, run:

```
npm install
npm run build
```

The app is created in `dist\Local Player-win32-x64`. To run it without building, use `npm start`.

## Supported files

MP4, M4V, MKV, WebM, MOV, OGV and 3GP. Sound in AC3 or DTS format (some MKV films) is not supported.

---

This is an independent project. It is not affiliated with or endorsed by YouTube or Google.
