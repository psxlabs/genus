/**
 * genus_1912_autosync.js — Drop-in Auto-Sync & Verified SSO Bridge
 * Place in your `psxlabs.github.io/genus` repository and include:
 *   <script src="genus_1912_autosync.js"></script>
 *
 * Configure your Genus Sync API Key (copy from 1912 Dashboard -> 🛡️ Rights -> Manual Bulk Paste & Sync Key):
 *   window.GENUS_1912_SYNC_KEY = "YOUR_SYNC_KEY_HERE";
 *
 * Features:
 * 1. Automatically watches localStorage user changes on psxlabs.github.io/genus and pushes them
 *    in real time to your live 1912 server (/api/genus/sync-users).
 * 2. Exposes `Genus1912Bridge.syncUsers(usersArray, { pruneMissing })` for Firebase/Supabase apps.
 * 3. Exposes `Genus1912Bridge.open1912SSO(userId, password)` for 1-click verified login to /1912/.
 */
(function () {
  const TUNNEL_POINTER_URL = "https://psxlabs.github.io/1912/tunnel.json";
  const PORTAL_1912_URL = "https://psxlabs.github.io/1912/";
  let cachedApiUrl = "";
  let cachedAt = 0;
  let lastPushedFp = "";
  let debounceTimer = null;

  async function get1912ApiUrl(force = false) {
    if (!force && cachedApiUrl && Date.now() - cachedAt < 60000) return cachedApiUrl;
    const res = await fetch(`${TUNNEL_POINTER_URL}?t=${Date.now()}`, { cache: "no-store" });
    if (!res.ok) throw new Error("1912 tunnel.json not reachable");
    const j = await res.json();
    if (!j || !j.api_url) throw new Error("Invalid tunnel.json");
    cachedApiUrl = String(j.api_url).replace(/\/+$/, "");
    cachedAt = Date.now();
    return cachedApiUrl;
  }

  function getSyncKey() {
    return (
      window.GENUS_1912_SYNC_KEY ||
      localStorage.getItem("genus_1912_sync_key") ||
      ""
    ).trim();
  }

  function normalizeUserRecord(item, fallbackKey = "") {
    if (!item || typeof item !== "object") return null;
    const uid = String(
      item.user_id || item.userid || item.username || item.login || item.id || item.email || fallbackKey || ""
    ).trim().toLowerCase().replace(/\s+/g, "");
    const pwd = String(item.password || item.pass || item.pwd || item.pin || "").trim();
    const phash = String(item.password_hash || item.passwordHash || item.passHash || item.hash || item.sha256 || "").trim();
    if (!uid || uid.length < 2 || (!pwd && !phash)) return null;
    return {
      user_id: uid,
      name: String(item.name || item.fullName || item.full_name || item.displayName || uid).trim(),
      password: pwd,
      password_hash: phash,
      genus_role: String(item.genus_role || item.role || item.type || "Viewer").trim(),
      active: item.active !== undefined ? Boolean(item.active) : (String(item.status || "").toLowerCase() !== "disabled"),
    };
  }

  function scanLocalStorageUsers() {
    const out = [];
    const seen = new Set();
    const add = (rec, fk) => {
      const n = normalizeUserRecord(rec, fk);
      if (n && !seen.has(n.user_id)) {
        seen.add(n.user_id);
        out.push(n);
      }
    };
    const priority = [
      "genus_users", "genusUsers", "genus_portal_users", "genus_registered_users",
      "portal_users", "registeredUsers", "registered_users", "app_users", "users", "auth_users"
    ];
    const keys = [...new Set([...priority, ...Object.keys(localStorage)])];
    for (const k of keys) {
      if (/uppcl_live|1912_theme|1912_handoff|1912_sync_key/i.test(k)) continue;
      let raw = "";
      try { raw = localStorage.getItem(k) || ""; } catch (_) { continue; }
      const tr = raw.trim();
      if (!tr || (tr[0] !== "[" && tr[0] !== "{")) continue;
      try {
        const parsed = JSON.parse(tr);
        if (Array.isArray(parsed)) parsed.forEach(x => add(x));
        else if (parsed && typeof parsed === "object") {
          if (Array.isArray(parsed.users)) parsed.users.forEach(x => add(x));
          else if (Array.isArray(parsed.accounts)) parsed.accounts.forEach(x => add(x));
          else Object.entries(parsed).forEach(([mk, mv]) => add(mv, mk));
        }
      } catch (_) {}
    }
    return out;
  }

  async function syncUsers(usersInput, opts = {}) {
    const syncKey = (opts.syncKey || getSyncKey()).trim();
    if (!syncKey) return { ok: false, skipped: true, reason: "Missing GENUS_1912_SYNC_KEY" };

    const list = (Array.isArray(usersInput) ? usersInput : scanLocalStorageUsers())
      .map(u => normalizeUserRecord(u))
      .filter(Boolean);
    if (!list.length) return { ok: false, skipped: true, reason: "No valid users to sync" };

    const fp = JSON.stringify(list);
    if (!opts.force && fp === lastPushedFp) return { ok: true, unchanged: true };

    const apiUrl = await get1912ApiUrl(Boolean(opts.force));
    const res = await fetch(`${apiUrl}/api/genus/sync-users`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Genus-Sync-Key": syncKey,
      },
      body: JSON.stringify({
        users: list,
        prune_missing: Boolean(opts.pruneMissing),
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data.ok) lastPushedFp = fp;
    return data;
  }

  async function open1912SSO(userId, password) {
    try {
      const apiUrl = await get1912ApiUrl(false);
      const res = await fetch(`${apiUrl}/api/genus/sso-ticket`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ user_id: userId, password }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.ticket) {
        window.open(`${PORTAL_1912_URL}#sso=${encodeURIComponent(data.ticket)}`, "_blank");
        return true;
      }
    } catch (_) {}
    // Offline fallback: opens /1912 with user_id pre-filled
    window.open(`${PORTAL_1912_URL}#genus_id=${encodeURIComponent(userId || "")}`, "_blank");
    return false;
  }

  function scheduleAutoSync() {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      syncUsers(null, { pruneMissing: Boolean(window.GENUS_1912_PRUNE_MISSING) }).catch(() => {});
    }, 800);
  }

  // Intercept same-tab localStorage writes so creating/editing a user on /genus auto-syncs immediately
  try {
    const origSetItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (k, v) {
      origSetItem.apply(this, arguments);
      if (this === window.localStorage && /user|account|member|staff|auth/i.test(String(k || ""))) {
        scheduleAutoSync();
      }
    };
  } catch (_) {}

  window.addEventListener("storage", scheduleAutoSync);
  window.addEventListener("load", () => { if (getSyncKey()) scheduleAutoSync(); });

  window.Genus1912Bridge = {
    setSyncKey: key => { localStorage.setItem("genus_1912_sync_key", String(key || "").trim()); scheduleAutoSync(); },
    syncUsers,
    open1912SSO,
    scanLocalStorageUsers,
  };
})();
