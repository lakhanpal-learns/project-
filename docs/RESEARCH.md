# Research: Hosting, Realtime, Moderation & Compliance

**Project:** VibeChat — anonymous, 18+, random 1:1 video chat  
**Researched:** 7 December 2026  
**Scope:** hosting, Redis, TURN/STUN, moderation, WebRTC scaling, GeoIP, legal/compliance  
**Method:** official pricing and documentation pages, checked December 2026. Prices are USD unless noted, exclude tax, and change often. This is research, not legal advice.

> **The fact that changes every infrastructure decision:** V1 is 1:1 peer-to-peer WebRTC. Video and audio never touch your server; the server only handles signaling, matchmaking, chat, reports, and admin. That makes hosting cheap and Redis/SFU unnecessary at launch. It also means the server cannot see or moderate video, and TURN is the main variable cost.

## At a glance

| Area | What the repo does now | Recommendation | Why |
|---|---|---|---|
| Hosting | Render/Railway docs; one Node instance | Railway Hobby ($5/mo) or Fly.io 512MB (~$3.69/mo) | Free tiers cold-start; 0.1 CPU is fragile |
| Redis | Optional adapter + Redis queue; in-memory fallback | Skip until >1 instance; then managed Redis + Lua | Queue is not atomic; bans are in-memory |
| TURN | Google STUN only | Managed TURN + short-lived credentials | NAT failures and peer IP exposure |
| Moderation | 14-word substring filter; manual reports | OpenAI text moderation + NSFWJS + human review | Text is server-visible; video is not |
| WebRTC scaling | P2P 1:1 | Keep P2P; SFU only for group/recording | An SFU adds cost without improving 1:1 |
| GeoIP | ipapi.co, 24h in-memory cache | Cloudflare header / IPinfo Lite / MaxMind | Free trial is 100 lookups/day |
| Legal | Client-side 18+ modal | Server-enforced gate + legal pages + CSAM SOP | OSA, 2258A, 2257, state age laws |

---

## 1. Hosting

### Options

| Option | Free tier (Dec 2026) | Cheapest always-on | Watch-outs |
|---|---|---|---|
| **Render Free** | 0.1 CPU / 512MB; 750 instance hours/month; spins down after 15 min without inbound HTTP or WebSocket messages; ephemeral disk; free Postgres expires after 30 days | Paid instance required for reliable always-on | ~1 min cold start; no horizontal scaling; 0.1 CPU; free hours are ~31 days total |
| **Fly.io** | $1 credit without a card; $5 usage/month after adding a card; up to 3 Machines | 256MB `shared-cpu-1x` $2.19/30 days; 512MB $3.69/30 days | Egress $0.02/GB NA/EU, $0.04/GB APAC, $0.12/GB India; card required |
| **Railway** | $5 usage credit; services sleep after 5–10 min without outbound traffic; WebSocket traffic keeps them awake | Hobby $5/month | Egress $0.05/GB; free databases are not a always-on guarantee |
| **Koyeb** | No free tier | Pro from $29/month + compute; $10 included compute | Overkill for MVP; 1TB bandwidth included |
| **Oracle Always Free** | 2 AMD micro VMs or 2 OCPU/12GB Ampere A1 total; 200GB block storage; 10TB/month outbound | $0 | Idle reclamation if 95th percentile CPU/network/memory <20% over 7 days; 30-day idle suspension; capacity/approval risk |
| **Hetzner** | No free tier | From about €5.50/month excl. VAT | You manage the OS; EU/US regions; good bandwidth for the price |

### What this means for VibeChat

- **Signaling is cheap.** One 512MB instance can handle a lot of sockets because media is peer-to-peer. Do not buy a big server for V1.
- **Cold starts are the real enemy.** A random-chat user will not wait 60 seconds. Render Free's 0.1 CPU also makes SDP/ICE handling sluggish under load.
- **Free tiers can stay awake on WebSocket pings, but the first idle visitor still pays the cold start.** Render's 750 hours is about 31 days; one always-on service uses ~730 hours, so hours are not the main constraint—CPU and reliability are.
- **If India is a target,** test Fly `bom`/`sin` or Hetzner. Fly's India egress is $0.12/GB. Signaling latency is a minor issue; the TURN/media path matters more.
- **A VPS is optional.** Hetzner or Oracle can host signaling and coturn, but you own patching, TLS, failover, and abuse handling. For a solo project, $5/month managed is usually worth it.

