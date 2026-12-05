# ZoomLok Studio — Creator Publishing & Analytics Web App

**ZoomLok Studio** is a public creator web application built for educational documentary and short-form video creators using **TikTok Open API v2** (Login Kit, Content Posting API, and Display API).

## Live Public URLs (GitHub Pages)

| Purpose | URL |
|---|---|
| Official Website | `https://atjob-afk.github.io/zoomlok-tiktok-studio/` |
| Publish Studio (Direct Post & Drafts) | `https://atjob-afk.github.io/zoomlok-tiktok-studio/studio.html` |
| Creator Analytics (Display API) | `https://atjob-afk.github.io/zoomlok-tiktok-studio/analytics.html` |
| OAuth 2.0 HTTPS Redirect URI | `https://atjob-afk.github.io/zoomlok-tiktok-studio/callback.html` |
| Terms of Service | `https://atjob-afk.github.io/zoomlok-tiktok-studio/terms.html` |
| Privacy Policy | `https://atjob-afk.github.io/zoomlok-tiktok-studio/privacy.html` |
| App Icon (`1024×1024` PNG) | `assets/app-icon-1024.png` |

## TikTok Content Sharing Guidelines Compliance

`studio.html` implements all 5 mandatory UX requirements for TikTok Direct Post Audit:

1. **Creator Info Query (`creator_info/query`)**: Displays live creator nickname, avatar, posting eligibility, and validates uploaded video duration against `max_video_post_duration_sec`.
2. **Metadata & Defaults**: Editable caption (max 2,200 chars), dynamic privacy dropdown with **no default pre-selected**, and Comment / Duet / Stitch toggles **all unchecked by default** and dynamically disabled when disabled in the creator's TikTok settings.
3. **Commercial Content & AI Disclosure**: Master toggle OFF by default; enforces exact TikTok labels (`Promotional content` / `Paid partnership`), blocks publishing if toggled ON without selection, and disables `SELF_ONLY` when Branded Content is selected.
4. **Legal Consent Declaration**: Always visible above the Publish button, dynamically linking TikTok's Music Usage Confirmation and Branded Content Policy.
5. **Preview, Zero Watermarks & Status Polling**: Local HTML5 video preview, untouched original MP4 upload, explicit button click consent, processing notice, and live `/v2/post/publish/status/fetch/` polling.

## Running the Local Production OAuth Bridge

```bash
cp .env.example .env
# Fill in TIKTOK_CLIENT_KEY and TIKTOK_CLIENT_SECRET (or place them in ../CutVideo/ZoomLok/.env)

npm start
# Open http://127.0.0.1:8787/studio.html
```

## One-Command TikTok URL Prefix Verification

When TikTok Developer Portal provides a URL Prefix verification file (`.txt`) for `https://atjob-afk.github.io/zoomlok-tiktok-studio/`:

```bash
npm run verify-prefix -- tiktokXXXXXXXX.txt "tiktok-developers-site-verification=XXXXXXXX"
```
