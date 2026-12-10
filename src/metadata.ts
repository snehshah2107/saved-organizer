// Pulls a title / description / thumbnail for a shared link, using each
// platform's public oEmbed endpoint where one exists and Open Graph tags otherwise.

export interface LinkMeta {
  platform: string;
  title?: string;
  description?: string;
  author?: string;
  thumbnail?: string;
}

const TRACKING_PARAMS = [
  /^utm_/i, /^si$/i, /^igsh$/i, /^igshid$/i, /^fbclid$/i, /^gclid$/i,
  /^ref$/i, /^ref_src$/i, /^ref_url$/i, /^feature$/i, /^mibextid$/i, /^_r$/i,
];

/** Pull the first http(s) URL out of whatever the share sheet handed us. */
export function extractUrl(input: string): string | null {
  const match = input.match(/https?:\/\/[^\s<>"']+/i);
  if (!match) return null;
  return match[0].replace(/[),.;!?]+$/, "");
}

export function detectPlatform(url: URL): string {
  const h = url.hostname.replace(/^(www\.|m\.|mobile\.)/, "");
  if (h === "youtu.be" || h.endsWith("youtube.com")) return "youtube";
  if (h === "x.com" || h === "twitter.com" || h.endsWith(".x.com")) return "x";
  if (h.endsWith("instagram.com")) return "instagram";
  if (h.endsWith("tiktok.com")) return "tiktok";
  if (h.endsWith("linkedin.com") || h === "lnkd.in") return "linkedin";
  if (h.endsWith("facebook.com") || h === "fb.watch") return "facebook";
  if (h.endsWith("reddit.com") || h === "redd.it") return "reddit";
  if (h.endsWith("pinterest.com") || h === "pin.it") return "pinterest";
  if (h.endsWith("threads.net") || h.endsWith("threads.com")) return "threads";
  return "web";
}

/** Canonical form used for de-duplication: drop tracking params and fragments. */
export function normalizeUrl(raw: string): string {
  const url = new URL(raw);
  url.hash = "";
  if (url.hostname === "twitter.com" || url.hostname === "mobile.twitter.com" || url.hostname === "www.twitter.com") {
    url.hostname = "x.com";
  }
  const platform = detectPlatform(url);
  for (const key of [...url.searchParams.keys()]) {
    const isXShareParam = platform === "x" && (key === "s" || key === "t");
    if (isXShareParam || TRACKING_PARAMS.some((re) => re.test(key))) url.searchParams.delete(key);
  }
  if (platform === "instagram" && url.pathname.length > 1 && !url.pathname.endsWith("/")) url.pathname += "/";
  return url.toString();
}

const UA =
  "Mozilla/5.0 (compatible; SavedPostsHub/1.0; +https://github.com/) facebookexternalhit/1.1";

async function fetchJson(url: string): Promise<any | null> {
  try {
    const res = await fetch(url, { headers: { "user-agent": UA }, signal: AbortSignal.timeout(8000) });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

function stripHtml(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&mdash;/g, "—")
    .trim();
}

async function fromOpenGraph(url: string): Promise<Omit<LinkMeta, "platform">> {
  const meta: Record<string, string> = {};
  let docTitle = "";
  try {
    const res = await fetch(url, {
      headers: { "user-agent": UA, accept: "text/html,application/xhtml+xml" },
      redirect: "follow",
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok || !(res.headers.get("content-type") ?? "").includes("html")) return {};
    await new HTMLRewriter()
      .on("meta", {
        element(el) {
          const key = (el.getAttribute("property") ?? el.getAttribute("name") ?? "").toLowerCase();
          const content = el.getAttribute("content");
          if (key && content && !(key in meta)) meta[key] = content;
        },
      })
      .on("title", {
        text(t) {
          docTitle += t.text;
        },
      })
      .transform(res)
      .arrayBuffer();
  } catch {
    return {};
  }
  return {
    title: meta["og:title"] ?? meta["twitter:title"] ?? (docTitle.trim() || undefined),
    description: meta["og:description"] ?? meta["twitter:description"] ?? meta["description"],
    thumbnail: meta["og:image"] ?? meta["twitter:image"],
    author: meta["author"] ?? meta["og:site_name"],
  };
}

export async function fetchMetadata(rawUrl: string): Promise<LinkMeta> {
  const url = new URL(rawUrl);
  const platform = detectPlatform(url);
  const enc = encodeURIComponent(rawUrl);

  if (platform === "youtube") {
    const o = await fetchJson(`https://www.youtube.com/oembed?format=json&url=${enc}`);
    if (o) return { platform, title: o.title, author: o.author_name, thumbnail: o.thumbnail_url };
  }

  if (platform === "x") {
    const o = await fetchJson(`https://publish.twitter.com/oembed?omit_script=1&dnt=1&url=${enc}`);
    if (o) {
      const p = /<p[^>]*>([\s\S]*?)<\/p>/i.exec(o.html ?? "");
      const text = p ? stripHtml(p[1]) : undefined;
      return {
        platform,
        title: text ? text.slice(0, 140) : `Post by ${o.author_name}`,
        description: text,
        author: o.author_name,
      };
    }
  }

  if (platform === "tiktok") {
    const o = await fetchJson(`https://www.tiktok.com/oembed?url=${enc}`);
    if (o) return { platform, title: o.title, author: o.author_name, thumbnail: o.thumbnail_url };
  }

  // Instagram, LinkedIn, Reddit, blogs, recipe sites, ...: Open Graph tags.
  // (Instagram sometimes hides these behind a login wall; Claude then works
  // from the URL and your note, and you can fix the category by hand.)
  return { platform, ...(await fromOpenGraph(rawUrl)) };
}