> **Recommendation:** launch on Railway Hobby ($5/mo) for the simplest deploy, or Fly.io 512MB (~$3.69/mo) for the cheapest always-on. Keep one instance until metrics justify a second. Add a health check and a status page. Do not put public traffic on Render Free.

---

## 2. Redis and state

### Options

| Option | Free tier | Paid | Notes |
|---|---|---|---|
| **Upstash Redis** | 250MB data; 500K commands/month; 10GB bandwidth; 10K commands/sec; 1 database | $0.20 per 100K commands | No IP allowlist, no encryption at rest, no SLA on free |
| **Redis Cloud** | 30MB; 1 database; best-effort SLA; community support | Paid plans available | Small but sufficient for a queue at MVP scale |
| **Railway Redis** | Usage-based; free credit possible | Hobby $5/month | Convenient if the app is already on Railway |
| **Self-hosted Redis** | Free software | VPS cost | You own HA, backups, patching, and security |

### What this means for VibeChat

- `src/config/redis.ts` enables the Socket.io Redis adapter. `src/services/matchingService.ts` switches to a Redis list and pair keys when `REDIS_URL` is set.
- **The Redis queue is not atomic.** `enqueueRedis` pops up to 50 candidates one at a time, checks `online` keys, picks the best interest match, and re-pushes the rest. Two instances can pop the same candidate or pair the same user twice. The PLAN's Lua script is the right fix.
- **Redis does not persist bans or reports.** `adminStore.ts` keeps them in memory. A restart loses them, and two instances have different ban lists. Postgres is the fix, not Redis.
- **Upstash Free's 500K commands/month is easy to exhaust.** A single match scan can issue dozens of commands, and the Socket.io adapter adds pub/sub traffic. Use free for development, not production.

> **Recommendation:** keep the in-memory matcher for launch. Add Redis only when you run a second instance. Then use managed Redis with TLS and persistence, replace the scan-and-requeue loop with an atomic Lua script, and move bans/reports to Postgres. Do not scale on Upstash Free.

---

## 3. TURN and STUN

### The short version

- **STUN** tells a peer its public IP/port. It is free, lightweight, and enough for most home networks. Google's STUN is fine for development, but it has no SLA.
- **TURN** relays media when NAT, firewalls, or corporate networks block a direct path. Without TURN, some users sit on "connecting" forever. A common rule of thumb is 10–20% of calls; measure your own audience.
- **TURN is not moderation.** It relays encrypted DTLS-SRTP packets and cannot see or classify content. It does see IP addresses and metadata.
- **Relay-only mode** (`iceTransportPolicy: 'relay'`) forces all media through TURN. It hides peer IPs from each other, but increases bandwidth and cost.

### Providers

| Provider | Free tier | Paid rate | Notes |
|---|---|---|---|
| **Metered** | 500MB/month TURN (ingress + egress); 100 concurrent Realtime Messaging connections | Growth $99/month for 150GB; $0.40/GB overage | Global TURN, REST API, good developer docs |
| **Twilio Network Traversal Service** | STUN free | TURN $0.40/GB US-West/Europe; $0.60/GB Asia/Mumbai/Tokyo; $0.80/GB Sydney/São Paulo | Mature, global, pay-as-you-go; no monthly minimum |
| **Cloudflare Realtime TURN** | Free when used with Realtime SFU | $0.05/real-time GB outbound otherwise | Global anycast; UDP/TCP/TLS 443; per-allocation limits of ~50–100 Mbps, 5–10 kpps |
| **coturn (self-hosted)** | Free software | VPS + bandwidth | Full control; you run TLS, HA, monitoring, abuse controls |

### Cost math

At ~1.5 Mbps per direction:

- 1.5 Mbps = 0.1875 MB/s = 11.25 MB/min = **0.01125 GB/min**
- 1 relayed hour ≈ **675 MB one direction**, or ~1.35 GB if both directions are metered
- 10,000 relayed minutes ≈ **112.5 GB one direction**

| Provider | 10,000 relayed minutes (one direction) | 1,000 sessions × 10 min × 20% relay (one direction) |
|---|---:|---:|
| Cloudflare ($0.05/GB) | ~$5.63 | ~$1.13 |
| Twilio ($0.40/GB) | ~$45.00 | ~$9.00 |
| Metered Growth ($99/150GB) | ~$74 effective, but $99 minimum | ~$99 minimum |

