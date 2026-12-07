# VibeChat — Product Plan & Current-State Audit

_Last updated: 2026-12-07 · Stage: pre-launch_

**Status key:** **Done** = verified in code and usable end-to-end · **Partial** = exists with important gaps · **In progress** = requirements accepted/spec written, code not landed; never describe as shipped · **Missing / Planned / Not planned** as labeled.

Companion docs: [`FEATURE_MATRIX.md`](./FEATURE_MATRIX.md) · [`Y99_UX_SPEC.md`](./Y99_UX_SPEC.md).

---

## 1. Product scope

**One line:** anonymous-first, 18+ random 1:1 video chat with Omegle-style matching, a Y99-style chat sidebar, and interest rooms.

**V1 in scope**
- 1:1 peer-to-peer video/audio, text chat, interest tags, Next/Stop, mic/cam toggles.
- Y99 sidebar: search, All/People/Rooms/Unread tabs, recent 1:1 chats, seeded/custom interest rooms, group text view.
- Interest settings: enable/disable matching, 10 saved tags / 5 enabled, custom tags (≤24 chars), wait-before-random selector (default 30s).
- 18+ gate, reporting, admin live monitoring and manual bans.
- Text-only fallback and a scripted, non-explicit text bot.

**Later:** optional accounts, persistence, stronger moderation, TURN, PWA/native apps, growth features.

**Out of scope:** explicit content, unmoderated video, group video/live streams, private/password rooms (v1), photo sharing, dating profiles, payments, and any claim of "fully moderated" or "AI video moderation" before it exists.

**Current focus:** Y99 interest settings + sidebar/rooms. Full requirements, edge cases, and acceptance criteria live in [`Y99_UX_SPEC.md`](./Y99_UX_SPEC.md). **All of it is In progress and not in the codebase yet.**

---

## 2. 18+ and safety policy (explicit)

- **Age gate:** users must confirm 18+ before starting. Today this is a client-side modal backed by `localStorage`; it is **not yet enforced by the server**. Clearing storage or connecting directly via Socket.io bypasses it. Server-side enforcement is a launch blocker and applies to 1:1 chat, sidebar, and rooms.
- **No explicit content:** no nudity or sexual content in video, text, 1:1 chat, or room chat. Explicit text is rejected and reported. Users are asked to report abuse.
- **Moderation & reporting:** the report button records the partner's IP and disconnects the reporter; admins review and ban manually. There is **no auto-ban, no video/audio moderation, and no human review queue yet**. Room messages must use the same filter, but room-level report tools are not built.
- **Bot:** text-only, scripted ("hi hlo", "m or f ?", female/male), camera stays off, and it must remain non-explicit. Its messages pass through the same text filter. The current bot is a standalone script, not a server-managed feature; a bot on loopback is treated as the owner and is therefore **not reportable/bannable** — a policy gap to fix.
- **Owner device:** loopback and `OWNER_IPS` can never be reported or banned. The report button is disabled for the owner, the server ignores owner reports, and the admin ban API rejects owner IPs. Reporting the owner is silently ignored (no error shown to the reporter), in 1:1 and rooms.
- **Privacy:** 1:1/room text is relayed by the server, not end-to-end encrypted; moderation requires visibility. Do not claim E2E privacy.
- **Enforcement stance:** publish Terms, Privacy, and Community Rules; do not advertise "safe video" or "fully moderated" until Phase 3 ships.

---

## 3. Current-state audit

