# UniBuddy — The campus edition

A complete, separate React app that carries the homepage experiment’s ivory, forest-green, lime, Manrope, and photography direction through the whole UniBuddy experience. It includes a matching dark theme, controlled by the moon/sun button at the top right of both navbars.

Everything in this app lives inside `experiment-app/`. It does not import source files from the original app or change the original app’s browser storage.

## Run locally

Read [report.md](report.md) for verification, database setup, owner commands and deployment limits. Use Node 22.13+ and FFmpeg with libx264. Install with `npm ci`. Configure Google Workspace and the database before signing in. Start `npm run api` and `npm run dev` in separate terminals and open http://127.0.0.1:5174. Run `npm run check` for lint, tests and the production build.

## Routes

| Route | Experience |
| --- | --- |
| `/` | The original experimental homepage, with matching light and dark themes. |
| `/dashboard` | Junior campus dashboard, personal pass, recommended seniors, campus previews, and recent conversations. |
| `/mentors` | Search, topic/skill/college/year/availability filters, sorting, senior profiles, and connection requests. |
| `/connections` | Connected students, incoming requests, sent requests, discovery, and connection management for both roles. |
| `/messages` | Inbox, conversation search, new conversations, and incoming requests. |
| `/messages/:peerId` | Connected chat with multiline messages, emoji, and sent/seen states. |
| `/map` | The college-based OpenStreetMap map, category filters, campus places, reviews, sorting, and recentering. |
| `/stories` | The **original Instants-style swipe deck**, with its original layout, gestures, double-tap likes, video sound, comments/share/more sheets, and centered upload button. |
| `/senior` | Mentor workspace, availability, incoming requests, profile summary, and conversations. |
| `/profile` | Editable profile and live campus-pass preview for either role. |
| `/senior/profile` | The senior profile entry point. |

## Structure

- `server/` — API, database setup, owner commands, media worker and backups.
- `src/components/` — shared navigation, theme toggle, profiles, dialogs, and connection controls.
- `src/context/` — independent authentication, network, theme, and toast state.
- `src/pages/` — all complete app screens.
- `src/styles/` — the shared campus theme and dark-mode palette.
- `src/lib/` and `src/data/` — local storage, connection/message rules, filters, and sample catalogs.
- `public/experiment/` — the experiment’s original local photos, font files, and font license.
- `tests/` — regression tests for connections, messaging permissions, campus lookup, registration, route restoration, and directory filters.

Asset credits are in [ASSETS.md](ASSETS.md).
