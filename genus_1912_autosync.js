/**
 * genus_1912_autosync.js — Scoped Genus Vault -> 1912 Auto-Sync & Verified SSO Bridge
 * Place in `psxlabs.github.io/genus/` (no hardcoded secret key needed in public HTML!).
 *
 * NOTE: Because `uppcl_1912_live_server.py` auto-pulls `https://psxlabs.github.io/genus/vault.json`
 * directly every 60s (reading `pbkdf2$210000$...` hashes & `isLocked` natively), you do NOT need
 * any sync key in your public repository at all.
 *
 * Optional instant push from Master Admin's browser ONLY (never commit to HTML):
 *   Open DevTools Console on psxlabs.github.io/genus and run once:
 *     Genus1912Bridge.setSyncKey("YOUR_ROTATED_SYNC_KEY");
 */
(function () {
  const GENUS_VAULT_LS_KEY = "kesco_tracker_enterprise_v8_livesync";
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
    try {
      return String(localStorage.getItem("genus_1912_sync_key") || "").trim();
    } catch (_) {
      return "";
    }
  }

  function normalizeVaultUser(item) {
    if (!item || typeof item !== "object") return null;
    const uid = String(item.id || item.user_id || "").trim().toLowerCase().replace(/\s+/g, "");
    const phash = String(item.passwordHash || item.password_hash || "").trim();
    if (!uid || uid.length < 2 || !phash) return null;
    return {
      user_id: uid,
      name: String(item.name || uid).trim(),
      password_hash: phash,
      genus_role: String(item.role || "USER").trim(),
      isLocked: Boolean(item.isLocked),
      active: !Boolean(item.isLocked),
      allowedCardIds: Array.isArray(item.allowedCardIds) ? item.allowedCardIds : undefined,
    };
  }

  function scanGenusVaultUsers() {
    let raw = "";
    try { raw = localStorage.getItem(GENUS_VAULT_LS_KEY) || ""; } catch (_) { return []; }
    if (!raw.trim()) return [];
    let vault;
    try { vault = JSON.parse(raw); } catch (_) { return []; }
    const users = Array.isArray(vault && vault.users) ? vault.users : [];
    const out = [];
    const seen = new Set();
    for (const u of users) {
      const n = normalizeVaultUser(u);
      if (n && !seen.has(n.user_id)) {
        seen.add(n.user_id);
        out.push(n);
      }
    }
    return out;
  }

  async function syncUsers(usersInput, opts = {}) {
    const syncKey = String(opts.syncKey || getSyncKey()).trim();
    if (!syncKey) return { ok: false, skipped: true, reason: "No browser sync key configured (server auto-pull handles vault.json)." };

    const list = (Array.isArray(usersInput) ? usersInput : scanGenusVaultUsers())
      .map(normalizeVaultUser)
      .filter(Boolean);
    if (!list.length) return { ok: false, skipped: true, reason: "No Genus vault users found." };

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
        prune_missing: false,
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
    window.open(`${PORTAL_1912_URL}#genus_id=${encodeURIComponent(userId || "")}`, "_blank");
    return false;
  }

  function scheduleAutoSync() {
    if (!getSyncKey()) return;
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      syncUsers(null, { pruneMissing: false }).catch(() => {});
    }, 800);
  }

  try {
    const origSetItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (k, v) {
      origSetItem.apply(this, arguments);
      if (this === window.localStorage && String(k || "") === GENUS_VAULT_LS_KEY) {
        scheduleAutoSync();
      }
    };
  } catch (_) {}

  window.addEventListener("storage", e => {
    if (e.key === GENUS_VAULT_LS_KEY) scheduleAutoSync();
  });
  window.addEventListener("load", scheduleAutoSync);

  window.Genus1912Bridge = {
    setSyncKey: key => { localStorage.setItem("genus_1912_sync_key", String(key || "").trim()); scheduleAutoSync(); },
    clearSyncKey: () => { localStorage.removeItem("genus_1912_sync_key"); },
    syncUsers,
    open1912SSO,
    scanGenusVaultUsers,
  };
})();