| Area | Status | What actually exists | Missing / next |
|---|---|---|---|
| Matchmaking | **Done** | `MatchService` in-memory queue; optional Redis shared queue; shared-interest preference; Start/Next/Stop | Both-willing relax, atomic queue, long-wait TTL, region/language |
| WebRTC media | **Partial** | P2P `RTCPeerConnection`, two Google STUN servers, mic/cam `track.enabled` toggles, fullscreen | TURN, device picker, reconnect, connection stats |
| Text chat | **Done** | Socket relay, 500-char client / 1000-char server cap, typing indicator, explicit-text rejection | History, timestamps, per-socket rate limits |
| Interests (current) | **Partial** | 12 server-whitelisted tags, max 5 selected, localStorage persistence, shared tags shown | Client list includes "Photography" which the server silently drops; no toggle/wait/custom tags |
| Interest settings + wait semantics | **In progress** | Spec only: toggle, 10 saved/5 enabled, custom ≤24, wait selector, shared-first/both-willing rules | UI, server deadline fields, tests; see spec |
| Text-only | **Partial** | Camera/mic denial falls back to text; remote camera-off overlay after 3.5s; bot is text-only | Explicit "Text" mode button; audio-only mode |
| Bot text mode | **Partial** | `scripts/bot.js` joins queue, sends "hi hlo" / "m or f ?", replies female/male, re-queues | Server-managed process, admin toggle/status, reportable identity, age gate, no manual `node` run |
| Y99 sidebar | **In progress** | Spec only; current UI is one chat panel with no conversation list | Search, tabs, recents, unread, create-room, group view |
| Interest rooms / groups | **In progress** | Spec only; no room code exists | Seeded/custom rooms, members, typing, moderated text, leave |
| Room persistence / multi-instance | **Missing** | Rooms do not exist; current matching is single-instance or Redis-shared, but no group state | Phase 2 DB/Redis; v1 rooms will be session-only and single-instance |
| 18+ gate | **Partial** | Modal, localStorage flag, 18+ badge/footer | Server enforcement, legal pages, real age assurance (jurisdiction-dependent) |
| Moderation | **Partial** | 14-word substring filter; blocks message and records a report; notifies partner | Video/audio moderation, ML/API, false positives ("document", "cocktail"), room moderation |
| Report / ban | **Partial** | Report records partner IP with fixed reason; disconnects reporter; admin manual IP ban/unban | Auto-ban threshold, report categories, evidence, persistence, appeals, device-level bans |
| Owner protection | **Done** | Loopback + `OWNER_IPS`; report disabled/ignored; admin ban rejected | Silent-ignore UX; bot loopback inherits owner exemption |
| Admin dashboard | **Partial** | Token login; stats, live connections + geo, reports, ban list, ban/unban; 3s polling | Persistence, roles, audit log, content/room review, bot control, output escaping |
| Accounts | **Missing** | None | Optional OAuth, profiles, deletion/export |
| Persistence | **Missing** | All bans, reports, counters, chat state are in memory | Database; survive restarts and scale across instances |
| Scaling | **Partial** | Redis adapter + shared queue; Docker/Nginx multi-app config | Queue race conditions, room state, Redis HA, load tests, graceful drain |
| TURN | **Missing** | STUN only (Google) | Managed TURN, short-lived credentials, relay mode |
| Analytics / observability | **Missing** | `morgan`/console logs, `/api/health`, in-memory counters | Sentry, metrics, product events, retention cohorts |
| Mobile | **Partial** | Responsive breakpoint at 980px, viewport meta | Sidebar drawer, PWA, app-store build, device QA |
| Tests / CI | **Partial** | `npm run typecheck`, manual `scripts/smoke.js` | CI, unit/integration/e2e, matching and moderation corpus |
| Deployment | **Partial** | Dockerfile, compose, Nginx, Render/Railway docs, healthcheck | HTTPS/secrets policy, cold-start plan, backups |

**Bottom line:** the anonymous 1:1 MVP core is real — matching, P2P video, moderated text, admin, and a bot demo work. The new Y99 interest/sidebar/rooms scope is **design-only right now**. The platform is **not public-launch-ready**: the 18+ gate is bypassable, moderation is text-only and fragile, state is lost on restart, there is no TURN, and there is no mobile app.

---

## 4. In-progress requirements (summary)

### 4.1 Interest matching settings

- **Toggle:** "Enable interests match" (default on). Off = random immediately; saved tags are kept.
- **Tags:** up to **10 saved**, max **5 enabled**; enabling/disabling never deletes; custom tags **1–24 chars**, case-insensitive dedupe, profanity-filtered.
- **Wait selector:** `5s`, `10s`, `15s`, `30s`, `1m`, `5m`, `15m`, `1h`, `Forever`; default **30s**.
- **Semantics:** shared active tags match first (highest overlap, oldest tie-break); random fallback only when **both** users are willing (toggle off, no active tags, or wait elapsed); `Forever` never relaxes; no active tags = immediately willing (pairing still needs the partner willing); server clock owns deadlines.
- **Edge cases:** no shared tag + both 30s → after the later deadline; Forever + no shared → never; one off + one 30s → after 30s; camera denied → chat-only with unchanged matching; 1h/Forever must survive Redis TTL via heartbeat.

### 4.2 Y99 sidebar and interest rooms

