# Accessibility audit — Stage 11 (2026-10-07)

Android emulator (Pixel, 1080×2400, 420 dpi, API 36), debug build of `doc-vault-mobile` (fixes in commit `1c4eecd`). Method:
1. An automated sweep of every main screen (from the UI tree): every control has a label, and touch targets are at least 48 dp.
2. TalkBack focus order derived from the accessibility tree.
3. Live TalkBack on the emulator.
4. 200 % font size on every tab and the main flows.
5. WCAG contrast for every token pair, in both themes.

Screens: Library (and select mode), Search, Document, Add sheet, Research notes, Categories (and edit, category), Ask, Conversation, Profile, Privacy, Sign-in methods, Notifications.

## Fixed

| # | Problem | Who it affects | Fix |
|---|---|---|---|
| A11-1 | **Settings switches had no label.** TalkBack read "Switch, off" with no context. Affected: screen lock, upload on mobile data (Profile and the upload queue), notification switches. | TalkBack, Switch Access | The whole row is one `toggleable` control (Role.Switch): it reads title, detail and state, and the row is the touch target. |
| A11-2 | **Library cards were read twice, with fragments.** The header's merged description was a separate stop from the clickable card, which also read the summary, "bullet", key points and tags. | TalkBack | One stop per card, carrying one complete sentence: type, pages, date, status, summary, key points, tags, suggested category. The drawn text is hidden from TalkBack. Review, Retry and Pause stay their own stops. Tested in `CategoryTreeTest`. |
| A11-3 | **200 %: Ask's scope tabs clipped** "All documents" and "One document" to "All" and "One". | Large text | Above 1.5× the three tabs stack, full width; below that they wrap, never clip. |
| A11-4 | **200 %: bottom-bar label broke** ("Categorie / s"). | Large text | Labels stay on one line and stop growing at 1.5×. Icons and TalkBack still name each tab. |
| A11-5 | **200 %: PDF badge wrapped** inside the fixed thumbnail. | Large text | The badge text stops at 1.3×. The type is repeated at full size in the meta line, and the badge is hidden from TalkBack. |
| — | Suggestion row text touched the tint edges at large sizes. | Large text | Vertical padding. |

## Passed

- **Labels:** no unlabeled controls on any screen after A11-1. Icon buttons (Back, Search, Add documents, send, thumbs) have descriptions.
- **Touch targets:** none under 48 dp. The only flags were controls cut off at the scroll edge.
- **Focus order (Library):** heading → count → Select → Search → Research notes → each card (then its Review) → Add → tabs. Headings are marked; the selected tab is announced.
- **200 % font:** every screen reflows and scrolls. The Add sheet expands to show all three sources; search results, the conversation and Profile wrap without clipping.
- **Contrast:** every text/background token pair meets 4.5:1 and every UI boundary meets 3:1, in light and dark. `TokenContrastTest` now also covers the file badges and the Review button on its tint.

## Limits

- **TalkBack ran live on the emulator** and focused labeled elements (the Library heading, Back). The emulator ignores injected swipes and TalkBack's keyboard shortcuts, so the full walk-through was derived from the accessibility tree that TalkBack reads, not swiped by hand. A two-minute manual swipe-through on a real phone would close this gap.
- **iOS (VoiceOver, Dynamic Type):** not audited. There is no simulator on this Intel Mac; this is due once the iOS app can run.
- **Emulator state:** the font scale is back to 100 % and TalkBack is off. TalkBack's own notification permission on the emulator was set to "don't allow".