Double the GB if the provider meters both directions.

> **Recommendation:** add `/api/ice` with time-limited TURN credentials before public launch. Use Metered Free for development, Cloudflare for cost-sensitive 1:1, and Twilio for mature global coverage. Add a relay-only privacy toggle and log the relay rate so cost is predictable.

**Honest caveat:** Metered's 500MB free tier is roughly 22–44 relayed minutes total, depending on how ingress/egress is counted. It is a development allowance, not a launch budget. Cloudflare's per-allocation throughput limits are fine for 1:1 but not for bulk relay.

---

## 4. Moderation

### Tool comparison

| Tool | Covers | Cost / limits | Fit |
|---|---|---|---|
| **OpenAI `omni-moderation-latest`** | Text and images | Free to use; image files up to 20MB; does not classify audio | Best first step for text and sampled frames; tune thresholds and keep an appeal path |
| **NSFWJS** | Images and video frames | MIT; model ~3.5MB bundled / ~2.6MB hosted; vendor reports ~90% (small) / ~93% (midsized) accuracy | Client-side blur or server-side frame checks; not audio; bypassable if client-side |
| **Local word list** (LDNOOBW, `obscenity`) | Text | Free; very fast | Good fallback; normalize tokens, handle leetspeak, test false positives |
| **Perspective API** | Text | Free quotas historically; **service ends 31 December 2026** | Do not adopt now |
| **Human review** | All content and appeals | Process cost | Necessary for reports, CSAM escalation, and appeals |

### The P2P moderation gap

- **Text is easy.** Chat is relayed through Socket.io, so the server sees every message. The current 14-word substring filter has false positives ("document", "cocktail") and is easy to evade. Replace it with normalized token matching plus an API classifier and per-socket rate limits.
- **Video is hard.** In pure P2P, the server never sees the media. The realistic options are:
  1. **Client-side NSFWJS blur** before the outgoing track is sent. Cheap and private, but a modified client can bypass it.
  2. **Client-sampled frame uploads** to the server for NSFWJS/OpenAI checks. Also bypassable, and it creates consent, privacy, bandwidth, and retention obligations.
  3. **An SFU** that routes media through your server. The only way to see all media, but it adds cost and a new attack surface.
- **Audio is not covered.** OpenAI moderation does not classify audio. A real audio pipeline needs speech-to-text plus text moderation, which is expensive and adds latency. Do not claim audio moderation.
- **CSAM is special.** Never send known or suspected CSAM to a general moderation API. Use the NCMEC CyberTipline, preserve evidence according to legal guidance, restrict access, and use the OpenAI CSAM classifier only if you are an approved organization.

### What this means for VibeChat

- The client-side 18+ modal is bypassable; clearing `localStorage` or connecting directly via Socket.io defeats it. Server-side attestation is a launch blocker.
- Reports record only the partner's IP and a fixed reason. Add categories, a confirmation step, evidence metadata, persistence, and an appeal path.
- The bot is text-only and should pass the same filter. Make it a managed, reportable service identity rather than a loopback process that inherits the owner exemption.
- Do not advertise "fully moderated" or "AI video moderation" until video/audio coverage and human review actually exist.

> **Recommendation:** ship text moderation now: OpenAI omni-moderation (free) plus a normalized local fallback and rate limits. Add report categories, persistence, and a human review queue. Add client-side NSFWJS blur as a speed bump, then server-sampled frames only with consent and short retention. Do not claim video or audio moderation yet.

---

## 5. WebRTC scaling: P2P vs SFU

### Topology math (assumes ~1.5 Mbps per video stream)

| Topology | Per-peer upload | Server media egress | Server sees media? | Use when |
|---|---:|---:|---|---|
| **P2P 1:1** | ~1.5 Mbps | 0 | No | Default for V1 |
| **TURN 1:1** | ~1.5 Mbps | ~3 Mbps (in + out) | No (encrypted relay) | NAT fallback or relay-only privacy |
| **SFU 1:1** | ~1.5 Mbps | ~3 Mbps | Yes, if configured | Recording or server-side sampling |
| **SFU 5-way** | ~1.5 Mbps | ~7.5 Mbps | Yes | Group calls |
| **Mesh 5-way** | ~6 Mbps | 0 | No | Small groups only |

### SFU options

