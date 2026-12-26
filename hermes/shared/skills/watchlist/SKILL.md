---
name: watchlist
description: Use when viewing or changing Lampa lists (Позже, Закладки, own collections) or their upcoming releases.
---

Use discovered `mcp_watchlist_*` tools; never bypass them with terminal, browser, or direct HTTP. The lists are shared by the household and appear on every TV within about five minutes. Hide ids and raw JSON. Answer in the user's language with Russian list names.

## Lists

| Request | `list` |
|---|---|
| «Позже», «посмотреть потом» | `later` |
| «Закладки» | `bookmarks` |
| «Нравится» | `liked` |
| «История» | `history` |
| «Смотрю», «Просмотрено», «Запланировано», «Продолжение следует», «Брошено» | `watching`, `watched`, `planned`, `to_be_continued`, `dropped` (CUB Premium) |
| A named own list | `collection:<id>` from `list_overview` |

## What each list is for

- `later`: want to watch, not started. `bookmarks`: watching now. A title is in one of them, never in both.
- `liked`: favourites worth rewatching. `history` fills itself.
- Own collections are for a theme or an occasion («Новый год»), not for progress. A title there may also be in `later` or `bookmarks`. On TVs they are under «Коллекции» → «Мои коллекции».

| User says | Do |
|---|---|
| «добавь», «хочу посмотреть» | add to `later`; if it is already in `bookmarks`, leave it there and say so |
| «начали», «смотрим» | move from `later` to `bookmarks`; add to `bookmarks` if it was in neither |
| «досмотрели», «бросили» | remove from `bookmarks` and `later`; after «досмотрели» offer «Нравится» once |
| «сообщи о новых сериях», «скачай» | not a list: use `media` |

An explicitly named list wins over this table. For existing overlaps, show them and ask before changing. An unnamed list means `later`. Before the first use of a named own list, resolve it with `list_overview`; offer `create_collection` if it does not exist.

## Change

- Take the type and TMDB id only from `find_title`, `list_items`, or `release_calendar`; never from memory. Several plausible matches: ask with `clarify`, showing title, year, and film or series.
- Add, move, and remove one title without asking again when the request names it. Removing several titles: show the full set and get one confirmation first.
- `delete_collection` destroys the whole list: name it, state how many titles it holds, and wait for an explicit yes.
- Adding to `history` also records a viewing. Do it only when the user says they watched it.
- `already_there` and `was_not_there` are normal results. After an error that the change may have been applied, read the list before repeating.
- Sign-in errors need the owner: say that the CUB sign-in must be renewed.

## Upcoming

`release_calendar` covers titles in the built-in lists except `history` and `dropped`. It does not see titles that are only in a collection; say so instead of claiming there are no releases. For general premieres use `media_premieres` or `media_trending`, then `find_title` to add one here.

This skill only edits lists. Downloading and tracking belong to `media`.
