import Anthropic from "@anthropic-ai/sdk";
import { categorize, type Category } from "./categorize";
import { extractUrl, fetchMetadata, normalizeUrl, detectPlatform } from "./metadata";

export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  APP_TOKEN: string;
  ANTHROPIC_API_KEY: string;
  CLAUDE_MODEL: string;
  ANTHROPIC_BASE_URL?: string; // optional, only for local testing against a mock
}

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });

const error = (message: string, status = 400) => json({ error: message }, status);

function timingSafeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  if (ab.length !== bb.length) return false;
  let diff = 0;
  for (let i = 0; i < ab.length; i++) diff |= ab[i] ^ bb[i];
  return diff === 0;
}

function isAuthorized(req: Request, env: Env): boolean {
  if (!env.APP_TOKEN) return false;
  const header = req.headers.get("authorization") ?? "";
  const token = header.replace(/^Bearer\s+/i, "") || req.headers.get("x-app-token") || "";
  return timingSafeEqual(token, env.APP_TOKEN);
}

const POST_SELECT = `
  SELECT p.id, p.url, p.platform, p.title, p.description, p.author, p.thumbnail, p.note,
         p.category_id, c.name AS category_name, c.emoji AS category_emoji,
         p.tags, p.summary, p.status, p.error, p.created_at
  FROM posts p LEFT JOIN categories c ON c.id = p.category_id`;

function rowToPost(r: any) {
  return { ...r, tags: JSON.parse(r.tags ?? "[]") };
}

async function getPost(env: Env, id: number) {
  const row = await env.DB.prepare(`${POST_SELECT} WHERE p.id = ?`).bind(id).first();
  return row ? rowToPost(row) : null;
}

/** Fetch metadata + ask Claude for a category. Runs after the response is sent. */
async function processPost(env: Env, id: number, keepCategory = false): Promise<void> {
  const post = await env.DB.prepare("SELECT url, note, category_id FROM posts WHERE id = ?")
    .bind(id)
    .first<{ url: string; note: string | null; category_id: number | null }>();
  if (!post) return;

  try {
    const meta = await fetchMetadata(post.url);
    await env.DB.prepare(
      `UPDATE posts SET title = COALESCE(?, title), description = COALESCE(?, description),
         author = COALESCE(?, author), thumbnail = COALESCE(?, thumbnail) WHERE id = ?`,
    )
      .bind(meta.title ?? null, meta.description ?? null, meta.author ?? null, meta.thumbnail ?? null, id)
      .run();

    if (!env.ANTHROPIC_API_KEY) throw new Error("ANTHROPIC_API_KEY is not set");
    const { results: categories } = await env.DB.prepare(
      "SELECT id, name, description FROM categories ORDER BY sort_order, name",
    ).all<Category>();

    const result = await categorize(
      env.ANTHROPIC_API_KEY,
      env.CLAUDE_MODEL || "claude-opus-5-5",
      env.ANTHROPIC_BASE_URL,
      categories,
      post.url,
      meta,
      post.note,
    );
    const cat = categories.find((c) => c.name === result.category);
    const categoryId = keepCategory && post.category_id ? post.category_id : (cat?.id ?? null);

    await env.DB.prepare(
      `UPDATE posts SET category_id = ?, title = ?, summary = ?, tags = ?, status = 'done', error = NULL
       WHERE id = ?`,
    )
      .bind(categoryId, result.title || meta.title || null, result.summary, JSON.stringify(result.tags), id)
      .run();
  } catch (e) {
    let message = e instanceof Error ? e.message : String(e);
    if (e instanceof Anthropic.AuthenticationError) message = "Invalid Anthropic API key";
    else if (e instanceof Anthropic.RateLimitError) message = "Claude rate limit hit; tap retry later";
    else if (e instanceof Anthropic.APIError) message = `Claude API error ${e.status}: ${e.message}`;
    console.error("processPost failed", id, message);
    await env.DB.prepare("UPDATE posts SET status = 'error', error = ? WHERE id = ?")
      .bind(message.slice(0, 500), id)
      .run();
  }
}