- **Sidebar:** search chats, tabs `All / People / Rooms / Unread`, recent 1:1 conversations, unread badges, mobile drawer.
- **Rooms:** seeded `Music`, `Gaming`, `Movies`, `Travel`, `Anime`, `Tech`; custom room form; join/leave; members, typing, moderated text.
- **Current limitations (must be stated in UI/docs):** conversation history is **session-only**; groups are **in-memory and single-instance**; **no accounts/password rooms**; no group video; room state is lost on server restart.
- **Acceptance criteria and edge cases:** see [`Y99_UX_SPEC.md`](./Y99_UX_SPEC.md) (AC-I1…I17, AC-S1…S14). None pass yet because no code has landed.

---

## 5. Roadmap

### Phase 1 — Polish + Y99 shell (now, 2–3 weeks)

- [ ] Implement interest settings UI: toggle, 10 saved/5 enabled, custom tags ≤24, wait selector with default 30s, countdown/cancel.
- [ ] Implement server matchmaking semantics: shared-first, both-willing random fallback, Forever, no-tags immediate eligibility, server deadlines, deadline wake-up/sweep, heartbeat/TTL; add AC-I tests.
- [ ] Build the Y99 sidebar: search, All/People/Rooms/Unread tabs, recent 1:1 list, unread badges, mobile drawer.
- [ ] Build rooms v1: six seeded rooms, create-room form/validation, join/leave, members, typing, moderated text; label session-only/single-instance.
- [ ] Enforce the 18+ gate server-side; add Terms/Privacy/Rules; apply filter + rate limits to 1:1 and room chat.
- [ ] Managed bot (`BOT_ENABLED` / `BOT_COUNT`, admin start/stop/status, non-owner identity, reportable/bannable); mobile + admin security pass.

**Exit criteria:** every AC-I and AC-S test passes; shared-tag pairs match before timeout; no-shared-both-30s pairs only after both deadlines; Forever never random; no-tags users are immediately eligible but never bypass a partner's wait; camera-denied sessions are chat-only; sidebar/rooms work on one instance with limitations labeled; clearing localStorage cannot bypass the gate; bot is reportable; no 360px overflow; no admin XSS.

### Phase 2 — Accounts & persistence (3–5 weeks)

- [ ] Managed Postgres + migrations: users/devices, interest_settings, conversations, messages, rooms, room_members, unread, blocks, reports, bans, audit_events, bot_runs.
- [ ] Anonymous-first device ID + optional Google/Apple login; sync interest settings and room membership; no login wall for chatting.
- [ ] Persist 1:1 history, room messages, room membership, and unread counts; remove the session-only limitation.
- [ ] Move room state to Redis/Postgres for multi-instance and restart safety; atomic membership and message fan-out.
- [ ] Per-user block list, account deletion/export, admin roles and append-only audit log.

**Exit criteria:** reload/restart preserves conversations, rooms, bans, reports, unread; cross-instance users share rooms without split-brain; a blocked pair is never rematched; deletion removes PII; admin actions are attributable.

### Phase 3 — Moderation (3–5 weeks)

- [ ] Text moderation API/ML for 1:1 and rooms, confidence thresholds, local filter fallback, appeal path.
- [ ] Room report category + review queue; auto-ban thresholds (e.g. 3 unique reports/24h → 24h device+IP ban); owner protection preserved.
- [ ] Client-side NSFW blur plus server-sampled frame review (consent, retention policy); no real-time video moderation claim.
- [ ] Admin content/room review UI with report context; no raw video retained by default; audit log.
- [ ] CSAM/illegal-content escalation SOP, legal review, transparency page, room spam/rate-limit controls.

**Exit criteria:** every report (1:1 and room) is triaged within 24h; auto-ban false positives under 1%; zero raw media retained by default; blocked-message precision ≥95% on a reviewed sample; room abuse controls tested.

### Phase 4 — TURN & scaling (2–4 weeks)

- [ ] Managed TURN (Metered/Twilio/Cloudflare) with short-lived credentials via `/api/ice`; optional relay-only mode.
- [ ] Atomic Redis matchmaking (Lua) + atomic room membership/fan-out; HA Redis with failover, timeouts, circuit breaker.
- [ ] Load test 500–1,000 concurrent sockets covering 1:1 matching and room fan-out; p95 match <2s; graceful drain.
- [ ] Sentry, structured logs, Prometheus metrics, uptime alerts, privacy-safe analytics.
- [ ] Cold-start mitigation (keep-alive/paid instance), status page, documented SLOs.

