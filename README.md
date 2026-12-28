# PostCannon

PostCannon is a single-user, local publishing dashboard for macOS. The server, SQLite database, media library and video tools run on this Mac. The app listens on the loopback interface only.

## Start

Run `npm start` in the project directory and open [PostCannon](http://localhost:4376/). Keep the server running for scheduled deliveries. A browser tab is optional for delivery and required for desktop alerts.

- Use Node.js 22.13 or later with native `node:sqlite`. The launcher looks for a compatible Node on PATH and in the Homebrew locations. Set `POSTCANNON_NODE` in the shell to choose a specific executable.
- Install FFmpeg including `ffprobe`, libx264 and AAC for media work. On macOS, `brew install node ffmpeg` supplies the runtime and media tools. There are no production npm dependencies or containers.
- For writing assistance, sign in with `codex login`. Optional overrides for the CLI and model are in [the settings example](.env.example). Manual drafting works without Codex.
- For connection details use [Accounts](http://localhost:4376/#accounts). Keep credentials out of briefs, captions and chat.

## Create and review

1. In [Library](http://localhost:4376/#library), choose **Import past posts**. Paste posts separated by a line containing `---`, or import CSV or JSON. Include source links to make comparisons easier. Only workspace records and imported material can be checked.
2. In [Ideas](http://localhost:4376/#ideas), save a campaign brief. Request mixed, video, image or text ideas. Save promising pitches, compare flagged matches and dismiss others with feedback. The local similarity check uses wording and concept overlap. It can miss paraphrases or flag distinct work, especially outside English.
3. Open an idea in [Workshop](http://localhost:4376/#workshop) or start from a rough concept. Lock approved terms before sending a message. Review proposed scripts, shots, image briefs and copy by section. Check claims against evidence before accepting them. Earlier versions remain available.
4. Use **Create draft** to select a version, copy, media and destinations. In [Compose](http://localhost:4376/#compose), you can also start from scratch and assign a campaign. The composer autosaves. **Save draft** forces a save. Wait for **Draft saved** after an upload. Reopen work in [Drafts](http://localhost:4376/#drafts).
5. Check channel previews and resolve blocking errors. Choose **Publish now** or **Schedule**. Inspect the destination summary before submitting. Direct accounts send automatically when due. Dia handoffs wait for your review.

Generation runs only on request and uses your Codex allowance. Depending on the action, Codex receives the saved brief, selected history or transcript excerpts, dismissal feedback, recent conversation, outline and campaign performance summaries. Treat that text as shared with your model provider. The app sends no raw video or social credentials to the writing model.

## Ads & AI

In **Compose**, choose **Promotion** and **AI use**. For an Accelery product demo, choose **My brand**. If another brand compensates you, including free products or commissions, choose **Paid, gifted or affiliate**. Select the most substantial AI use in the finished content. Applying a generated transcript caption sets **Generated text only** unless you already declared generated media. Recheck after editing.

- Use **Add** to put a disclosure at the beginning of one destination’s caption or Reddit title. This creates a channel override. Later edits to the shared caption leave that override alone. Check the preview and length again.
- PostCannon asks for a visible promotion marker, and for an AI marker on realistic synthetic media or generated Reddit posts. These are conservative product safeguards. A caption alone cannot set a platform’s disclosure controls. Follow the reminders in **Queue** and apply the native labels yourself in Dia. If unavailable, hold the post and use the platform’s supported publishing surface.
- Verify commercial audio and likeness rights, consent, evidence for claims, and any on-screen or spoken disclosures. Paid ad placements, fake endorsements and unauthorized likenesses are blocked here. A separate advertising review is needed before buying placements or boosting.
- Drafts keep your selections. Confirmations reset on reopening and content changes. The server validates each destination before consuming a draft. Batch scheduling applies one declaration to all selected clips and rejects the selection if one fails. Group clips with matching declarations or edit individual drafts in Compose.
- Under **History → Delivery events**, each delivery keeps its review date, policy revision and reminders. The worker rechecks before dispatch. For a scheduled post with missing or outdated declarations use **Edit or reschedule**. If already held at delivery, save the copy, cancel and requeue in Compose.

Checks run locally over declarations, copy, titles, alt text and available transcripts. English keyword checks can miss issues or flag innocent references. They cannot inspect video frames, identify music rights, verify claims or establish legal compliance. The policy snapshot in `public/policy.js` is maintained manually. Review the linked platform and community rules for changes, local limits and account-specific restrictions.

### References checked December 26, 2026

- [Instagram branded content](https://www.facebook.com/help/instagram/616901995832907/) and [Meta AI labels](https://about.fb.com/news/2024/04/metas-approach-to-labeling-ai-generated-content-and-manipulated-media/)
- [TikTok brand disclosures](https://support.tiktok.com/en/business-and-creator/creator-and-business-accounts/promoting-a-brand-product-or-service) and [AI content](https://support.tiktok.com/en/using-tiktok/creating-videos/ai-generated-content)
- [X partnerships](https://help.x.com/en/rules-and-policies/paid-partnerships-policy) and [authenticity](https://help.x.com/en/rules-and-policies/authenticity)
- [Reddit community promotion](https://support.reddithelp.com/hc/en-us/articles/28012014962580-How-do-I-keep-spam-out-of-my-community) and [manipulated content](https://support.reddithelp.com/hc/en-us/articles/41180423371156-Manipulated-Content-and-Misleading-Behavior)
- [Bluesky community guidelines](https://support.bsky.social/about/support/community-guidelines) and [US FTC disclosure guidance](https://www.ftc.gov/node/60343)

## Reddit community checks

Enter a subreddit name in **Compose**. Click **Review in Dia** to open the rules and hot listing in two tabs. Click **Import rules from Dia** to transfer the numbered English Community Rules table into the review panel. This uses macOS Accessibility, Automation and Swift on demand. Keep the matching tab open in the same Dia window. Check the text and enter any pinned notices separately. Confirm that your Reddit authorization covers assisted copying for business use. Opening the pages never marks the review complete. Read the highlights and pinned moderator announcements too. Without approved API access, open **Record a manual review**, summarize the current restrictions, set any posting limit, and confirm. Recheck within 24 hours or sooner if moderators change the rules. PostCannon stores the interpreted restrictions locally, without the free-form notes.

### Generate Reddit posts

After importing or entering the rules, add any relevant pinned notices. Enter an optional topic and click **Generate posts from rules**. This separate action sends the community name, current rule text, pinned notes, detected restrictions and topic to Codex. Only include material you can share. If needed, replace the imported text with your own summary first. No draft history is sent by this action. Use the [r/gamedev review panel](http://localhost:4376/#compose?community=gamedev) to start without touching an existing draft.

PostCannon requests up to three educational posts. It blocks generation on detected AI bans, screens suggestions for links, promotion, length and duplication locally, and shows the model’s explanation of each suggestion. Check the actual rules, AI restrictions, flair and announcements yourself. **Save as draft** creates a separate Reddit-only draft with an AI disclosure. Generating or saving never confirms review, schedules or publishes.

A missing review holds promotional posts. A restriction can also block a standalone promotion, a post requiring moderator approval, or generated content. Check that your actual content is allowed even if the software finds no conflict. The English parser checks common phrasing only. It cannot interpret every exception, flair requirement, contribution ratio, moderator decision, or linked document. The existing Reddit acknowledgment still applies to ordinary posts. Use **Educational alternatives** to plan a genuinely useful post. Keep relevant affiliations visible.

The activity list combines confirmed and reserved promotions across all local accounts for that community. Confirmed posts use the recorded publication time. Future reservations and overdue handoffs can block a new post. Canceling a reservation releases it. Calendar months and years use conservative rolling windows of 31 and 366 days. Check activity outside PostCannon yourself. Each selected batch clip must fit the same limits. Use **Compose** to resolve individual exceptions.

In **Queue**, **Prepare in Dia** opens a submit URL with the title and eligible text, which may appear in browser history. **Open blank in Dia** leaves those fields out. Both run the community check before opening. You attach media, review the content, and decide whether to post. [Reddit’s spam policy](https://support.reddithelp.com/hc/en-us/articles/360043504051-Spam) applies to manual posting too.

### Optional automatic lookup

[Reddit requires approval](https://support.reddithelp.com/hc/en-us/articles/42728983564564-Responsible-Builder-Policy) for automated access. For this business workflow obtain written commercial authorization covering the lookup first. [Reddit developer access](https://support.reddithelp.com/hc/en-us/articles/14945211791892-Developer-Platform-Accessing-Reddit-Data) describes the process. Use the three Reddit settings in `.env.example` and restart the local server. Keep the token in the server environment and replace it on expiry.

With access enabled, PostCannon requests [community rules](https://www.reddit.com/dev/api/#GET_r_{subreddit}_about_rules) and the first 25 hot submissions. It examines stickied titles and text, without following links or sending draft content, and caches derived findings in memory for 15 minutes. Some highlights may be absent. Refreshes share requests, with a 30-second minimum interval. A partial lookup requires manual review for promotion. Saved manual restrictions can tighten an API decision and must be updated separately when they change. Neither lookup nor review sends anything to a language model.

## Video

Import one MP4, MOV, WebM, JPEG or PNG up to 2 GiB per upload. Destination limits are checked separately. **Video versions** makes local MP4 exports with trim, crop or padding. Exports run one at a time and matching settings reuse a file. The original stays in the library. Choose cover frames for Instagram Reels or download JPEGs for manual uploads.

In **Transcript & captions**, paste or import UTF-8 TXT, SRT or VTT, correct the text, then save it. **Generate captions** prepares individual suggestions. Apply each one yourself. The app does not transcribe audio.

[Import videos](http://localhost:4376/#imports) has two workflows.

- **Watched folder** is opt-in. Select a folder, preset and optional campaign. A stable finished video becomes a review draft. For transcripts, enable matching files and place one same-name file next to the video, such as `Launch.mp4` and `Launch.vtt`. Keep the sidecar under 1 MB and 100,000 characters. A folder drop never publishes.
- **Batch schedule** orders up to 50 clips by filename, shows available space and skips occupied minutes. Review failures, edit individual slots and confirm selected clips. Resume missing uploads with the original files. Leave extra disk space for exports and browser upload recovery.

## Accounts and costs

| Network | Setup and delivery |
| --- | --- |
| Instagram | In [Accounts](http://localhost:4376/#accounts), choose **Use Dia** to finish posts with your existing Instagram login. No Facebook profile, app token or cloud staging is needed for this route. Optional direct publishing requires a professional account. |
| Bluesky | Enter the handle and an [app password](https://bsky.app/settings/app-passwords). Verify the email for video. Direct delivery supports text, one image or one MP4. |
| X | **Prepare in Dia** opens the share composer with text when possible. Verify the signed-in account, add media and submit yourself. |
| TikTok | Open TikTok Studio in Dia, upload the media, paste the caption and publish. |
| Reddit | Check the subreddit, title and flair in Dia. Attach the media or review the text, then publish. |

For handoffs, **Show file in Finder** reveals a copy with its file extension. After publishing, choose **Mark published** and record the account and link. You can add missing details later in [History](http://localhost:4376/#history). Dia uses its normal profile.

### Review Instagram posts in Dia

Sign in at [Instagram](https://www.instagram.com/) in Dia and verify your active profile. Choose Instagram in Compose, attach a photo or video, and click **Queue for review**. In Queue, use **Copy caption**, **Show file in Finder** and **Prepare in Dia**. In Instagram, choose **Create → Post**, add the file, paste the caption and share. Return to Queue and mark it published. Scheduling a review sets a reminder to finish the post. Selecting a direct destination such as Bluesky in the same post sends that destination automatically when due.

### Optional direct Instagram publishing

If Meta Apps shows Page Not Found, [sign in or register as a developer](https://developers.facebook.com/async/registration) first. Direct delivery accepts JPEG feed posts and MP4 Reels.

1. In [Meta Apps](https://developers.facebook.com/apps/), create or open an app. New apps use [Unified Login](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-unified-login/get-started). Select your business portfolio and **Manage messaging & content on Instagram**. In **Use cases**, choose **Customize → API setup with Unified login**. Use a configuration with Instagram account access and publishing permission (`instagram_basic` and `instagram_content_publish`). Existing apps that already use [Instagram business login](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-instagram-login/get-started) can keep it.
2. Under **Generate access tokens**, choose **Add account** and invite your Business or Creator account. Accept the invitation on Instagram under **Settings → Website permissions → Apps and websites → Tester Invites**. Back in Meta, choose **Generate token** and copy it privately.
3. In [Accounts](http://localhost:4376/#accounts), choose **Set up** or **Set up direct publishing** beside Instagram. Choose the matching login type, paste the token and select **Find accounts**. Verify the handle before choosing **Save & test**. PostCannon looks up the numeric ID, checks the publishing quota and tests temporary storage. No post is created. Existing review items stay manual. If access expires, repeat with a new token.

Instagram uses the existing private `accelery-ai-postcannon-staging` bucket in `accelery-ai`. Set `CLOUDSDK_CORE_ACCOUNT` to the authorized Accelery email in `.env`. If needed, run `gcloud auth login YOUR_ACCELERY_EMAIL --no-activate`. The app impersonates the staging service account, issues a 30-minute [signed URL](https://docs.cloud.google.com/storage/docs/access-control/signed-urls) and deletes the object when Meta reports ingestion complete. It also attempts cleanup on failure and retries failed removals across restarts. Local originals stay intact. Storage operations and data transfer can incur Google Cloud charges. No separate CDN subscription is required.

**Save & test** and **Test connection** do not publish. Tokens, permissions and platform quotas can change. A test cannot guarantee that a specific post will be accepted.

## Operations

- [Queue](http://localhost:4376/#queue) and [Calendar](http://localhost:4376/#calendar) support editing individual scheduled deliveries. The calendar uses local time and asks about ambiguous clock changes. The Mac must be on and awake to send on time. Overdue deliveries run when the service resumes.
- Retry a failed destination individually. For **Verify on platform**, check the actual account first. Confirm an existing post or retry only if absent. The notification bell offers optional desktop alerts.
- [Analytics](http://localhost:4376/#analytics) accepts cumulative snapshots for confirmed deliveries manually, via CSV or via JSON. Include the measurement time and source. Campaign insights in Ideas and Workshop link to examples. Sparse data gets low confidence. Intentional reuse is tracked separately. Times recorded through manual confirmation are excluded from timing advice.
- Optional macOS login startup uses `npm run service -- install`. Stop a foreground instance first. Check, restart or remove it with `npm run service -- status`, `npm run service -- restart` or `npm run service -- remove`. Logs are in `~/Library/Logs/PostCannon`. Run a single instance per data directory.
- Settings in `.env` load on startup. Dashboard credentials take precedence and are stored as owner-only plaintext in `data/accounts.json`. Keep this directory and its backups private. The local server has no separate login.

## Backup and recovery

Stop PostCannon before copying or restoring the entire `data/` directory, including `postcannon.sqlite`, any SQLite journal and `media/`. Back up `.env` separately. To restore, keep the current directory as a fallback, restore the complete backup to the same path and check overdue deliveries before restarting. A restored queue can include posts sent since the backup was taken.

First launch imports the old `posts.json`, leaves it in place and verifies a separate `posts.pre-sqlite-*.json` backup. New changes go to SQLite. If a very old composer tab has unsaved text or a selected file, keep that tab open and run this in its developer console.

```js
await (await import('/recover-draft.js')).recoverDraft()
```

Wait for confirmation and open **Drafts** in a fresh tab.

## Verification

Run `npm ci` to install the test dependency. `npm test` runs serially. The full macOS suite uses an installed Chrome and a temporary isolated launch agent.

```sh
POSTCANNON_TEST_BROWSER='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' \
POSTCANNON_TEST_SERVICE=1 npm test
```

Tests use disposable stores and simulated publishing services. Live publishing requires separately authorized content and accounts.