async function readBody(req: Request): Promise<Record<string, any>> {
  // iOS Shortcuts can send JSON, a form, or plain text depending on how the action is set up: accept all three.
  const type = req.headers.get("content-type") ?? "";
  if (type.includes("multipart/form-data")) return Object.fromEntries((await req.formData()).entries());
  const text = await req.text();
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === "object") return parsed;
  } catch {}
  if (type.includes("application/x-www-form-urlencoded")) return Object.fromEntries(new URLSearchParams(text));
  return { url: text };
}

async function handleApi(req: Request, env: Env, ctx: ExecutionContext, url: URL): Promise<Response> {
  if (!isAuthorized(req, env)) return error("Unauthorized", 401);

  const path = url.pathname.replace(/\/+$/, "");
  const method = req.method;
  let m: RegExpMatchArray | null;

  if (path === "/api/ping") return json({ ok: true });

  // ---- Posts ----------------------------------------------------------------
  if (path === "/api/posts" && method === "POST") {
    const body = await readBody(req);
    // The iOS share sheet sometimes sends "some text https://..." rather than a bare URL.
    const raw = extractUrl(String(body.url ?? body.text ?? ""));
    if (!raw) return error("No link found in what was shared");
    let normalized: string;
    try {
      normalized = normalizeUrl(raw);
    } catch {
      return error("That doesn't look like a valid link");
    }
    const note = body.note ? String(body.note).slice(0, 1000) : null;

    const existing = await env.DB.prepare("SELECT id FROM posts WHERE url = ?").bind(normalized).first<{ id: number }>();
    if (existing) return json({ duplicate: true, post: await getPost(env, existing.id) });

    const platform = detectPlatform(new URL(normalized));
    const inserted = await env.DB.prepare(
      "INSERT INTO posts (url, platform, note, title) VALUES (?, ?, ?, ?) RETURNING id",
    )
      .bind(normalized, platform, note, normalized)
      .first<{ id: number }>();
    const id = inserted!.id;

    // Respond immediately so the Shortcut finishes fast; categorize in the background.
    ctx.waitUntil(processPost(env, id));
    return json({ duplicate: false, post: await getPost(env, id) }, 201);
  }

  if (path === "/api/posts" && method === "GET") {
    const where: string[] = [];
    const binds: unknown[] = [];
    const category = url.searchParams.get("category");
    if (category === "none") where.push("p.category_id IS NULL");
    else if (category) {
      where.push("p.category_id = ?");
      binds.push(Number(category));
    }
    const platform = url.searchParams.get("platform");
    if (platform) {
      where.push("p.platform = ?");
      binds.push(platform);
    }
    const q = url.searchParams.get("q")?.trim();
    if (q) {
      const fields = ["title", "description", "summary", "note", "tags", "author", "url"];
      where.push(`(${fields.map((f) => `p.${f} LIKE ?`).join(" OR ")})`);
      binds.push(...fields.map(() => `%${q}%`));
    }
    const limit = Math.min(Number(url.searchParams.get("limit") ?? 50) || 50, 200);
    const offset = Math.max(Number(url.searchParams.get("offset") ?? 0) || 0, 0);
    const sql = `${POST_SELECT} ${where.length ? "WHERE " + where.join(" AND ") : ""}
                 ORDER BY p.created_at DESC, p.id DESC LIMIT ${limit + 1} OFFSET ${offset}`;
    const { results } = await env.DB.prepare(sql).bind(...binds).all();
    return json({ posts: results.slice(0, limit).map(rowToPost), hasMore: results.length > limit });
  }

  if ((m = path.match(/^\/api\/posts\/(\d+)$/))) {
    const id = Number(m[1]);
    if (method === "GET") {
      const post = await getPost(env, id);
      return post ? json({ post }) : error("Not found", 404);
    }
    if (method === "PATCH") {
      const body = await readBody(req);
      const sets: string[] = [];
      const binds: unknown[] = [];
      if ("category_id" in body) {
        sets.push("category_id = ?");
        binds.push(body.category_id === null ? null : Number(body.category_id));
      }
      for (const field of ["note", "title"] as const) {
        if (field in body) {
          sets.push(`${field} = ?`);
          binds.push(body[field] === null ? null : String(body[field]).slice(0, 1000));
        }
      }
      if (!sets.length) return error("Nothing to update");
      await env.DB.prepare(`UPDATE posts SET ${sets.join(", ")} WHERE id = ?`).bind(...binds, id).run();
      return json({ post: await getPost(env, id) });
    }
    if (method === "DELETE") {
      await env.DB.prepare("DELETE FROM posts WHERE id = ?").bind(id).run();
      return json({ ok: true });
    }
  }

  if ((m = path.match(/^\/api\/posts\/(\d+)\/recategorize$/)) && method === "POST") {
    const id = Number(m[1]);
    await env.DB.prepare("UPDATE posts SET status = 'pending', error = NULL WHERE id = ?").bind(id).run();
    ctx.waitUntil(processPost(env, id));
    return json({ post: await getPost(env, id) });
  }

  // ---- Categories -----------------------------------------------------------
  if (path === "/api/categories" && method === "GET") {
    const { results } = await env.DB.prepare(
      `SELECT c.id, c.name, c.emoji, c.description, c.sort_order, COUNT(p.id) AS count
       FROM categories c LEFT JOIN posts p ON p.category_id = c.id
       GROUP BY c.id ORDER BY c.sort_order, c.name`,
    ).all();
    const total = await env.DB.prepare("SELECT COUNT(*) AS n FROM posts").first<{ n: number }>();
    return json({ categories: results, total: total?.n ?? 0 });
  }

  if (path === "/api/categories" && method === "POST") {
    const body = await readBody(req);
    const name = String(body.name ?? "").trim().slice(0, 40);
    if (!name) return error("Category name is required");
    try {
      const row = await env.DB.prepare(
        `INSERT INTO categories (name, emoji, description, sort_order)
         VALUES (?, ?, ?, (SELECT COALESCE(MAX(sort_order), 0) + 10 FROM categories WHERE name <> 'Other'))
         RETURNING *`,
      )
        .bind(name, String(body.emoji || "📁").slice(0, 8), String(body.description ?? "").slice(0, 300))
        .first();
      return json({ category: row }, 201);
    } catch {
      return error("A category with that name already exists", 409);
    }
  }

  if ((m = path.match(/^\/api\/categories\/(\d+)$/))) {
    const id = Number(m[1]);
    if (method === "PATCH") {
      const body = await readBody(req);
      const sets: string[] = [];
      const binds: unknown[] = [];
      for (const [field, max] of [["name", 40], ["emoji", 8], ["description", 300]] as const) {
        if (field in body) {
          sets.push(`${field} = ?`);
          binds.push(String(body[field]).trim().slice(0, max));
        }
      }
      if (!sets.length) return error("Nothing to update");
      await env.DB.prepare(`UPDATE categories SET ${sets.join(", ")} WHERE id = ?`).bind(...binds, id).run();
      return json({ ok: true });
    }
    if (method === "DELETE") {
      // Posts in a deleted category become uncategorized (ON DELETE SET NULL needs FK enforcement, so do it explicitly).
      await env.DB.batch([
        env.DB.prepare("UPDATE posts SET category_id = NULL WHERE category_id = ?").bind(id),
        env.DB.prepare("DELETE FROM categories WHERE id = ?").bind(id),
      ]);
      return json({ ok: true });
    }
  }

  return error("Not found", 404);
}

export default {
  async fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname.startsWith("/api/")) {
      try {
        return await handleApi(req, env, ctx, url);
      } catch (e) {
        console.error(e);
        return error("Server error", 500);
      }
    }
    return env.ASSETS.fetch(req);
  },
} satisfies ExportedHandler<Env>;