| Option | License | Self-host | Cloud pricing | Notes |
|---|---|---|---|---|
| **mediasoup** | ISC | Yes | N/A | C++ SFU + Node.js module; you build signaling, auth, and scaling; very controllable |
| **LiveKit** | Apache 2.0 | Yes | Build $0: 5,000 WebRTC minutes, 100 concurrent, 50GB downstream; Ship $50/mo: 150,000 minutes, 1,000 concurrent, 250GB downstream, then $0.0005/min and $0.12/GB | Go SFU + SDKs; faster to ship than mediasoup; cloud or self-host |

### What this means for VibeChat

- **For 1:1, P2P is optimal.** An SFU adds a media server, roughly doubles bandwidth, and creates a new service to secure. It does not improve 1:1 quality unless you need recording, server-side moderation, or centralized relay.
- **TURN is not an SFU.** It relays encrypted packets; it cannot inspect or transcode media.
- **An SFU becomes useful for 3+ participants, recording, or server-side video sampling.** Revisit it when those features are actually on the roadmap, not before.
- **LiveKit Cloud's free tier is small for a chat app:** 5,000 WebRTC minutes is about 83 hours total. Self-hosting LiveKit or using mediasoup is cheaper at low volume if you can operate it.

> **Recommendation:** keep P2P for V1. Add an SFU only when you add group calls, recording, or server-side video moderation. If you need one quickly, try LiveKit Cloud/self-host; choose mediasoup if you need deep control.

---

## 6. GeoIP

### Options

| Provider | Free tier | Commercial / HTTPS | Notes |
|---|---|---|---|
| **ipapi.co** | 100 lookups/day (~3,000/month) for a limited trial; not for production | Paid plans | Current repo uses this; silently fails when the trial limit is hit |
| **ip-api.com** | 45 requests/min; HTTP only; non-commercial | Pro €13.30/month: unlimited, HTTPS, commercial | No API key on free; good for dev only |
| **IPinfo Lite** | $0; unlimited API requests/month; country-level only; ASN name/domain | Attribution required; Core $26/month for 150K requests | Best free production option if country is enough |
| **MaxMind GeoLite2** | Free with account; 30 database downloads/day; 1,000 web-service lookups/day | Commercial license for redistribution; GeoIP paid for accuracy | Must update/delete old databases within 30 days; City is "not recommended for commercial use" |
| **DB-IP Lite** | Free; CC BY (attribution); monthly updates | Paid databases available | City-level but reduced coverage/accuracy |
| **Cloudflare `CF-IPCountry`** | Free with Cloudflare proxy | N/A | Two-letter country code; `XX` unknown, `T1` Tor; no API call |

### What this means for VibeChat

- `src/services/geoService.ts` calls ipapi.co for every new public IP and caches the result for 24 hours **in memory**. At more than 100 new IPs/day, lookups fail silently and the admin dashboard shows no country. The cache is also per-instance and lost on restart.
- **City-level GeoIP is imprecise and more privacy-sensitive.** Country is enough for admin triage. MaxMind itself warns that IP geolocation is an area, not an address.
- **GeoIP is not an age or legal control.** VPNs, proxies, and Tor make it unreliable. Do not use it to decide whether someone is 18+.

> **Recommendation:** use Cloudflare `CF-IPCountry` if the app is proxied; otherwise IPinfo Lite (country-only, free, attribution) or a local MaxMind GeoLite2 MMDB. Store country only, cache with a TTL, and disclose it in the privacy policy. Replace ipapi.co's free trial before launch.

---

## 7. Legal and compliance

**This is not legal advice.** Laws change and apply differently depending on where you are established, where users are, and how the service is structured. Get counsel before public launch.

