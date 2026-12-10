// Saved: a tiny vanilla-JS PWA over the Worker API.

const $ = (sel) => document.querySelector(sel);
const TOKEN_KEY = "saved.token";
const PAGE = 40;

const state = {
  token: localStorage.getItem(TOKEN_KEY) || "",
  categories: [],
  total: 0,
  filter: "all", // "all" | "none" | category id
  q: "",
  posts: [],
  hasMore: false,
  pollTimer: null,
};

// ---------- helpers ----------
const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

function toast(msg, ms = 2200) {
  const el = $("#toast");
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => (el.hidden = true), ms);
}

async function api(path, { method = "GET", body } = {}) {
  const res = await fetch(path, {
    method,
    headers: {
      authorization: `Bearer ${state.token}`,
      ...(body ? { "content-type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 401) {
    signOut();
    throw new Error("Please sign in again");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

function timeAgo(iso) {
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  if (s < 86400 * 7) return `${Math.floor(s / 86400)}d`;
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

const PLATFORM = {
  youtube: { label: "YouTube", color: "#e62117", svg: '<rect x="2.5" y="5" width="19" height="14" rx="4"/><path d="m10 9 5 3-5 3z" fill="currentColor"/>' },
  x: { label: "X", color: "currentColor", svg: '<path d="M4 4l16 16M20 4 4 20"/>' },
  instagram: { label: "Instagram", color: "#d6249f", svg: '<rect x="3" y="3" width="18" height="18" rx="5"/><circle cx="12" cy="12" r="4"/><circle cx="17.5" cy="6.5" r="0.6" fill="currentColor"/>' },
  tiktok: { label: "TikTok", color: "currentColor", svg: '<path d="M14 3v11.5a3.5 3.5 0 1 1-3.5-3.5"/><path d="M14 3c.5 2.5 2.5 4 5 4"/>' },
  linkedin: { label: "LinkedIn", color: "#0a66c2", svg: '<rect x="3" y="3" width="18" height="18" rx="3"/><path d="M8 10v7M8 7v.01M12 17v-4a2 2 0 0 1 4 0v4M12 10v7"/>' },
  facebook: { label: "Facebook", color: "#1877f2", svg: '<circle cx="12" cy="12" r="9"/><path d="M15 8h-1.5A2.5 2.5 0 0 0 11 10.5V21M9 13h5"/>' },
  reddit: { label: "Reddit", color: "#ff4500", svg: '<circle cx="12" cy="13" r="7"/><circle cx="9.5" cy="13" r="0.8" fill="currentColor"/><circle cx="14.5" cy="13" r="0.8" fill="currentColor"/><path d="M12 6l1-3 3 1"/>' },
  pinterest: { label: "Pinterest", color: "#e60023", svg: '<circle cx="12" cy="12" r="9"/><path d="m11 21 2-8M10 13a3 3 0 1 1 4 1"/>' },
  threads: { label: "Threads", color: "currentColor", svg: '<path d="M16 11c0-3-2-4.5-4-4.5S7.5 8 7.5 12s2 6 5 6 4.5-2 4.5-4-1.5-3-4-3-3.5 1-3.5 2.2S10.5 15 12 15s3-1 3.5-4"/>' },
  web: { label: "Web", color: "currentColor", svg: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/>' },
};
const pfIcon = (p, cls = "pf") => {
  const d = PLATFORM[p] || PLATFORM.web;
  return `<svg class="${cls}" viewBox="0 0 24 24" style="color:${d.color}" aria-label="${d.label}">${d.svg}</svg>`;
};

// ---------- auth ----------
function signOut() {
  localStorage.removeItem(TOKEN_KEY);
  state.token = "";
  showLogin();
}

function showLogin() {
  $("#app").hidden = true;
  $("#login").hidden = false;
}

async function tryToken(token) {
  const res = await fetch("/api/ping", { headers: { authorization: `Bearer ${token}` } });
  return res.ok;
}

$("#login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const token = $("#login-token").value.trim();
  const err = $("#login-error");
  err.hidden = true;
  if (await tryToken(token)) {
    state.token = token;
    localStorage.setItem(TOKEN_KEY, token);
    start();
  } else {
    err.textContent = "That token didn't work.";
    err.hidden = false;
  }
});

// ---------- data ----------
async function loadCategories() {
  const data = await api("/api/categories");
  state.categories = data.categories;
  state.total = data.total;
  renderChips();
}

async function loadPosts({ append = false } = {}) {
  const params = new URLSearchParams({ limit: PAGE, offset: append ? state.posts.length : 0 });
  if (state.filter !== "all") params.set("category", state.filter);
  if (state.q) params.set("q", state.q);
  const data = await api(`/api/posts?${params}`);
  state.posts = append ? [...state.posts, ...data.posts] : data.posts;
  state.hasMore = data.hasMore;
  renderList();
  schedulePoll();
}

// Refresh while Claude is still working on any visible post.
function schedulePoll() {
  clearTimeout(state.pollTimer);
  if (!state.posts.some((p) => p.status === "pending")) return;
  state.pollTimer = setTimeout(async () => {
    const pending = state.posts.filter((p) => p.status === "pending");
    const fresh = await Promise.all(pending.map((p) => api(`/api/posts/${p.id}`).then((d) => d.post).catch(() => null)));
    let changed = false;
    for (const f of fresh) {
      if (!f) continue;
      const i = state.posts.findIndex((p) => p.id === f.id);
      if (i >= 0 && f.status !== "pending") {
        state.posts[i] = f;
        changed = true;
      }
    }
    if (changed) {
      renderList();
      loadCategories();
    }
    schedulePoll();
  }, 2500);
}

// ---------- render ----------
function renderChips() {
  const uncategorized = state.total - state.categories.reduce((n, c) => n + c.count, 0);
  const chips = [
    { key: "all", label: "All", n: state.total },
    ...state.categories.map((c) => ({ key: String(c.id), label: `${c.emoji} ${c.name}`, n: c.count })),
    ...(uncategorized > 0 ? [{ key: "none", label: "Uncategorized", n: uncategorized }] : []),
  ];
  $("#chips").innerHTML = chips
    .map(
      (c) =>
        `<button class="chip ${state.filter === c.key ? "active" : ""}" data-key="${c.key}">${esc(c.label)}<span class="n">${c.n}</span></button>`,
    )
    .join("");
  const cat = state.categories.find((c) => String(c.id) === state.filter);
  $("#heading").textContent = cat ? cat.name : state.filter === "none" ? "Uncategorized" : "Saved";
}

function renderList() {
  const list = $("#list");
  list.innerHTML = state.posts.map(cardHtml).join("");
  $("#load-more").hidden = !state.hasMore;
  const empty = $("#empty");
  if (state.posts.length) {
    empty.hidden = true;
  } else {
    empty.hidden = false;
    empty.innerHTML = state.q
      ? `<strong>No matches</strong>Nothing matches “${esc(state.q)}”.`
      : state.total === 0
        ? `<strong>Nothing saved yet</strong>Share a post to the <em>Save to Saved</em> shortcut, or tap + to paste a link.`
        : `<strong>Empty category</strong>Nothing here yet.`;
  }
}

function cardHtml(p) {
  const pf = PLATFORM[p.platform] || PLATFORM.web;
  // Platform icon sits underneath; the image covers it and removes itself if it fails to load.
  const thumb = `<div class="thumb">${pfIcon(p.platform)}${
    p.thumbnail ? `<img src="${esc(p.thumbnail)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()">` : ""
  }</div>`;
  const summary =
    p.status === "error" ? `Couldn't categorize: ${esc(p.error)}` : p.status === "pending" ? "" : esc(p.summary || p.description || "");
  const tags = (p.tags || []).map((t) => `<span class="tag">#${esc(t)}</span>`).join(" ");
  return `
  <li class="card status-${p.status}" data-id="${p.id}">
    <a class="cover" href="${esc(p.url)}" target="_blank" rel="noopener" aria-label="Open ${esc(p.title || p.url)}"></a>
    ${thumb}
    <div class="card-body">
      <p class="card-title">${esc(p.title || p.url)}</p>
      <p class="card-summary">${summary}</p>
      ${p.note ? `<p class="card-note">“${esc(p.note)}”</p>` : ""}
      <div class="card-meta">
        ${pfIcon(p.platform)} ${p.author ? esc(p.author) + " ·" : esc(pf.label) + " ·"} ${timeAgo(p.created_at)}
        ${p.category_name ? `<span class="pill">${esc(p.category_emoji)} ${esc(p.category_name)}</span>` : ""}
        ${tags}
      </div>
    </div>
    <button class="more" aria-label="More actions" data-action="more">
      <svg viewBox="0 0 24 24"><circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/></svg>
    </button>
  </li>`;
}

// ---------- sheet ----------
function openSheet(html, onMount) {
  $("#sheet-body").innerHTML = html;
  $("#sheet").hidden = false;
  $("#sheet-backdrop").hidden = false;
  onMount?.($("#sheet-body"));
}
function closeSheet() {
  $("#sheet").hidden = true;
  $("#sheet-backdrop").hidden = true;
  $("#sheet-body").innerHTML = "";
}
$("#sheet-backdrop").addEventListener("click", closeSheet);

// Swipe the sheet down to close.
(() => {
  let startY = null;
  const sheet = $("#sheet");
  sheet.addEventListener("touchstart", (e) => {
    startY = sheet.scrollTop <= 0 ? e.touches[0].clientY : null;
  });
  sheet.addEventListener("touchmove", (e) => {
    if (startY == null) return;
    const dy = e.touches[0].clientY - startY;
    if (dy > 0) sheet.style.transform = `translateY(${dy}px)`;
  });
  sheet.addEventListener("touchend", (e) => {
    if (startY == null) return;
    const dy = e.changedTouches[0].clientY - startY;
    sheet.style.transform = "";
    startY = null;
    if (dy > 90) closeSheet();
  });
})();

// ---------- add link ----------
function openAdd(prefill = "") {
  openSheet(
    `<h2>Save a link</h2>
     <form id="add-form">
       <div class="field">
         <label for="add-url">Link</label>
         <div class="row" style="flex:none">
           <input id="add-url" type="url" inputmode="url" placeholder="https://…" value="${esc(prefill)}" required style="flex:1" />
         </div>
       </div>
       <button type="button" id="add-paste" class="btn ghost" style="margin:-4px 0 8px;padding:6px 0">Paste from clipboard</button>
       <div class="field">
         <label for="add-note">Note (optional, helps Claude categorize)</label>
         <textarea id="add-note" placeholder="e.g. try this for Sunday dinner"></textarea>
       </div>
       <button class="btn primary block" type="submit">Save</button>
     </form>`,
    (root) => {
      root.querySelector("#add-paste").addEventListener("click", async () => {
        try {
          root.querySelector("#add-url").value = (await navigator.clipboard.readText()).trim();
        } catch {
          toast("Clipboard not available, paste manually");
        }
      });
      root.querySelector("#add-form").addEventListener("submit", async (e) => {
        e.preventDefault();
        const btn = e.target.querySelector("button[type=submit]");
        btn.disabled = true;
        try {
          const data = await api("/api/posts", {
            method: "POST",
            body: { url: root.querySelector("#add-url").value, note: root.querySelector("#add-note").value || undefined },
          });
          closeSheet();
          toast(data.duplicate ? "Already saved" : "Saved, categorizing…");
          state.filter = "all";
          await Promise.all([loadCategories(), loadPosts()]);
        } catch (err) {
          toast(err.message);
          btn.disabled = false;
        }
      });
    },
  );
}
$("#btn-add").addEventListener("click", () => openAdd());

// ---------- post actions ----------
function openPostMenu(post) {
  const cats = state.categories
    .map(
      (c) =>
        `<li><button data-cat="${c.id}" class="${post.category_id === c.id ? "selected" : ""}">${esc(c.emoji)} ${esc(c.name)}</button></li>`,
    )
    .join("");
  openSheet(
    `<h2 style="display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden">${esc(post.title || post.url)}</h2>
     <ul class="menu">
       <li><button data-act="open">↗︎ Open</button></li>
       <li><button data-act="copy">⧉ Copy link</button></li>
       <li><button data-act="note">✎ ${post.note ? "Edit" : "Add"} note</button></li>
       <li><button data-act="retry">✨ Re-categorize with Claude</button></li>
     </ul>
     <h3>Move to category</h3>
     <ul class="menu">${cats}</ul>
     <h3></h3>
     <ul class="menu"><li><button data-act="delete" class="danger">Delete</button></li></ul>`,
    (root) => {
      root.addEventListener("click", async (e) => {
        const b = e.target.closest("button");
        if (!b) return;
        try {
          if (b.dataset.cat) {
            await api(`/api/posts/${post.id}`, { method: "PATCH", body: { category_id: Number(b.dataset.cat) } });
            closeSheet();
            toast("Moved");
            await Promise.all([loadCategories(), loadPosts()]);
          } else if (b.dataset.act === "open") {
            window.open(post.url, "_blank", "noopener");
            closeSheet();
          } else if (b.dataset.act === "copy") {
            await navigator.clipboard.writeText(post.url);
            closeSheet();
            toast("Link copied");
          } else if (b.dataset.act === "note") {
            openNote(post);
          } else if (b.dataset.act === "retry") {
            await api(`/api/posts/${post.id}/recategorize`, { method: "POST" });
            closeSheet();
            await loadPosts();
          } else if (b.dataset.act === "delete") {
            if (!confirm("Delete this saved post?")) return;
            await api(`/api/posts/${post.id}`, { method: "DELETE" });
            closeSheet();
            toast("Deleted");
            await Promise.all([loadCategories(), loadPosts()]);
          }
        } catch (err) {
          toast(err.message);
        }
      });
    },
  );
}

function openNote(post) {
  openSheet(
    `<h2>Note</h2>
     <form id="note-form">
       <div class="field"><textarea id="note-text" placeholder="Why did you save this?">${esc(post.note || "")}</textarea></div>
       <button class="btn primary block" type="submit">Save note</button>
     </form>`,
    (root) => {
      root.querySelector("#note-text").focus();
      root.querySelector("#note-form").addEventListener("submit", async (e) => {
        e.preventDefault();
        await api(`/api/posts/${post.id}`, { method: "PATCH", body: { note: root.querySelector("#note-text").value || null } });
        closeSheet();
        await loadPosts();
      });
    },
  );
}

$("#list").addEventListener("click", (e) => {
  const more = e.target.closest("[data-action=more]");
  if (!more) return;
  e.preventDefault();
  const id = Number(more.closest(".card").dataset.id);
  const post = state.posts.find((p) => p.id === id);
  if (post) openPostMenu(post);
});

// ---------- settings / categories ----------
function openSettings() {
  const rows = state.categories
    .map(
      (c) => `<li class="cat-row">
        <span style="font-size:20px">${esc(c.emoji)}</span>
        <div class="grow"><div>${esc(c.name)} <span class="hint">· ${c.count}</span></div><div class="desc">${esc(c.description)}</div></div>
        <button class="icon-btn" data-edit="${c.id}" aria-label="Edit ${esc(c.name)}"><svg viewBox="0 0 24 24" style="width:18px;height:18px"><path d="M4 20h4L19 9l-4-4L4 16z"/></svg></button>
      </li>`,
    )
    .join("");
  openSheet(
    `<h2>Settings</h2>
     <h3>Categories</h3>
     <ul class="menu">${rows}</ul>
     <button class="btn ghost" data-act="add-cat" style="padding-left:0">+ Add category</button>
     <p class="hint">Claude reads each category's description when it files a link, so a clear description gives better results.</p>
     <h3>iPhone share sheet</h3>
     <p class="hint">Your Shortcut needs this address and your app token (see the README for the full steps):</p>
     <div class="code">${esc(location.origin)}/api/posts</div>
     <div class="row" style="margin-top:8px">
       <button class="btn" data-act="copy-url">Copy address</button>
       <button class="btn" data-act="copy-token">Copy token</button>
     </div>
     <h3></h3>
     <button class="btn block danger" data-act="signout">Sign out</button>`,
    (root) => {
      root.addEventListener("click", async (e) => {
        const b = e.target.closest("button");
        if (!b) return;
        if (b.dataset.edit) openCategoryEditor(state.categories.find((c) => c.id === Number(b.dataset.edit)));
        else if (b.dataset.act === "add-cat") openCategoryEditor(null);
        else if (b.dataset.act === "copy-url") {
          await navigator.clipboard.writeText(`${location.origin}/api/posts`);
          toast("Address copied");
        } else if (b.dataset.act === "copy-token") {
          await navigator.clipboard.writeText(state.token);
          toast("Token copied");
        } else if (b.dataset.act === "signout") {
          closeSheet();
          signOut();
        }
      });
    },
  );
}
$("#btn-settings").addEventListener("click", openSettings);

function openCategoryEditor(cat) {
  openSheet(
    `<h2>${cat ? "Edit category" : "New category"}</h2>
     <form id="cat-form">
       <div class="row">
         <div class="field" style="flex:0 0 72px"><label>Emoji</label><input id="cat-emoji" value="${esc(cat?.emoji || "📁")}" maxlength="8" style="text-align:center" /></div>
         <div class="field"><label>Name</label><input id="cat-name" value="${esc(cat?.name || "")}" required maxlength="40" /></div>
       </div>
       <div class="field"><label>What belongs here? (Claude uses this)</label>
         <textarea id="cat-desc" maxlength="300" placeholder="e.g. Travel ideas, hotels, itineraries and packing tips">${esc(cat?.description || "")}</textarea></div>
       <button class="btn primary block" type="submit">Save</button>
       ${cat ? `<button class="btn block danger" type="button" id="cat-del" style="margin-top:8px">Delete category</button>` : ""}
     </form>`,
    (root) => {
      root.querySelector("#cat-form").addEventListener("submit", async (e) => {
        e.preventDefault();
        const body = {
          name: root.querySelector("#cat-name").value,
          emoji: root.querySelector("#cat-emoji").value,
          description: root.querySelector("#cat-desc").value,
        };
        try {
          if (cat) await api(`/api/categories/${cat.id}`, { method: "PATCH", body });
          else await api("/api/categories", { method: "POST", body });
          await loadCategories();
          openSettings();
        } catch (err) {
          toast(err.message);
        }
      });
      root.querySelector("#cat-del")?.addEventListener("click", async () => {
        if (!confirm(`Delete “${cat.name}”? Its posts become Uncategorized.`)) return;
        await api(`/api/categories/${cat.id}`, { method: "DELETE" });
        if (state.filter === String(cat.id)) state.filter = "all";
        await Promise.all([loadCategories(), loadPosts()]);
        openSettings();
      });
    },
  );
}

// ---------- filters ----------
$("#chips").addEventListener("click", (e) => {
  const chip = e.target.closest(".chip");
  if (!chip) return;
  state.filter = chip.dataset.key;
  renderChips();
  window.scrollTo({ top: 0 });
  loadPosts().catch((err) => toast(err.message));
});

let searchTimer;
$("#search").addEventListener("input", (e) => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    state.q = e.target.value.trim();
    loadPosts().catch((err) => toast(err.message));
  }, 250);
});

$("#load-more").addEventListener("click", () => loadPosts({ append: true }).catch((err) => toast(err.message)));

// Refresh when coming back to the app (e.g. after sharing from another app).
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && state.token) {
    loadCategories().catch(() => {});
    loadPosts().catch(() => {});
  }
});

// ---------- boot ----------
async function start() {
  $("#login").hidden = true;
  $("#app").hidden = false;
  try {
    await Promise.all([loadCategories(), loadPosts()]);
  } catch (err) {
    toast(err.message);
  }
  // Support /?add=<url> (handy from a Shortcut or bookmarklet).
  const add = new URLSearchParams(location.search).get("add");
  if (add) {
    history.replaceState(null, "", "/");
    openAdd(add);
  }
}

// Allow one-time sign-in links: https://your-app/#token=XXXX
const hashToken = new URLSearchParams(location.hash.slice(1)).get("token");
if (hashToken) {
  history.replaceState(null, "", location.pathname + location.search);
  if (await tryToken(hashToken)) {
    state.token = hashToken;
    localStorage.setItem(TOKEN_KEY, hashToken);
  }
}

if (state.token) start();
else showLogin();
