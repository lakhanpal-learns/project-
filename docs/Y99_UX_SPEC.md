# Y99 Interest Matching & Chat Sidebar — In-Progress Spec

_Status: **In progress** (requirements accepted 2026-12-07; no implementation landed)._

> **Rule:** every item in this document stays **In progress** until the code is merged **and** the acceptance criteria below pass. Do not describe these features as shipped in the README, marketing, or the feature matrix before then.

This spec is referenced by `docs/PLAN.md` and `docs/FEATURE_MATRIX.md`. If a mock or ticket conflicts with this document, this document wins until it is deliberately updated.

---

## 1. Interest matching settings

### 1.1 Controls

| Control | Requirement |
|---|---|
| **Enable interests match** | Toggle, default **on**. Off means active tags are ignored and the user is immediately willing to match randomly; saved tags are retained. |
| **Saved tags** | Up to **10** total saved tags (presets + custom). Saved tags can be enabled/disabled without deleting. Deleting is explicit and also disables the tag. |
| **Enabled tags** | Up to **5** enabled at once. Only enabled tags are sent to the matching service. |
| **Custom tags** | Allowed; **1–24 characters** after trimming. Reject empty/whitespace-only and control characters. Case-insensitive duplicates are merged. Custom tags pass the profanity filter. |
| **Wait before random match** | `5s`, `10s`, `15s`, `30s`, `1m`, `5m`, `15m`, `1h`, `Forever`. Default **30s**. |
| **Waiting state** | Show a countdown/status (`Searching for shared interests…` / `Waiting for a random match…`) and a Cancel/Stop action. |
| **Settings changes while queued** | Re-enqueue with the new settings and reset the wait timer; countdown updates immediately. If this cannot be supported, disable settings while queued. |

### 1.2 Data model

```ts
type WaitChoice = 5000 | 10000 | 15000 | 30000 | 60000 | 300000 | 900000 | 3600000 | 'forever';

interface InterestSettings {
  enabled: boolean;          // default true
  savedTags: string[];       // <= 10, client-side in v1
  enabledTags: string[];     // subset of savedTags, <= 5, sent to server
  wait: WaitChoice;          // default 30000
}

interface QueueEntry {
  socketId: string;
  activeTags: string[];      // enabledTags if enabled === true, else []
  enqueuedAt: number;
  willingAt: number | null;  // enqueuedAt + wait; null when wait === 'forever'
}
```

- Canonical tag key is lowercase, trimmed, and whitespace-collapsed; preserve the display label separately.
- `enabledTags` must always be a subset of `savedTags`; enabling a sixth tag or saving an eleventh is rejected with a visible message.
- **v1 storage:** browser `localStorage` for saved tags/settings. Phase 2 syncs settings to the account/device record.
- **Privacy:** disabled/saved-but-unused tags stay on the device; do not send them to the server or other users.

### 1.3 Matching semantics (server-enforced)

1. **Shared interests first.** Compute the intersection of both users' **active** tags. If it is non-empty, they are eligible immediately; pick the candidate with the highest overlap, tie-break by oldest `enqueuedAt`.
2. **Random fallback only when BOTH are willing.**
   ```text
   isWilling(entry) =
     entry.activeTags.length === 0 ? true :
     entry.willingAt === null    ? false :   // Forever
     now >= entry.willingAt
   ```
   - Toggle off or no enabled tags ⇒ `activeTags = []` ⇒ willing immediately.
   - `Forever` with at least one active tag is **never** willing for a random match.
3. **Never pair a willing user with an unwilling user for a random match.** Skip that candidate and keep both queued.
4. **No interests ⇒ instant random.** If either/both users have no active tags, they are immediately willing; pair on the next evaluation (subject to the other user also being willing).
5. **Forever never relaxes.** A Forever user with active tags can only match on a shared active tag. If both users are Forever and share nothing, they never match.
6. **Server clock wins.** `willingAt` is computed from server receive time; the client countdown is display only and cannot extend or bypass it.
7. **Timer lifecycle:** start on `find_match`; reset on `next`; clear on `stop`, report, disconnect, or successful match.
8. **Deadline wake-up:** when `willingAt` passes, the server must re-evaluate the queue (a timer, or a sweep at least every 1s) without waiting for a new user to enqueue. Otherwise two 30s users with no shared tag could wait forever.
9. **Camera denied does not affect matching.** The pair continues in chat-only mode with the same interest/wait semantics.
10. **Bot uses the same semantics.** No special matching bypass; only its service identity and report/ban handling differ.
11. **Long waits need heartbeat/TTL care.** A finite `1h` wait and a `Forever` wait must not be evicted by the current 1-hour Redis online TTL. Refresh `online`/`interests` keys with a heartbeat (≤60s) or use a TTL > 2h; clean stale queue entries.

### 1.4 Acceptance criteria