| Regime | What it requires | Practical step |
|---|---|---|
| **UK Online Safety Act 2023 / Ofcom** | User-to-user services with UK links are in scope. Children's risk assessment deadline was 24 July 2025; the child-safety regime took effect in summer 2025. Part 5 porn services had to age-assure from 17 January 2025. Fines up to £18M or 10% of qualifying worldwide revenue. | Server-side 18+ attestation; publish Terms/Privacy/Rules; report and appeal flow; illegal-content and CSAM SOP. Self-declaration is not "highly effective" age assurance. |
| **US CSAM reporting — 18 U.S.C. § 2258A** | Electronic communication service providers that obtain actual knowledge of apparent CSAM must report to the NCMEC CyberTipline as soon as reasonably possible; preserve reported content for 90 days; penalties for knowing/willful failure. | Written CSAM SOP, trained reviewer, NCMEC account, preservation and access controls. Never redistribute suspected CSAM. |
| **US record-keeping — 18 U.S.C. § 2257** | Producers of actual sexually explicit content must create and maintain performer records. "Produces" can include inserting or managing explicit content on a site; pure transmission/storage/hosting without selection or alteration is excluded. | If you record, sample, store, or curate explicit media, get legal review before launch. Keeping V1 P2P and storage-free reduces exposure. |
| **US state age-verification laws** | Texas HB 1181 (2023) requires reasonable age verification for sites where more than one-third of content is sexual material harmful to minors. Texas SB 2420 (App Store Accountability Act) takes effect 1 January 2026 and requires app-store age verification and parental consent. Other states have similar laws. | Do not become a porn site; moderate explicit content; use an 18+ app-store rating if you ship mobile; get state-by-state review before targeting US users. |
| **GDPR / ePrivacy** | IP addresses are personal data in most contexts (Recital 30). You need a lawful basis, minimization, retention limits, processor agreements, and a way to handle access/deletion requests. | Country-only GeoIP; short retention; DPA with OpenAI/TURN/Redis/GeoIP vendors; privacy policy; cookie consent for analytics. |
| **EU Digital Services Act** | Notice-and-action, appeals, transparency, and minors' protection, proportionate to size. Very large platforms (>45M EU monthly users) have extra duties. | Report button, appeal path, transparency page, and a named safety contact. Small services have lighter obligations, not zero. |
| **Consent / recording laws** | Many jurisdictions require all-party consent for confidential communications (e.g., California Penal Code § 632). Whether a random video chat is "confidential" is fact-specific. | No recording by default. If you sample frames for moderation, disclose it clearly, obtain consent, limit retention, and restrict access. |
| **COPPA (US, under 13)** | Verifiable parental consent for personal data from under-13 users. | The service is 18+, but underage users are still a risk. Age-gate, delete underage data, and report CSAM. |

### Launch blockers, not Phase 3 polish

1. **Server-enforced 18+ attestation.** A signed HttpOnly cookie/token that the Socket.io handshake checks. This stops trivial bypass; it is not the same as age *assurance*.
2. **Terms, Privacy, and Community Rules.** Publish before public traffic. Explain IP processing, GeoIP, TURN relay, reports, and retention.
3. **CSAM SOP.** A named responsible person, NCMEC CyberTipline access, preservation rules, law-enforcement contact, and a rule never to upload suspected CSAM to a general moderation API.
4. **Report and appeal flow.** Categories, confirmation, evidence metadata, human review, and a response target.
5. **No recording by default.** If you add frame sampling, add an in-call notice, consent, short retention, and access control.
6. **UK decision.** If you cannot meet UK age-assurance expectations yet, geo-block the UK rather than claim compliance.

> **Recommendation:** treat the server-side 18+ gate, legal pages, report/appeal flow, and CSAM SOP as launch blockers. If UK age assurance is not ready, geo-block the UK. Get counsel for OSA, 2257, and DSA questions before launch.

---

## 8. What launch actually costs

| Item | Low-traffic launch | Notes |
|---|---:|---|
| App hosting | $0–5/month | Fly.io 256/512MB or Railway Hobby |
| Redis | $0 | Single instance; add only when scaling |
| TURN | $0–10/month | Free dev allowance; then $0.05–0.40/GB |
| Moderation APIs | $0 | OpenAI moderation is free; NSFWJS is MIT |
| Human review | Time, not software | The real cost; budget moderator hours |
| GeoIP | $0 | Cloudflare header, IPinfo Lite, or MaxMind free |
| Domain + TLS | ~$10–15/year | Let's Encrypt is free |
| **Total** | **~$5–20/month + human review/legal** | TURN relay minutes are the main variable |

**The biggest cost driver is not hosting.** It is relayed TURN minutes and human moderation time. A 1:1 P2P app can run on a $5 server; a relay-heavy or video-moderated app cannot.

---

## 9. Top 5 recommendations

