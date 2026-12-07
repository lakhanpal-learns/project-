# Feature Matrix — Omegle / Monkey / Y99 vs VibeChat

_Last updated: 2026-12-07 · Status reflects code in this repo, not the roadmap._

**Reference values are qualitative**, based on public product behavior. Omegle ceased operations in Nov 2023; its column reflects its last public product. Y99 is the UX reference, not a live-video benchmark. References are not audited vendor specs.

**Status key:** **Done** = verified end-to-end · **Partial** = exists with important gaps · **In progress** = requirements accepted/spec written, code not landed (do not demo as shipped) · **Planned** = on the roadmap · **Not planned** = intentionally out of scope.

> **Important:** every new Y99 item below is **In progress**, not shipped. The detailed requirements/acceptance criteria are in [`Y99_UX_SPEC.md`](./Y99_UX_SPEC.md).

---

## Matrix

| Capability | Omegle | Monkey | Y99 | VibeChat | Status | Notes / gap |
|---|---|---|---|---|---|---|
| **1:1 live video** | Yes | Yes | Partial (chat-first) | Yes | **Done** | P2P WebRTC; STUN only, no TURN |
| **1:1 text chat** | Yes | Yes | Yes | Yes | **Done** | 500/1000-char caps; no history |
| **Basic interest tags** | Yes | Yes | Yes | Partial | **Partial** | 12 presets, max 5 selected; client/server mismatch ("Photography") |
| **Interest-match toggle** | No | Partial | Yes | In progress | **In progress** | Default on; off = random immediately, saved tags kept |
| **Saved vs enabled tags (10 / 5)** | No | Partial | Yes | In progress | **In progress** | Up to 10 saved, max 5 enabled; disabling never deletes |
| **Custom tags (≤24 chars)** | No | Partial | Yes | In progress | **In progress** | Trim, case-insensitive dedupe, profanity filter |
| **Wait before random (5s–1h / Forever)** | No | No | Yes | In progress | **In progress** | Default 30s; 9 options; server-owned deadline |
| **Shared-first + both-willing relax** | Partial | Partial | Yes | In progress | **In progress** | Shared tags first; random only when both willing; Forever never relaxes; no tags = immediately willing (not a partner-wait bypass) |
| **Next / Stop** | Yes | Yes | Yes | Yes | **Done** | Next re-queues; Stop leaves |
| **Mic / cam toggles** | Yes | Yes | Yes | Yes | **Done** | `track.enabled`; no device picker |
| **Text-only mode** | Yes | No | Yes | Partial | **Partial** | Camera-denied fallback + bot; no explicit Text-mode button |
| **Bot text mode** | No | No | No | Partial | **Partial** | Standalone script; scripted, non-explicit, camera off; local loopback bot is owner-exempt |
| **Chat search** | No | Partial | Yes | In progress | **In progress** | Local/session filter over titles, rooms, previews |
| **Tabs All / People / Rooms / Unread** | No | Partial | Yes | In progress | **In progress** | Counts + empty states; active tab preserved |
| **Recent 1:1 conversations** | Partial | Yes | Yes | In progress | **In progress** | v1 is session-only; no reconnect after disconnect |
| **Interest rooms + unread badges** | No | No | Yes | In progress | **In progress** | Public rooms; single-instance v1 |
| **Seeded rooms (6)** | No | No | Yes | In progress | **In progress** | Music, Gaming, Movies, Travel, Anime, Tech |
| **Create custom room** | No | Partial | Yes | In progress | **In progress** | 3–32 chars, unique, 50-room cap, no password |
| **Group view (members / typing / moderated text / leave)** | No | No | Yes | In progress | **In progress** | Text-only rooms; room report tools Phase 3 |
| **Room message / history persistence** | No | Yes | Yes | Planned (P2) | **Planned** | v1 messages are in memory; lost on restart |
| **Multi-instance rooms** | n/a | Yes | Yes | Planned (P2) | **Planned** | v1 is single-instance only; cross-instance split-brain is a known limitation |
| **Private / password rooms** | No | Partial | Partial | No | **Not planned (v1)** | Public rooms only; revisit after accounts |
| **18+ gate** | Weak | Yes | Partial | Partial | **Partial** | Client-side localStorage only; server bypass is a launch blocker |
| **Age verification (ID/DOB)** | No | Partial | Unknown | No | **Not planned (v1)** | Self-declaration only; legal review required |
| **Text moderation** | Minimal | Yes (AI-assisted) | Partial | Partial | **Partial** | 14-word substring filter; no ML; false positives; room filter not built |
| **Video / audio moderation** | No | Yes | Partial | No | **Planned (P3)** | No classifier or human review yet |
| **Report / ban** | Partial | Yes | Yes | Partial | **Partial** | Report records IP; manual admin IP ban; no auto-ban; in-memory |
| **Per-user block list** | No | Yes | Yes | No | **Planned (P2)** | No "never match again" yet |
| **Owner device protection** | n/a | n/a | n/a | Yes | **Done** | Loopback + `OWNER_IPS`; report disabled/ignored; admin ban rejected |
| **Accounts / social login** | No | Yes | No | No | **Planned (P2)** | Anonymous-first; optional Google/Apple later |
| **Persistence (bans/reports/accounts)** | No | Yes | Partial | No | **Planned (P2)** | Everything resets on restart today |
| **Mobile** | Web | Web + iOS | Web | Partial | **Partial** | Responsive at 980px; sidebar drawer/PWA/app not built |
| **TURN** | Yes | Yes | n/a | No | **Planned (P4)** | STUN only; strict NAT fails |
| **Analytics** | Internal | Internal | Internal | No | **Planned (P4)** | Only in-memory admin counters |
| **Admin monitoring** | Internal | Internal | Internal | Partial | **Partial** | Stats, live connections/geo, reports, bans; no content/room review or persistence |
| **Admin bot control** | n/a | n/a | n/a | No | **Planned (P1)** | Bot runs manually via `node scripts/bot.js` |
| **Language / region filter** | Partial | Partial | Yes | No | **Planned (P6)** | Interests only |
| **Tests / CI** | n/a | n/a | n/a | Partial | **Partial** | Manual `smoke.js`; no CI, no acceptance suite |

