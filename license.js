/* Gumroad license check, client-side (api.gumroad.com allows CORS from any origin).
 * A key is verified once, then remembered in localStorage. Free tier: transcripts up to
 * cfg.freePages pages. This is a soft gate for an honest-buyer niche tool, not DRM. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.DwiLicense = factory();
})(this, function () {
  const KEY = 'dwi-license-v1';

  /** Interpret a Gumroad /v2/licenses/verify JSON response. */
  function judge(res) {
    if (!res || !res.success) return { ok: false, why: (res && res.message) || 'That license key was not found.' };
    const p = res.purchase || {};
    if (p.refunded || p.chargebacked || p.disputed) return { ok: false, why: 'This purchase was refunded or disputed.' };
    if (p.subscription_cancelled_at || p.subscription_failed_at) return { ok: false, why: 'This subscription is no longer active.' };
    return { ok: true, email: p.email || '' };
  }

  async function verify(productId, licenseKey, { fetchImpl = fetch, firstUse = true } = {}) {
    const body = new URLSearchParams({ product_id: productId, license_key: licenseKey.trim(),
      increment_uses_count: firstUse ? 'true' : 'false' });
    let r;
    try { r = await fetchImpl('https://api.gumroad.com/v2/licenses/verify', { method: 'POST', body }); }
    catch (e) { return { ok: false, why: 'Could not reach Gumroad. Check your connection and try again.' }; }
    let json = null; try { json = await r.json(); } catch (e) { /* non-JSON error page */ }
    return judge(json);
  }

  const store = {
    get(ls = globalThis.localStorage) { try { return JSON.parse(ls.getItem(KEY)) || null; } catch (e) { return null; } },
    set(v, ls = globalThis.localStorage) { ls.setItem(KEY, JSON.stringify(v)); },
    clear(ls = globalThis.localStorage) { ls.removeItem(KEY); },
  };

  /** Can this transcript be built? */
  function allowed(pageCount, cfg, saved) {
    if (pageCount <= cfg.freePages) return true;
    return !!(saved && saved.key && (!cfg.gumroadProductId || saved.productId === cfg.gumroadProductId));
  }

  return { judge, verify, store, allowed, KEY };
});
