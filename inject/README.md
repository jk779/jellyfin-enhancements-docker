# Jellyfin injected enhancements

`playlist-menu.js` replaces the item playlist dialog with a compact checked popover, exposes the same popover from a player bookmark button, and keeps the exact `Legacy playlist overlay` entry available for the native editor. Requests use Jellyfin's current `Authorization: MediaBrowser ...` header through the logged-in web client's `ApiClient`, including Jellyfin 12.

Playlist membership is read from every accessible playlist page. Additions use the media item ID; removals use every matching `PlaylistItemId`, so duplicate entries are removed together. Each mutation is verified with a fresh playlist read. Permission failures and ambiguous mutations leave the row disabled until the menu is reopened.

`player-navigation.js` adds previous/next controls after a direct play action captures the current visible, non-filtered video cards. It also starts the next captured item when the active video naturally ends, unless Repeat One or a native queue is active. While the visible custom controls are usable, unmodified `P` and `N` keys invoke previous and next; text-entry fields, IME composition, repeats, and modified shortcuts are ignored. It does not wrap and stays hidden when Jellyfin exposes a native queue, shuffle playlist, or no compatible playback manager. The context is session-scoped and expires after 30 minutes. The controls depend on Jellyfin's current webpack playback manager and may need adjustment after a major web-client update.

`player-fps-boost.js` adds an **FPS** button next to the native player settings. It offers Off and five Framegen quality levels for interpolation toward 60 fps. **Shift+D** or the Diagnostics menu option toggles the overlay. Both preferences are saved per browser. Local playback needs a secure context with WebGPU and video frame callbacks. The original video remains the playback and audio clock, so interpolation adds a small picture delay shown in diagnostics. Native captions, native picture-in-picture and video-only fullscreen use the native picture.

`player-zoom.js` adds a **Video zoom** toggle next to the native player settings. It offers 1×–8× pointer-centered wheel zoom, bounded drag panning, and a live overview that shows the crop and offers a 1× reset. The focused picture accepts `+`, `−`, the arrow keys, and `0`. The native picture and FPS canvas share the same crop. Browser-painted captions, ASS and bitmap subtitles, native picture-in-picture, and video-only fullscreen use the unzoomed picture.

`touch-thumbnail-play.js` changes the native action on non-folder video thumbnails from `link` to `resume`. Jellyfin's own shortcut handler then starts the normal playback flow, including resume position and playback navigation, while the title link remains available for the details view. Nested controls and dynamically rendered cards retain their native behavior.

`video-card-widescreen.js` changes non-folder video cards from Jellyfin's square card and padder classes to its backdrop classes, giving thumbnails a 16:9 layout while retaining native image, title, and playback behavior.

These scripts are loaded by the Caddy HTML replacement. Caddy serves the HTML
entrypoints and `/inject/*` with strict no-cache headers (`no-store, no-cache,
must-revalidate, max-age=0`, `Pragma: no-cache`, and `Expires: 0`) and removes
cache validators, while leaving normal caching for the rest of Jellyfin
unchanged. After deploying a change, a response cached under the previous
one-hour policy must contact the server once before the new policy can apply;
use a full page reload because SPA navigation does not reload the HTML
entrypoint. Rebuild the Caddy image and reload the Jellyfin web app after
changing these files.
