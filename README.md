# Saved: all your saved posts in one place

A small web app for your iPhone home screen that collects links you share from **YouTube, X, Instagram, TikTok, LinkedIn, Reddit, recipe sites, and anywhere else**. **Claude files each one automatically** into a category such as 🤖 AI, ☁️ Salesforce, 💪 Workouts, 🍳 Recipes, or 🧸 Kids Activities, and adds a clean title, a one-line summary, and tags.

- **Save from any app:** tap Share → **Save to Saved** (an iOS Shortcut). It takes about a second, and Claude categorizes the link in the background.
- **Browse and search:** filter by category chips and search titles, notes, and tags. Supports light and dark mode.
- **Fix anything:** move a post to another category, add a note, re-run Claude, or delete it.
- **Your categories:** add, rename, or delete categories in Settings. Claude reads each category's description when it decides where a link goes.

## How it's built (and why it's free to host)

| Piece | Service | Free tier |
|---|---|---|
| Web app + API | Cloudflare Workers (static assets + one TypeScript Worker) | 100,000 requests/day |
| Database | Cloudflare D1 (SQLite) | 5 GB, 5M reads/day |
| Categorization | Claude API (`@anthropic-ai/sdk`) | **Pay-as-you-go**, see below |

```
iPhone Share Sheet ──► Shortcut ──POST /api/posts──► Worker ──► D1
                                                       │
                                                       └─(background) fetch title/thumbnail ──► Claude ──► category, title, summary, tags
Home-screen web app ◄──── GET /api/posts ─────────────┘
```

**About the Claude cost:** hosting is free, but the Claude API charges per use. The default model is `claude-opus-5-5` at low effort, which costs roughly **$0.01 per saved link** (about $1 for 100 links). To make it nearly free, set `CLAUDE_MODEL` to `claude-haiku-5-5` in `wrangler.jsonc`. That costs about $0.0002 per link (2¢ per 100 links), and simple categories work well with it. The Anthropic Console requires a small prepaid credit balance.

---

## Setup (about 15 minutes, once)

You need: a free [Cloudflare account](https://dash.cloudflare.com/sign-up), an [Anthropic Console](https://console.anthropic.com) account with an API key, and Node.js 20+ on a computer.

### 1. Get the code and install

```bash
git clone https://github.com/snehshah2107/saved-organizer.git
cd saved-organizer
npm install
npx wrangler login          # opens a browser to sign in to Cloudflare
```

### 2. Create the database

```bash
npx wrangler d1 create saved-organizer
```

Copy the `database_id` it prints into `wrangler.jsonc` (replace the `00000000-…` placeholder), then create the tables:

```bash
npm run db:migrate
```

### 3. Add your secrets

```bash
# A long random password that protects your app. Save it, because you'll need it on your phone.
openssl rand -hex 24
npx wrangler secret put APP_TOKEN          # paste the random string

npx wrangler secret put ANTHROPIC_API_KEY  # paste your key from console.anthropic.com
```

### 4. Deploy

```bash
npm run deploy
```

Wrangler prints your URL, for example `https://saved-organizer.<your-subdomain>.workers.dev`.

> **Auto-deploy from GitHub (optional):** in the Cloudflare dashboard, go to **Workers & Pages → saved-organizer → Settings → Build** and connect this repo. Every push to `main` then deploys automatically. Secrets and the database stay as you set them.

### 5. Add the app to your iPhone home screen

1. On your iPhone, open this in **Safari**: `https://<your-app-url>/#token=<your APP_TOKEN>`. The token in the link signs you in once.
2. Tap **Share → Add to Home Screen → Add**.
3. Open **Saved** from the home screen. Because a home-screen app keeps its own storage separate from Safari, sign in again if it asks: paste your token, or open the `#token=` link again.

### 6. Create the "Save to Saved" Shortcut

In the **Shortcuts** app:

1. Tap **+** to create a new shortcut, and name it **Save to Saved**.
2. Tap the **ⓘ** (or the name dropdown → **Details**) and turn on **Show in Share Sheet**.
3. At the top, set **Receive** to **URLs** and **Text** (turn off the other types). Under *If there's no input*, choose **Get Clipboard**.
4. Add the action **Get Contents of URL** and set it up:
   - **URL:** `https://<your-app-url>/api/posts`
   - Tap **Show More**, then:
   - **Method:** `POST`
   - **Headers:** add a header with key `Authorization` and value `Bearer <your APP_TOKEN>`
   - **Request Body:** `JSON`, then add a field with key `url`, type **Text**, and value **Shortcut Input** (pick it from the variables bar)
5. *(Optional: add a note while saving)* Before step 4, add **Ask for Input** (Text, prompt "Note?"). Then in the JSON body, add a second field with key `note` and value **Provided Input**.
6. Add **Show Notification** with the text `Saved ✓`.

Now in YouTube, X, Instagram, Safari, or any other app, tap **Share**, scroll the app row (or tap **More**), and pick **Save to Saved**. Long-press the shortcut in the share sheet's Favorites/Edit Actions list to move it near the top.

> X and Instagram sometimes share "text + link" instead of a bare URL. The app pulls the link out of whatever it receives, so this works either way. It also removes tracking junk like `?igsh=` and `?s=20`, and skips links you've already saved.

---

## Notes and limits

- **Instagram:** Instagram often hides post details from anything that isn't signed in. When that happens, Claude decides from the link, the account name, and your note, so a short note like "toddler craft" helps. You can always move a post by hand.
- **Privacy:** it's a single-user app protected by your `APP_TOKEN`. Anyone with the token can read and add posts, so keep it private. To rotate it, run `npx wrangler secret put APP_TOKEN` again, then update your Shortcut and sign in again.
- **Errors:** if Claude can't categorize a link (bad API key, out of credits), the card shows the reason. Tap **⋯ → Re-categorize with Claude** after fixing it.

## API

All endpoints need the header `Authorization: Bearer <APP_TOKEN>`.

| Method | Path | Body / query |
|---|---|---|
| `POST` | `/api/posts` | `{ "url": "…", "note"?: "…" }`, which also accepts form data or plain text containing a link |
| `GET` | `/api/posts` | `?category=<id\|none>&q=<search>&platform=<youtube\|x\|…>&limit=&offset=` |
| `PATCH` | `/api/posts/:id` | `{ "category_id"?, "note"?, "title"? }` |
| `DELETE` | `/api/posts/:id` | |
| `POST` | `/api/posts/:id/recategorize` | |
| `GET`/`POST` | `/api/categories` | `{ "name", "emoji"?, "description"? }` |
| `PATCH`/`DELETE` | `/api/categories/:id` | |

## Local development

```bash
cp .dev.vars.example .dev.vars    # fill in APP_TOKEN and ANTHROPIC_API_KEY
npm run db:migrate:local
npm run dev                       # http://localhost:8787/#token=<APP_TOKEN>
npm run typecheck
```

## Project layout

```
src/index.ts        Worker: auth, REST API, background processing
src/metadata.ts     URL cleanup, platform detection, oEmbed / Open Graph metadata
src/categorize.ts   Claude call (structured JSON output → category, title, summary, tags)
migrations/         D1 schema + default categories
public/             The PWA (index.html, app.js, styles.css, manifest, icons)
```