**Exit criteria:** ≥95% connection success on restrictive NAT; p95 match <2s at target load; room message fan-out p95 <500ms; Redis failover causes no visible outage or split-brain rooms; alerts fire on error spikes; TURN cost per 1,000 sessions is known.

### Phase 5 — Mobile & store (4–6 weeks)

- [ ] PWA: manifest, service worker, install prompt, offline shell, optional push.
- [ ] Capacitor (or React Native) wrapper with camera/mic permissions, safe areas, background handling.
- [ ] Store compliance: 18+ rating, UGC/room policy, moderation evidence, privacy policy, account deletion, report/block.
- [ ] Mobile drawer/sidebar/room QA and crash reporting on iOS Safari, Android Chrome, low-end devices.
- [ ] Staged release: TestFlight/internal track → production.

**Exit criteria:** PWA installs and passes core Lighthouse checks; app approved with an 18+ rating; crash-free sessions >99%; camera permission success >90%; sidebar/rooms usable one-handed at 360px.

### Phase 6 — Growth (ongoing)

- [ ] SEO landing pages by interest/language, share cards, wait-time estimates.
- [ ] Language/region filters and i18n for the top three languages.
- [ ] Public room discovery/trending (moderation-safe), funnel analytics (visit → start → match → first message → room join), retention cohorts, A/B tests.
- [ ] Referral/ambassador program and a live safety dashboard (report, ban, appeal, room-abuse rates).
- [ ] Monetization decision only after moderation and retention are proven.

**Exit criteria:** D1 retention +10% vs baseline; match-to-first-message ≥60%; organic traffic +20% MoM; report/room-abuse rate flat or declining as usage grows.

---

## 6. Known risks

| Risk | Impact | Mitigation |
|---|---|---|
| **WebRTC IP exposure** | Peers can see each other's public IP; doxxing/DDoS risk | Offer relay-only TURN mode; disclose in privacy policy; minimize peer IP retention |
| **Free-host cold starts** | 30–60s first load, dropped sockets, users think it is broken | Keep-alive ping, paid instance, status page, retry/queue messaging |
| **Redis single point / non-atomic queue** | Cross-instance matching fails or double-pairs; one Redis outage takes down clustering | HA Redis, Lua-based atomic matching, timeouts, circuit breaker, alerts |
| **Session-only history + in-memory rooms** | Reload loses chats; restart loses rooms; multi-instance users see different rooms | Phase 2 Postgres/Redis; label limitations; keep rooms on one instance until then |
| **Forever interest starvation** | Users wait indefinitely, assume the app is broken | Explicit warning, countdown/status, cancel, queue-time monitoring, "no shared-interest partner" state |
| **Custom tag abuse** | Profanity, impersonation, spam, offensive tags | 10/5/24 limits, normalization, profanity filter, rate limits, reporting |
| **Moderation gaps** | Explicit video/audio, room abuse, false positives/negatives, legal exposure | Phased ML/API + human review, report thresholds, room rate limits, kill switch, no "fully moderated" claim |
| **Legal / age verification** | Self-declaration is weak; GDPR/CCPA/COPPA, DSA, CSAM reporting duties | Legal review, server-side gate, age-assurance vendor if required, geo blocks, documented SOP |
| **Abuse & ban evasion** | VPN/IP rotation, shared-IP collateral, spam, spoofed `X-Forwarded-For`, default admin token | Device fingerprinting, WAF/rate limits, header-only admin token + rotation, CSP, audit logs |
| **Bot/owner conflict** | Local bot on loopback is owner-exempt and cannot be reported or banned | Explicit bot identity/secret; do not key bot policy off IP; test report/ban on staging |
| **Room moderation gap** | No room admins; public rooms can be spammed or abused | Shared filter/rate limits now; room report/mute/kick in Phase 3; public-room caps |
| **Admin security** | Query-string token leaks; unescaped `innerHTML`; no CSP or 2FA | Header-only token, output escaping, CSP, 2FA, least-privilege roles |

---

## 7. Top 5 next actions

1. Implement the interest settings + both-willing matching semantics and make all AC-I tests pass.
2. Ship the Y99 sidebar shell and rooms v1 with honest session-only/single-instance labels.
3. Enforce the 18+ gate server-side; apply the text filter and rate limits to rooms; publish legal pages.
4. Persist conversations, rooms, membership, and unread in Postgres/Redis to remove the v1 caveats.
5. Turn the bot into a managed, reportable service; then add TURN and load-test 1:1 + rooms before public traffic.