| ID | Given / When / Then |
|---|---|
| **AC-I1** | Both users have ≥1 shared enabled tag → they match before either wait deadline, and the match payload includes the shared tags. |
| **AC-I2** | No shared tag; both choose `30s` → they do **not** match at 29s; they match only after the later user's 30s deadline has elapsed, **without requiring a new user to enqueue** (timer/sweep wake-up verified). |
| **AC-I3** | No shared tag; A chooses `10s`, B chooses `1m` → they match after B's 1m deadline, not A's. |
| **AC-I4** | Neither user has enabled tags → they match immediately, regardless of wait setting. |
| **AC-I5** | A has saved tags but the toggle is off → A matches randomly immediately; saved tags remain in settings. |
| **AC-I6** | A toggle off, B `30s`, no shared tag → match only after B's 30s deadline. |
| **AC-I7** | A chooses `Forever` with tags and no shared candidate → A never gets a random match, even after a long wait. |
| **AC-I8** | A `Forever` with tags, B shares a tag → immediate match. |
| **AC-I9** | A `Forever`, B `30s`, no shared tag → they never match. |
| **AC-I10** | Save 10 tags, enable 5: the 6th enable and 11th save are rejected; toggling a tag off does not delete it; a 25-character custom tag is rejected; case-insensitive duplicates merge. |
| **AC-I11** | The wait selector exposes exactly the nine options; new users default to `30s`; an invalid value is rejected/falls back to `30s`. |
| **AC-I12** | Pressing Next resets the wait timer; Stop/report/disconnect removes the user from the queue and clears timers. |
| **AC-I13** | Changing settings while queued re-enqueues with the new snapshot and restarts the wait countdown. |
| **AC-I14** | Camera/mic permission is denied → matching still succeeds and the session continues chat-only; interest semantics are unchanged. |
| **AC-I15** | Under concurrent enqueues, the matcher never creates a random pair where either user is unwilling; tests cover the race. |
| **AC-I16** | Client clock manipulation or tampered `willingAt` does not change server-side eligibility. |
| **AC-I17** | A `1h` waiter remains matchable for the full hour; a `Forever` waiter is not evicted by Redis TTL while connected; stale entries are cleaned. |

### 1.5 Edge cases

| Case | Expected behavior |
|---|---|
| Toggle on, zero enabled tags | Immediately willing for random; pairs on the next evaluation once the other side is also willing (same as no interests). |
| Toggle off with 10 saved tags | Random immediately; tags preserved and restorable. |
| Shared tag is disabled by one side | Not shared; random fallback follows the both-willing rule. |
| Both Forever, no shared tag | Never match each other; UI must warn that this can wait indefinitely. |
| Forever + no tags | Treat as instant random; Forever only has meaning with active tags. |
| One 30s, one 1h, no shared | Pair only after 1h. |
| Next while waiting | Leave queue, re-enqueue, timer resets. |
| Settings changed while waiting | Re-enqueue with new settings; timer resets. |
| Custom tag profanity or impersonation | Rejected/filtered; no tag is sent to the queue. |
| Redis restart / stale queue | Entries without a live heartbeat are skipped/removed; no ghost matches. |
| Bot with no tags | Eligible random only when its human partner is also willing. |
| Camera denied | Chat-only; no impact on interest rules. |

### 1.6 Out of scope

- Gender, language, region, or age-range matching filters.
- Server-side tag moderation beyond the shared text filter and length/count limits.
- Guaranteed matches for `Forever`; it is a strict preference, not an SLA.

---

## 2. Y99-style sidebar

### 2.1 Layout

- Desktop: left sidebar (~280–320px), main chat/video area, sticky tab bar, search field, create-room action.
- Mobile: sidebar becomes a drawer with overlay, close button, and body-scroll lock; no horizontal overflow at 360px.
- The sidebar must never bypass the 18+ gate or the active session state.

### 2.2 Conversation list

| Element | Requirement |
|---|---|
| **Search chats** | Case-insensitive local filter over conversation title, participant label, room name, and last-message preview. Debounce ~150ms. Local/session data only; no server full-text search. Show a clear empty state. |
| **Tabs** | `All`, `People`, `Rooms`, `Unread`. All = people + rooms; People = 1:1 only; Rooms = rooms only; Unread = unread count > 0. Active tab survives list updates. |
| **Recent 1:1 conversations** | Created on a successful match; show a short ephemeral label (`Stranger · A1B2`), last message preview, relative time, and unread count. Do not imply the stranger can be re-messaged after disconnect. |
| **Unread badges** | Increment when a message arrives for a non-active conversation/room; clear on open. Tab counts derive from item unread counts. |
| **Empty/ended states** | “No chats yet”, “No unread chats”, “Stranger disconnected”. No fake presence or reconnect promises. |

### 2.3 Interest rooms and groups

