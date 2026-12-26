---
description: The built-in viewer for images and videos, the folder gallery, comment pins and drawing, the media file route, and Send to terminal.
order: 22
---

# Media View

Images and videos open in one viewer in Docs and Code. The viewer can zoom, pan, pin comments and draw. **View as gallery** in a folder menu shows all images and videos of a folder on one canvas, in a document tab. The path of that tab ends with a slash. **Send** puts the file paths, the comments and a picture with the marks in an agent terminal, without Enter. It works in every project with no setup. The phone is the main use case.

## Parts

| Part | Files |
|---|---|
| File route `/api/media/`, cookie, previews, folder list | `web/src/server/media/{http,session,preview,list,paths}.ts`, wired in `web/server.ts` |
| Byte ranges and cache validators, shared with mods | `web/src/server/lib/serve-range.ts` |
| tRPC `media.list`, `media.marks`, `media.editMarks`; table `mediaMarks` | `web/src/server/trpc/routers/media.ts`, `web/src/server/db/schema.ts` |
| Mark types, `media://` paths, URL builders, terminal text | `web/src/lib/{media,media-feedback}.ts` |
| Viewer, phone bars, marks, comments | `web/src/components/media/{media-viewer,file-media-viewer,media-stage,media-toolbar,phone-bars,media-comments}.tsx`, `use-viewport.ts`, `use-mark-tools.ts` |
| Gallery, its document tab and its page | `web/src/components/media/{gallery-tab,media-page,folder-media,media-gallery,gallery-canvas,gallery-item,gallery-panel,gallery-toolbar}.tsx`, `gallery-{layout,selection}.ts` |
| Send | `web/src/components/media/{use-send-media,use-media-target}.ts`, `render-picture.ts` |
| Folder menu | `web/src/components/file-tree-item-actions.tsx`; tab paths in `web/src/components/docs/doc-view.ts` |

## Files and security

`<img>` and `<video>` cannot send the token header, so the media route does its own checks. The browser asks `POST /api/media/session` with the token and gets a cookie. The cookie value is an HMAC of the Engy token, so the server stores nothing. The route reads files through the daemon (`FILE_READ_RANGE`), and the daemon checks the real path against the folder of the request. A thumbnail or a viewer file that fails to load gets a new cookie once.

In the `/open` folder browser and in claude-plans (`web/src/components/dir-browser.tsx`), an image opens in the same viewer from a data URI, not from the media route.

## Comments and drawings

Comments are comment threads with `documentPath` = `media://<absolute path>`, no workspace and plain text bodies. So one file has the same comments in Docs, Code and the gallery. A thread with a point is a numbered pin. A thread without a point is about the whole file.

Marks are stored in Engy, one row per file. Their points are fractions of the media size, and the file itself never changes. `media.marks` takes `{ documentPath, prefix? }`; with `prefix` it returns the marks of all files under a folder.

## Layout

The viewer and the gallery use the phone layout on a phone and in a pane narrower than 560 px (`useIsCompact`).

## Requirements