| # | Recommendation | Impact | Cost / effort | Why |
|---|---|---|---|---|
| 1 | **Make the 18+ gate server-enforced, publish legal pages, and write a CSAM SOP** | Highest | Low | The current gate is bypassable; legal exposure is the biggest launch risk |
| 2 | **Add TURN with short-lived credentials and a relay-only privacy option** | High | Low–medium | Unblocks restrictive NATs and reduces peer IP exposure |
| 3 | **Move to a paid always-on host (Railway Hobby or Fly.io 512MB)** | High | $5–10/month | Cold starts and 0.1 CPU kill the random-chat experience |
| 4 | **Ship text moderation now and replace the free GeoIP trial** | Medium–high | Low | OpenAI moderation is free; ipapi.co free is 100 lookups/day |
| 5 | **Do not add Redis or an SFU yet; scale with Postgres + atomic Redis when needed** | Medium | Low now, medium later | Keeps V1 simple and avoids paying for infrastructure the architecture does not need |

### If you only do three things

1. **Server-enforce the 18+ gate and publish Terms/Privacy/Rules.** This is the difference between a demo and a launchable product.
2. **Add managed TURN before inviting public traffic.** Without it, a meaningful share of users will never connect.
3. **Move off Render Free to a $5/month always-on host.** Cold starts are uniquely damaging to random chat.

---

## Sources

### Hosting

- Render free tier: https://render.com/docs/free
- Fly.io pricing: https://fly.io/docs/about/pricing/
- Railway pricing: https://railway.com/pricing
- Koyeb pricing: https://www.koyeb.com/pricing
- Oracle Always Free resources: https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm
- Hetzner Cloud: https://www.hetzner.com/cloud/

### Redis

- Upstash Redis pricing: https://upstash.com/pricing/redis
- Redis Cloud pricing: https://redis.io/pricing/
- Railway pricing: https://railway.com/pricing

### TURN / STUN

- Metered pricing: https://www.metered.ca/pricing
- Twilio STUN/TURN pricing: https://www.twilio.com/en-us/stun-turn/pricing
- Cloudflare Realtime TURN: https://developers.cloudflare.com/realtime/turn/
- coturn: https://github.com/coturn/coturn
- WebRTC TURN overview: https://webrtc.org/getting-started/turn-server

### Moderation

- OpenAI moderation guide: https://platform.openai.com/docs/guides/moderation
- NSFWJS: https://github.com/infinitered/nsfwjs
- Perspective API sunset notice: https://perspectiveapi.com/
- LDNOOBW word list: https://github.com/LDNOOBW/List-of-Dirty-Naughty-Obscene-and-Otherwise-Bad-Words
- NCMEC CyberTipline: https://www.missingkids.org/gethelpnow/cybertipline
- CyberTipline reporting: https://report.cybertip.org/

### WebRTC scaling

- mediasoup documentation: https://mediasoup.org/documentation/v3/
- mediasoup source/license: https://github.com/versatica/mediasoup
- LiveKit pricing: https://livekit.com/pricing
- LiveKit source/license: https://github.com/livekit/livekit
- MDN `iceTransportPolicy`: https://developer.mozilla.org/en-US/docs/Web/API/RTCConfiguration/iceTransportPolicy

### GeoIP

- ipapi.co pricing: https://ipapi.co/pricing/
- ip-api.com: https://ip-api.com/
- IPinfo pricing: https://ipinfo.io/pricing
- MaxMind GeoLite2: https://dev.maxmind.com/geoip/geolite2-free-geolocation-data/
- DB-IP Lite: https://db-ip.com/db/download/ip-to-city-lite
- Cloudflare HTTP headers (`CF-IPCountry`): https://developers.cloudflare.com/fundamentals/reference/http-headers/

### Legal / compliance

- UK Online Safety Act explainer: https://www.gov.uk/government/publications/online-safety-act-explainer/online-safety-act-explainer
- Ofcom age assurance: https://www.ofcom.org.uk/online-safety/protecting-children/age-assurance
- 18 U.S.C. § 2258A: https://www.law.cornell.edu/uscode/text/18/2258A
- 18 U.S.C. § 2257: https://www.law.cornell.edu/uscode/text/18/2257
- Texas HB 1181: https://capitol.texas.gov/tlodocs/88R/billtext/html/HB01181F.htm
- Texas SB 2420 (App Store Accountability Act): https://capitol.texas.gov/tlodocs/89R/billtext/html/SB02420F.htm
- GDPR Recital 30 (online identifiers): https://gdpr-info.eu/recitals/no-30/
- EU Digital Services Act: https://digital-strategy.ec.europa.eu/en/policies/digital-services-act
- California Penal Code § 632: https://law.onecle.com/california/penal/632.html
- FTC COPPA rule: https://www.ftc.gov/legal-library/browse/rules/childrens-online-privacy-protection-rule-coppa