- **Seeded rooms:** `Music`, `Gaming`, `Movies`, `Travel`, `Anime`, `Tech`. Stable IDs; created at server boot if missing; visible in the Rooms tab.
- **Custom rooms:** create-room form with a public name (3–32 printable characters after trim), optional topic (≤80 chars), profanity filter, case-insensitive uniqueness, reserved seeded names, max 50 custom rooms, rate limit 1 creation/minute/device. Creator auto-joins.
- **Join/leave:** opening a room joins it (or shows an explicit Join button); Leave removes membership. Seeded rooms are not auto-joined, so they do not create unread noise.
- **Group view:** room title/topic, member count/list, typing indicator, moderated text messages, system join/leave notices, Leave button. No video/audio in rooms in v1.
- **Moderation:** use the same text filter and message length/rate limits as 1:1 chat. Explicit messages are rejected for the sender and not delivered. Report/ban follows the existing global policy; a per-room report UI is Phase 3.
- **Unread:** increment for joined rooms when the room is not active; clear on open; badges shown in the list and Rooms tab.
- **Identity:** guest names are ephemeral (`Guest · X7K2`); no accounts required.
- **Owner:** the owner device cannot be reported or banned, in rooms as in 1:1.

### 2.4 Acceptance criteria

| ID | Given / When / Then |
|---|---|
| **AC-S1** | Typing in Search filters the visible list by title, participant, room name, and preview; clearing restores all items. |
| **AC-S2** | Switching All/People/Rooms/Unread shows only the correct items and preserves the selected tab on new messages. |
| **AC-S3** | A successful match creates a recent 1:1 entry with the correct label; incoming/outgoing messages update its preview and time. |
| **AC-S4** | An incoming message to an inactive conversation/room increments its unread badge and tab count; opening it clears both. |
| **AC-S5** | The six seeded rooms exist after boot; opening one joins it and shows its member list. |
| **AC-S6** | Room creation rejects blank/too-short/too-long/duplicate/reserved/profane names and the 51st room; a valid room is created and the creator joins. |
| **AC-S7** | Leaving a room removes the member from the list; other members see the system notice; the leaver can rejoin. |
| **AC-S8** | Typing in a room shows “X is typing…” only to current members and expires after ~2.5s. |
| **AC-S9** | An explicit message in a room is rejected for the sender and not delivered; a clean message is delivered to all current members. |
| **AC-S10** | At 360px the sidebar opens as a drawer, closes via overlay/close, locks background scroll, and has no horizontal overflow. |
| **AC-S11** | Reloading the page shows an empty/session-only conversation list and a visible “Session only” note; seeded rooms reappear if the server has not restarted; custom rooms are lost on server restart. |
| **AC-S12** | A user who has not passed the 18+ gate cannot open the sidebar, join a room, or send a room message. |
| **AC-S13** | Two tabs on the same server instance see the same room messages/membership; a second app instance is explicitly unsupported in v1. |
| **AC-S14** | The owner account never appears as reportable/bannable in the room UI; the admin ban API still rejects the owner IP. |

### 2.5 Known limitations (must be visible in docs and UI)

| Limitation | Effect | Planned |
|---|---|---|
| **Session-only conversation history** | Reload/device change loses recent 1:1 transcripts; no resume/reconnect | Phase 2 database |
| **In-memory rooms, single-instance** | Users on different app instances do not share rooms/messages; server restart loses rooms and messages | Phase 2 Redis/Postgres |
| **No accounts** | Guest identities only; settings/rooms do not sync across devices | Phase 2 |
| **No password/private rooms** | All rooms are public; anyone can join; no invite-only access | Not planned for v1 |
| **No group video** | Rooms are text-only; video remains 1:1 | Not planned for v1 |
| **No room admin roles** | Creator cannot kick/mute/ban; no room-level moderation | Phase 3 |
| **No server-side search** | Search only covers the current session’s loaded items | Phase 2 |
| **Text is relayed, not E2E encrypted** | The server can see room messages for moderation; do not claim E2E privacy | Phase 3 review |
| **Unread is session-local** | Not synced across tabs/devices; no push notifications | Phase 2 |

### 2.6 Rollout / definition of done

1. **Phase 1:** sidebar UI, in-memory rooms, text moderation reuse, responsive drawer, acceptance tests.
2. **Phase 2:** persist conversations/rooms/unread in Postgres; move room membership/messages to shared Redis/DB; remove the session-only and single-instance limitations.
3. **Phase 3:** room reporting/review, rate limits, creator/moderation tools.
4. **Phase 4:** load-test room fan-out and Redis failover; no split-brain rooms.
5. **Phase 5:** mobile drawer/room QA on iOS Safari and Android Chrome.

**Done only when:** every AC-I and AC-S test passes, the limitations above are either fixed or explicitly labeled in the UI/docs, and `FEATURE_MATRIX.md` is updated from **In progress** to **Done/Partial** with evidence.