| ID | Requirement |
|----|-------------|
| FR-MEDIA-010 | WHEN a browser asks `/api/media/file` for an image or video in an allowed folder, the system SHALL read it through the daemon and send it with byte ranges and cache validators, SHALL let the browser keep a URL with a version, and SHALL answer `404` for a missing file and `503` without a daemon. |
| FR-MEDIA-020 | IF a media file request has no valid Engy token and no valid media cookie, a request to open a media session has no valid Engy token, or a media request comes from another site, origin or Host, THEN the system SHALL refuse it. |
| FR-MEDIA-030 | WHEN `POST /api/media/session` has a valid Engy token, the system SHALL set an `HttpOnly`, `SameSite=Strict` cookie for `/api/media` only (`Secure` behind https); the cookie SHALL stop working when the Engy token changes, `DELETE` on that path SHALL clear it and the browser cache of Engy, and sign-out SHALL send that `DELETE`. |
| FR-MEDIA-040 | IF the file is not an image or video by its extension, or the folder or the path of the request is not valid, or the real path is outside the folder of the request, outside the allowed roots or in `.git`, THEN the system SHALL refuse it. |
| FR-MEDIA-050 | The system SHALL send each media file with `nosniff` and a policy that runs no script and loads nothing, so an opened SVG is safe. |
| FR-MEDIA-060 | WHEN a request for an image has `preview`, the system SHALL send a small WebP, SHALL resize at most 3 images at once, and SHALL skip a waiting resize when the browser has left; IF the image is an SVG, is over 50 MB or cannot be resized, THEN it SHALL send the original. |
| FR-MEDIA-070 | WHEN the media of a folder is listed, the system SHALL return the images and videos of it and its subfolders with their change time, in natural order, skip dot folders, `node_modules` and subfolders it cannot read, and say when the list is cut at 2000 files, 1000 folders or depth 10; with `recursive: false` it SHALL list that folder only. |
| FR-MEDIA-100 | The viewer SHALL zoom at the pointer with the wheel, pinch and buttons, pan by drag, and have "fit" and "100%". |
| FR-MEDIA-110 | WHEN the user puts a pin on the media and writes a comment, the system SHALL save it as a comment thread at that place, with the time for a video. |
| FR-MEDIA-120 | WHEN the user draws with pen, arrow, box or text, the system SHALL save each edit in Engy at once, support undo and clear, and never change the file. Edits of two devices on one file SHALL both stay, and the other open pages SHALL show them. IF a save fails, THEN the drawing SHALL stay on screen and the system SHALL try again. A file SHALL have at most 500 marks; `media.marks` SHALL return the marks of one `documentPath`, or of all paths under it with `prefix`. |
| FR-MEDIA-130 | WHILE a video shows, the viewer SHALL show only the marks and pins of the current time (within 0.15 s). |
| FR-MEDIA-140 | WHEN the viewer has a list of files (the media of the same folder, or of the gallery), it SHALL go to the previous and next one with buttons and arrow keys. |
| FR-MEDIA-150 | WHEN the user opens an image or video in Docs or Code, the system SHALL show it in the viewer. |
| FR-MEDIA-160 | WHILE the viewer is on a phone or in a pane narrower than 560 px, it SHALL show a top bar (back, name, previous, next, comments, more) and a bottom bar with the tools, undo and Send. |
| FR-MEDIA-170 | WHILE a drawing tool is selected, one finger SHALL draw and two fingers SHALL zoom and pan; IF a second finger lands within 150 ms of the start of a line, or before the line is longer than 8 px, THEN the system SHALL drop that line. |
| FR-MEDIA-180 | WHEN the user swipes sideways with the pan tool on a touch screen while the media is at fit scale, the viewer SHALL go to the previous or next file. |
| FR-MEDIA-185 | WHEN the user double taps with the pan tool, the viewer SHALL zoom in at that point from the fit view, and SHALL go back to fit from a closer view. |
| FR-MEDIA-190 | WHILE a page shows a bar marked `data-bottom-bar` (the phone tool bar of the viewer, or the selection panel of the gallery), the system SHALL hide the floating shell terminal button. |
| FR-MEDIA-200 | WHEN the user picks "View as gallery" on a folder in a project or workspace, or "Open folder as gallery" in the viewer, the system SHALL open a document tab next to the other tabs of Docs or Code that shows the media of the folder in groups by subfolder. Closing that tab SHALL bring the other documents back. |
| FR-MEDIA-210 | WHEN one item is selected, the gallery SHALL show its comments and let the user add one; on a phone, after the user presses "Comment". |
| FR-MEDIA-220 | The gallery SHALL mark items that have open comments or drawings. |
| FR-MEDIA-230 | WHEN the user opens an item, the system SHALL show it in the viewer and keep the selection for the way back; the back button of the viewer and the Back of the browser SHALL both return to the gallery. |
| FR-MEDIA-240 | WHILE the gallery is on a phone or in a pane narrower than 560 px, it SHALL show 2 columns that fill the width, start at the top and scroll like a page. |
| FR-MEDIA-250 | WHEN the user taps an item on a touch screen, the gallery SHALL select it, and a second tap on the only selected item SHALL open it. |
| FR-MEDIA-260 | WHEN the user long presses an item, or presses "Select" in the phone layout, the gallery SHALL let each tap add or remove an item. |
| FR-MEDIA-270 | WHEN the user zooms the gallery so far that a preview has fewer pixels than the screen shows, the gallery SHALL load the original image, for at most 24 images, on a phone or touch screen only for the 4 images nearest to the middle and not at the start zoom; an image at 200% of its own pixels or more SHALL show hard pixels, like the viewer. |
| FR-MEDIA-280 | The system SHALL also have a gallery page at `/w/<workspace>[/projects/<project>]/media?dir=<folder>[&file=<path>]`, so an agent can give a link to a folder. |
| FR-MEDIA-300 | WHEN the user sends media, the system SHALL paste the file paths and the new comments of open threads without Enter; for a file with marks or pins it SHALL also make a PNG with the marks and pin numbers, store it with the terminal image upload and paste its path. |
| FR-MEDIA-310 | The numbers on the PNG SHALL match the numbers in the text. |
| FR-MEDIA-320 | WHEN the PNG is over the upload limit, the system SHALL make it smaller until it fits. |
| FR-MEDIA-330 | WHEN a video has marks or pins at several times, the system SHALL make one PNG for each time and name the time in the text. |
| FR-MEDIA-340 | The system SHALL mark the comments as sent only after the text went to an open terminal connection; IF there is no agent terminal, the paste fails or a drawing is not saved, THEN it SHALL show the reason and mark nothing as sent. |

## Sources

No prior knowledge found.