---

## Snapshot

| Status | Features |
|---|---|
| **Done** | 1:1 video (P2P/STUN), 1:1 text, Next/Stop, mic/cam, owner protection |
| **Partial** | Basic interests, text-only fallback, bot, 18+ gate, text moderation, report/ban, admin, mobile, tests |
| **In progress** | Interest toggle/saved/custom/wait, both-willing semantics, sidebar search/tabs/recents, rooms/group view |
| **Planned** | Room persistence/multi-instance, video moderation, block list, accounts, general persistence, TURN, analytics, language, tests/CI, admin bot control |
| **Not planned (v1)** | Private/password rooms, age verification, group video, explicit content |

---

## Parity decisions

- **Keep from Omegle:** one-click Start, instant Next, anonymous default.
- **Keep from Monkey:** 18+ positioning, report/ban affordances, optional account layer later.
- **Keep from Y99:** chat-first sidebar, search/tabs, recent conversations, interest rooms, unread badges, mobile-first spacing.
- **Deliberately change:** anonymous-first (accounts optional), server-enforced age gate, no explicit content, scripted non-explicit bot, public-only rooms in v1, owner device never reportable/bannable.
- **Do not copy:** Omegle's unmoderated video reputation; Y99 photo/video sharing without moderation; Monkey's forced social login.
- **Honest gaps:** no TURN, no native app, no video/audio moderation, no persistent accounts/history, no room multi-instance support, no analytics beyond admin counters.

---

## Known limitations (Y99 scope)

- **All Y99 features are In progress.** No sidebar/room code has landed yet.
- **Conversation history is session-only** in v1; reloading loses 1:1 transcripts and unread state. No reconnection to a disconnected stranger.
- **Rooms are in-memory and single-instance** in v1; server restart loses rooms/messages, and users on different app instances do not share rooms.
- **No accounts and no password/private rooms yet.** Rooms are public; guest identities are ephemeral.
- **No group video.** Rooms are text-only; video remains 1:1.
- **The 18+ gate is still client-side.** Clearing localStorage or connecting directly via Socket.io bypasses it; rooms cannot be treated as safe until Phase 1 server enforcement lands.
- **Text is relayed, not end-to-end encrypted.** The server can see messages for moderation; do not claim E2E privacy.
