/**
 * UK FlipCalc (v2.4) - Search & Catalog Deal Scanner + eBay Auction Sniper
 * Scans all visible listings on eBay (/sch/*) and Vinted UK (/catalog*) search pages,
 * compares every card against real eBay Sold Comps, Vinted Active Comps, Page Median,
 * or a Custom Target Resale price, stamps live profit badges onto cards, and ranks
 * the top deals & ending-soonest auction snipes in a collapsible floating drawer.
 */
(function (root) {
  'use strict';

  const SCANNER_HOST_ID = 'uk-flipcalc-scanner-host';
  const PAGE_STYLE_ID = 'uk-flipcalc-scanner-page-css';
  const SCANNER_PREFS_KEY = 'uk_flipcalc_scanner_prefs_v1';
  const SYNCED_COMPS_STORAGE_KEY = 'uk_flipcalc_synced_comps_v1';

  function sendRuntimeMessage(payload, timeoutMs) {
    const limit = typeof timeoutMs === 'number' ? timeoutMs : 12000;
    return new Promise((resolve) => {
      if (typeof chrome === 'undefined' || !chrome.runtime || !chrome.runtime.sendMessage) {
        resolve({ ok: false, error: 'Extension runtime unavailable' });
        return;
      }
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          resolve({ ok: false, error: 'Timed out' });
        }
      }, limit);

      try {
        chrome.runtime.sendMessage(payload, (response) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (chrome.runtime.lastError) {
            resolve({ ok: false, error: chrome.runtime.lastError.message || 'Runtime error' });
            return;
          }
          resolve(response || { ok: false, error: 'Empty response' });
        });
      } catch (err) {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve({ ok: false, error: String(err) });
        }
      }
    });
  }

  function loadScannerPrefs() {
    return new Promise((resolve) => {
      if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) {
        resolve({});
        return;
      }
      chrome.storage.local.get(SCANNER_PREFS_KEY, (data) => {
        if (chrome.runtime && chrome.runtime.lastError) {
          resolve({});
          return;
        }
        resolve((data && data[SCANNER_PREFS_KEY]) || {});
      });
    });
  }

  function saveScannerPrefs(patch) {
    if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) {
      return;
    }
    chrome.storage.local.get(SCANNER_PREFS_KEY, (data) => {
      const current = (data && data[SCANNER_PREFS_KEY]) || {};
      const next = Object.assign({}, current, patch);
      chrome.storage.local.set({ [SCANNER_PREFS_KEY]: next }).catch(() => {});
    });
  }

  function readSyncedComps() {
    return new Promise((resolve) => {
      if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) {
        resolve(null);
        return;
      }
      chrome.storage.local.get(SYNCED_COMPS_STORAGE_KEY, (data) => {
        if (chrome.runtime && chrome.runtime.lastError) {
          resolve(null);
          return;
        }
        resolve((data && data[SYNCED_COMPS_STORAGE_KEY]) || null);
      });
    });
  }

  function injectPageStyles() {
    if (document.getElementById(PAGE_STYLE_ID)) {
      return;
    }
    const style = document.createElement('style');
    style.id = PAGE_STYLE_ID;
    style.textContent = `
      .uk-flipcalc-card-relative {
        position: relative !important;
      }
      .uk-flipcalc-card-deal {
        outline: 2px solid #22c55e !important;
        outline-offset: -2px !important;
        border-radius: 10px !important;
        box-shadow: 0 0 0 3px rgba(34, 197, 94, 0.16) !important;
      }
      .uk-flipcalc-card-sniper {
        outline: 2px solid #f59e0b !important;
        outline-offset: -2px !important;
        border-radius: 10px !important;
        box-shadow: 0 0 0 3px rgba(245, 158, 11, 0.22) !important;
      }
      .uk-flipcalc-card-dimmed {
        opacity: 0.28 !important;
        transition: opacity 0.15s ease !important;
      }
      .uk-flipcalc-card-dimmed:hover {
        opacity: 0.92 !important;
      }
      .uk-flipcalc-card-pulse {
        animation: ukFlipCalcPulse 1.4s ease-out 2 !important;
      }
      @keyframes ukFlipCalcPulse {
        0% { box-shadow: 0 0 0 0 rgba(56, 189, 248, 0.85); }
        70% { box-shadow: 0 0 0 12px rgba(56, 189, 248, 0); }
        100% { box-shadow: 0 0 0 0 rgba(56, 189, 248, 0); }
      }
      .uk-flipcalc-card-badge {
        position: absolute !important;
        top: 8px !important;
        left: 8px !important;
        z-index: 25 !important;
        pointer-events: none !important;
        display: inline-flex !important;
        align-items: center !important;
        gap: 4px !important;
        padding: 3px 7px !important;
        border-radius: 999px !important;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, sans-serif !important;
        font-size: 11px !important;
        font-weight: 800 !important;
        line-height: 1.2 !important;
        letter-spacing: 0.01em !important;
        white-space: nowrap !important;
        box-shadow: 0 4px 12px rgba(2, 6, 23, 0.45) !important;
      }
      .uk-flipcalc-badge-deal {
        background: linear-gradient(135deg, #16a34a 0%, #15803d 100%) !important;
        color: #f0fdf4 !important;
        border: 1px solid rgba(134, 239, 172, 0.7) !important;
      }
      .uk-flipcalc-badge-watch {
        background: rgba(15, 23, 42, 0.9) !important;
        color: #fde68a !important;
        border: 1px solid rgba(251, 191, 36, 0.65) !important;
      }
      .uk-flipcalc-badge-sniper {
        background: linear-gradient(135deg, #d97706 0%, #b45309 100%) !important;
        color: #fffbeb !important;
        border: 1px solid rgba(253, 230, 138, 0.8) !important;
      }
    `;
    (document.head || document.documentElement).appendChild(style);
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function formatMinutesCompact(mins) {
    if (mins === null || mins === undefined || !Number.isFinite(mins)) {
      return '';
    }
    if (mins < 1) {
      return '<1m';
    }
    if (mins < 60) {
      return `${Math.round(mins)}m`;
    }
    if (mins < 1440) {
      const h = Math.floor(mins / 60);
      const m = Math.round(mins % 60);
      return m > 0 ? `${h}h ${m}m` : `${h}h`;
    }
    const d = Math.floor(mins / 1440);
    const h = Math.round((mins % 1440) / 60);
    return h > 0 ? `${d}d ${h}h` : `${d}d`;
  }

  function getSearchQueryFromUrl(site) {
    const params = new URLSearchParams(window.location.search);
    if (site === 'ebay') {
      const nkw = (params.get('_nkw') || '').trim();
      if (nkw) return nkw;
      const bMatch = window.location.pathname.match(/^\/b\/([^/]+)/i);
      if (bMatch) {
        return decodeURIComponent(bMatch[1]).replace(/[-_]+/g, ' ').trim();
      }
      return '';
    }
    if (site === 'vinted') {
      const q = (params.get('search_text') || '').trim();
      if (q) return q;
      const m = window.location.pathname.match(/\/catalog\/\d+-(.+)$/);
      if (m) {
        return decodeURIComponent(m[1]).replace(/[-_]+/g, ' ').trim();
      }
      // Category browse URLs like /men/accessories or /women/clothes/coats-and-jackets
      const segs = window.location.pathname
        .split('/')
        .map((s) => decodeURIComponent(s).replace(/^\d+-/, '').replace(/[-_]+/g, ' ').trim())
        .filter((s) => s && !/^(?:catalog|catalogue|brand|designer|member)$/i.test(s) && !/^\d+$/.test(s));
      if (segs.length > 0) {
        return segs.slice(-2).join(' ');
      }
      return '';
    }
    if (site === 'amazon') {
      return (params.get('k') || params.get('field-keywords') || '').trim();
    }
    return '';
  }

  /**
   * Extract active listings from eBay /sch/* and /b/* DOM (supports .su-card-container, .s-card, .s-item, .brwrvr__item-card).
   */
  function scanEbaySearchCards(core, doc, fallbackCurrency) {
    const cards = Array.from(
      doc.querySelectorAll(
        'ul.srp-results li.s-card, ul.srp-results li.s-item, .srp-river-results .su-card-container, li.brwrvr__item-card, li.s-card, li.s-item'
      )
    );
    const items = [];
    const seenUrls = new Set();
    const seenEls = new Set();

    for (let i = 0; i < cards.length; i++) {
      const card = cards[i];
      if (!card || seenEls.has(card)) continue;
      // Avoid double-scanning a .su-card-container nested inside a li.s-card
      if (card.parentElement && card.parentElement.closest('li.s-card, li.s-item, li.brwrvr__item-card')) {
        continue;
      }
      seenEls.add(card);

      const linkEl = card.querySelector('a[href*="/itm/"]');
      const href = linkEl ? linkEl.href || linkEl.getAttribute('href') || '' : '';
      const canonicalUrl = href ? href.split('?')[0] : '';
      if (canonicalUrl && seenUrls.has(canonicalUrl)) {
        continue;
      }

      const titleEl = card.querySelector(
        '.s-card__title, .s-item__title, .bsig__title__text, [role="heading"], h3'
      );
      let title = titleEl ? (titleEl.textContent || '').replace(/\s+/g, ' ').trim() : '';
      title = title
        .replace(/^New listing\s*/i, '')
        .replace(/Opens in a new window or tab\s*$/i, '')
        .trim();

      if (!title || /^shop on ebay/i.test(title) || !canonicalUrl) {
        continue;
      }

      // Price (detect multi-span ranges like "£15.00 to £45.00" and skip them)
      const priceEls = Array.from(card.querySelectorAll('.s-card__price, .s-item__price, .bsig__price'));
      if (priceEls.length === 0) {
        continue;
      }
      const combinedPriceText = priceEls
        .map((el) => (el.textContent || '').replace(/\s+/g, ' ').trim())
        .filter(Boolean)
        .join(' ');
      if (!combinedPriceText || core.isRangePriceText(combinedPriceText)) {
        continue;
      }

      const parsedPrice = core.parsePriceWithCurrency(priceEls[0].textContent || combinedPriceText, fallbackCurrency);
      if (!parsedPrice || parsedPrice.amount <= 0) {
        continue;
      }

      // Shipping
      let shipping = null;
      const shippingCandidates = card.querySelectorAll(
        '.s-item__shipping, .s-item__logisticsCost, .s-card__attribute-row, .su-card-container__attributes__primary span'
      );
      for (const el of shippingCandidates) {
        const txt = (el.textContent || '').replace(/\s+/g, ' ').trim();
        if (!txt) continue;
        if (
          /\b(?:postage|shipping|delivery|versand|livraison|spedizione|free\s+(?:p&p|international|postage|delivery|shipping)|collection\s*only)\b/i.test(
            txt
          )
        ) {
          const parsedShip = core.parsePriceWithCurrency(txt, parsedPrice.currency);
          if (parsedShip) {
            shipping = parsedShip.amount;
            break;
          }
        }
      }

      const cardText = (card.textContent || '').replace(/\s+/g, ' ').trim();

      // Auction bids & time left
      const bidCount = core.parseBidCount(cardText);

      let timeLeftText = '';
      const timeEl = card.querySelector(
        '.s-item__time-left, .s-card__time-left, [class*="time-left"], [class*="timeleft"]'
      );
      if (timeEl) {
        timeLeftText = (timeEl.textContent || '').replace(/\s+/g, ' ').trim();
      } else {
        const timeMatch = cardText.match(
          /\b(\d+\s*[dDtTjJgG]\s*\d*\s*[hH]?|\d+\s*(?:h|hrs?|Std\.?)\s*(?:\d+\s*(?:m|min\.?))?|\d+\s*(?:m|min\.?)(?:\s*\d+\s*s)?|\d+\s*s)\s*(?:left|restant|noch)?\b/i
        );
        if (timeMatch && /\b(?:left|bids?|gebote?|ench[eè]res?|offert[ae])\b/i.test(cardText)) {
          timeLeftText = timeMatch[0].trim();
        }
      }
      const timeLeftMinutes = core.parseTimeLeftMinutes(timeLeftText);

      const hasBinLabel = /\b(?:buy it now|or best offer|sofort-kaufen|preisvorschlag|achat imm[eé]diat|compralo subito)\b/i.test(
        cardText
      );
      let listingType = 'bin';
      if (bidCount !== null) {
        listingType = 'auction';
      } else if (timeLeftMinutes !== null && !hasBinLabel) {
        listingType = 'auction';
      }

      seenUrls.add(canonicalUrl);
      items.push({
        id: `ebay-${i}-${canonicalUrl}`,
        cardEl: card,
        title,
        url: canonicalUrl,
        price: parsedPrice.amount,
        currency: parsedPrice.currency,
        shipping,
        listingType,
        bidCount,
        timeLeftText,
        timeLeftMinutes
      });
    }

    return items;
  }

  /**
   * Extract active listings from Vinted UK catalog/category DOM.
   */
  function scanVintedCatalogCards(core, doc, fallbackCurrency) {
    let cards = Array.from(
      doc.querySelectorAll(
        '[data-testid="grid-item"], .feed-grid__item, [data-testid*="product-item"], .new-item-box__container'
      )
    );
    if (cards.length === 0) {
      // Resilient fallback: locate item links and walk up to their tile container
      const seenCard = new Set();
      const links = Array.from(doc.querySelectorAll('a[href*="/items/"]'));
      cards = [];
      for (const link of links) {
        const wrapper =
          link.closest('[data-testid*="item"], .feed-grid__item, .new-item-box__container, article, li') ||
          link.parentElement;
        if (wrapper && !seenCard.has(wrapper)) {
          seenCard.add(wrapper);
          cards.push(wrapper);
        }
      }
    }

    const items = [];
    const seenUrls = new Set();

    for (let i = 0; i < cards.length; i++) {
      const card = cards[i];
      const linkEl = card.querySelector('a[href*="/items/"]');
      const href = linkEl ? linkEl.href || linkEl.getAttribute('href') || '' : '';
      const canonicalUrl = href ? href.split('?')[0] : '';
      if (!canonicalUrl || seenUrls.has(canonicalUrl)) {
        continue;
      }

      const rawTitleAttr =
        (linkEl && (linkEl.getAttribute('title') || linkEl.getAttribute('aria-label'))) || '';
      let title = '';
      let brand = '';
      if (rawTitleAttr) {
        title = rawTitleAttr.split(/,\s*(?:price:|£|\$|€|size:|brand:|condition:)/i)[0].trim();
        const brandMatch = rawTitleAttr.match(/brand:\s*([^,]+)/i);
        if (brandMatch) {
          brand = brandMatch[1].trim();
        }
      }
      if (!title) {
        const titleEl = card.querySelector('[data-testid*="description-title"], h3, p');
        title = titleEl ? (titleEl.textContent || '').replace(/\s+/g, ' ').trim() : '';
      }
      if (brand && title && !title.toLowerCase().includes(brand.toLowerCase())) {
        title = `${brand} ${title}`.trim();
      }

      // Prefer item base price (not "incl." buyer-protection total)
      let priceText = '';
      const priceEl = card.querySelector('[data-testid*="price-text"]');
      if (priceEl) {
        priceText = (priceEl.textContent || '').trim();
      }
      if (!priceText) {
        const altPriceEl = card.querySelector('[data-testid*="item-price"], .new-item-box__title');
        if (altPriceEl) {
          priceText = (altPriceEl.textContent || '').trim();
        }
      }
      if (!priceText && rawTitleAttr) {
        const m = rawTitleAttr.match(/(?:£|€|\$)\s*[0-9]+(?:[.,][0-9]{1,2})?/);
        if (m) priceText = m[0];
      }
      if (!priceText) {
        const cardTxt = (card.textContent || '').replace(/\s+/g, ' ');
        const m = cardTxt.match(/(?:£|€|\$)\s*[0-9]+(?:[.,][0-9]{1,2})?/);
        if (m) priceText = m[0];
      }

      const parsedPrice = core.parsePriceWithCurrency(priceText, fallbackCurrency);
      if (!title || !parsedPrice || parsedPrice.amount <= 0) {
        continue;
      }

      seenUrls.add(canonicalUrl);
      items.push({
        id: `vinted-${i}-${canonicalUrl}`,
        cardEl: card,
        title,
        url: canonicalUrl,
        price: parsedPrice.amount,
        currency: parsedPrice.currency,
        shipping: null,
        listingType: 'bin',
        bidCount: null,
        timeLeftText: '',
        timeLeftMinutes: null
      });
    }

    return items;
  }

  function buildEbaySortUrl(mode) {
    const url = new URL(window.location.href);
    url.searchParams.delete('LH_Sold');
    url.searchParams.delete('LH_Complete');
    if (mode === 'new_bin') {
      url.searchParams.set('LH_BIN', '1');
      url.searchParams.delete('LH_Auction');
      url.searchParams.set('_sop', '10'); // Newly Listed
    } else if (mode === 'ending_auction') {
      url.searchParams.set('LH_Auction', '1');
      url.searchParams.delete('LH_BIN');
      url.searchParams.set('_sop', '1'); // Ending Soonest
    } else if (mode === 'all') {
      url.searchParams.delete('LH_BIN');
      url.searchParams.delete('LH_Auction');
      url.searchParams.delete('_sop');
    }
    return url.toString();
  }

  function buildVintedSortUrl(order) {
    const url = new URL(window.location.href);
    url.searchParams.set('order', order);
    return url.toString();
  }

  function buildAmazonResaleUrl(resaleOnly) {
    const url = new URL(window.location.href);
    url.searchParams.delete('flipcalc_amz_ref');
    if (resaleOnly) {
      url.searchParams.set('i', 'warehouse-deals');
    } else {
      url.searchParams.delete('i');
    }
    return url.toString();
  }

  /**
   * Extract listings from Amazon /s search result cards (including RRP/Was discounts & Amazon Resale).
   */
  function scanAmazonSearchCards(core, doc, fallbackCurrency) {
    const cards = Array.from(
      doc.querySelectorAll('[data-component-type="s-search-result"][data-asin]')
    );
    const items = [];
    const seenAsins = new Set();
    const isWarehousePage = new URLSearchParams(window.location.search).get('i') === 'warehouse-deals';
    const origin = window.location && window.location.origin ? window.location.origin : 'https://www.amazon.co.uk';

    for (let i = 0; i < cards.length; i++) {
      const card = cards[i];
      const asin = (card.getAttribute('data-asin') || '').trim();
      if (!asin || seenAsins.has(asin)) {
        continue;
      }

      const titleEl = card.querySelector(
        '[data-cy="title-recipe"] h2 span, h2 a span, h2 span.a-text-normal, h2'
      );
      const title = titleEl ? (titleEl.textContent || '').replace(/\s+/g, ' ').trim() : '';
      if (!title) {
        continue;
      }

      // Active offer price (avoid strike-through RRP price)
      let priceText = '';
      const activePriceEl = card.querySelector('.a-price:not([data-a-strike="true"]) .a-offscreen');
      if (activePriceEl) {
        priceText = (activePriceEl.textContent || '').trim();
      }
      if (!priceText) {
        const whole = card.querySelector('.a-price:not([data-a-strike="true"]) .a-price-whole');
        const frac = card.querySelector('.a-price:not([data-a-strike="true"]) .a-price-fraction');
        if (whole) {
          const w = (whole.textContent || '').replace(/[^\d.,]/g, '').replace(/[.,]$/, '');
          const f = frac ? (frac.textContent || '').replace(/[^\d]/g, '') : '00';
          if (w) priceText = `${w}.${f}`;
        }
      }
      // Secondary fallback: "More buying choices £XX.XX (used & new offers)"
      if (!priceText) {
        const secondaryEl = card.querySelector('[data-cy="secondary-offer-recipe"] .a-color-base, .s-price-instructions-style .a-color-base');
        if (secondaryEl) {
          priceText = (secondaryEl.textContent || '').trim();
        }
      }

      const parsedPrice = core.parsePriceWithCurrency(priceText, fallbackCurrency);
      if (!parsedPrice || parsedPrice.amount <= 0) {
        continue;
      }

      // Optional list / RRP strike-through price ("Was £XX" / "RRP £XX")
      let listPrice = null;
      const strikeEl = card.querySelector('.a-price[data-a-strike="true"] .a-offscreen, .a-text-price .a-offscreen');
      if (strikeEl) {
        const parsedStrike = core.parsePriceWithCurrency((strikeEl.textContent || '').trim(), parsedPrice.currency);
        if (parsedStrike && parsedStrike.amount > parsedPrice.amount) {
          listPrice = parsedStrike.amount;
        }
      }
      const rrpDropPct =
        listPrice && listPrice > parsedPrice.amount
          ? Math.round(((listPrice - parsedPrice.amount) / listPrice) * 100)
          : null;

      const cardText = (card.textContent || '').replace(/\s+/g, ' ');
      const isResale =
        isWarehousePage || /\b(?:amazon resale|amazon warehouse|used\s*-|gebraucht\s*-)\b/i.test(cardText);

      const canonicalUrl = `${origin}/dp/${encodeURIComponent(asin)}`;
      seenAsins.add(asin);
      items.push({
        id: `amz-${asin}`,
        asin,
        cardEl: card,
        title,
        url: canonicalUrl,
        price: parsedPrice.amount,
        currency: parsedPrice.currency,
        shipping: 0,
        listPrice,
        rrpDropPct,
        isResale,
        listingType: 'bin',
        bidCount: null,
        timeLeftText: '',
        timeLeftMinutes: null
      });
    }

    return items;
  }

  function init(ctx) {
    const core = ctx && ctx.core ? ctx.core : root.UKFlipCalcCore;
    const siteInfo = ctx && ctx.siteInfo;
    if (!core || !siteInfo) {
      return;
    }
    if (document.getElementById(SCANNER_HOST_ID)) {
      return;
    }

    const site = siteInfo.site;
    const workingCurrency = siteInfo.currency || 'GBP';
    const currSym = core.getCurrencySymbol(workingCurrency);
    const defaultMarket = core.COMPS_MARKETS[siteInfo.marketId] || core.COMPS_MARKETS.ebay_uk;

    injectPageStyles();

    const host = document.createElement('div');
    host.id = SCANNER_HOST_ID;
    host.setAttribute('data-uk-flipcalc-scanner', 'true');
    const shadow = host.attachShadow({ mode: 'open' });

    const style = document.createElement('style');
    style.textContent = `
      :host {
        all: initial;
        position: fixed;
        right: 16px;
        bottom: 16px;
        z-index: 2147483647;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, sans-serif;
        color: #f8fafc;
      }
      * { box-sizing: border-box; }
      .sc-card {
        width: 348px;
        max-height: 82vh;
        display: flex;
        flex-direction: column;
        background: linear-gradient(180deg, #0f172a 0%, #111827 100%);
        border: 1px solid rgba(56, 189, 248, 0.32);
        border-radius: 14px;
        box-shadow: 0 18px 42px rgba(2, 6, 23, 0.65);
        overflow: hidden;
      }
      .sc-card.sc-collapsed {
        width: auto;
        border-radius: 999px;
      }
      .sc-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 10px 12px;
        background: rgba(15, 23, 42, 0.95);
        border-bottom: 1px solid rgba(148, 163, 184, 0.14);
        cursor: pointer;
        user-select: none;
      }
      .sc-card.sc-collapsed .sc-header {
        border-bottom: none;
        padding: 8px 13px;
      }
      .sc-brand {
        display: flex;
        align-items: center;
        gap: 7px;
        min-width: 0;
      }
      .sc-logo {
        width: 22px;
        height: 22px;
        border-radius: 6px;
        background: linear-gradient(135deg, #22c55e, #0ea5e9);
        color: #052e16;
        font-weight: 900;
        font-size: 12px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        flex-shrink: 0;
      }
      .sc-title {
        font-size: 12.5px;
        font-weight: 800;
        color: #f8fafc;
        white-space: nowrap;
      }
      .sc-ver {
        font-size: 10px;
        color: #94a3b8;
        font-weight: 600;
      }
      .sc-pill-count {
        padding: 2px 7px;
        border-radius: 999px;
        font-size: 11px;
        font-weight: 800;
        background: rgba(34, 197, 94, 0.2);
        color: #4ade80;
        border: 1px solid rgba(74, 222, 128, 0.35);
        white-space: nowrap;
      }
      .sc-pill-count[data-empty="true"] {
        background: rgba(148, 163, 184, 0.14);
        color: #cbd5e1;
        border-color: rgba(148, 163, 184, 0.28);
      }
      .sc-pill-med {
        display: none;
        font-size: 11px;
        color: #38bdf8;
        font-weight: 700;
        white-space: nowrap;
      }
      .sc-card.sc-collapsed .sc-pill-med {
        display: inline;
      }
      .sc-card.sc-collapsed .sc-ver {
        display: none;
      }
      .sc-toggle {
        background: rgba(148, 163, 184, 0.14);
        border: none;
        color: #cbd5e1;
        width: 22px;
        height: 22px;
        border-radius: 6px;
        font-size: 13px;
        font-weight: 700;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        flex-shrink: 0;
      }
      .sc-toggle:hover { background: rgba(148, 163, 184, 0.26); color: #fff; }

      .sc-body {
        display: flex;
        flex-direction: column;
        gap: 8px;
        padding: 10px 12px 12px;
        overflow-y: auto;
      }
      .sc-card.sc-collapsed .sc-body { display: none; }

      .sc-bench-box {
        background: rgba(30, 41, 59, 0.72);
        border: 1px solid rgba(148, 163, 184, 0.18);
        border-radius: 10px;
        padding: 8px 9px;
        display: flex;
        flex-direction: column;
        gap: 6px;
      }
      .sc-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
      }
      .sc-label {
        font-size: 11px;
        font-weight: 600;
        color: #94a3b8;
        white-space: nowrap;
        flex-shrink: 0;
      }
      .sc-bench-val {
        font-size: 14px;
        font-weight: 800;
        color: #38bdf8;
      }
      .sc-bench-sub {
        font-size: 10.5px;
        color: #94a3b8;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .sc-select, .sc-input {
        background: #0b1220;
        color: #f8fafc;
        border: 1px solid rgba(148, 163, 184, 0.25);
        border-radius: 7px;
        font-size: 11.5px;
        padding: 4px 7px;
        outline: none;
        min-width: 0;
      }
      .sc-select:focus, .sc-input:focus {
        border-color: #38bdf8;
      }
      .sc-input-sm {
        width: 72px;
        text-align: right;
        font-weight: 700;
      }
      .sc-input-full {
        width: 100%;
      }
      .sc-btn {
        background: rgba(56, 189, 248, 0.15);
        color: #7dd3fc;
        border: 1px solid rgba(56, 189, 248, 0.35);
        border-radius: 7px;
        padding: 4px 8px;
        font-size: 11px;
        font-weight: 700;
        cursor: pointer;
        white-space: nowrap;
        text-decoration: none;
        display: inline-flex;
        align-items: center;
        gap: 4px;
      }
      .sc-btn:hover {
        background: rgba(56, 189, 248, 0.26);
        color: #e0f2fe;
      }
      .sc-btn-amber {
        background: rgba(245, 158, 11, 0.16);
        color: #fcd34d;
        border-color: rgba(245, 158, 11, 0.38);
      }
      .sc-btn-amber:hover {
        background: rgba(245, 158, 11, 0.28);
        color: #fef3c7;
      }
      .sc-btn-green {
        background: rgba(34, 197, 94, 0.18);
        color: #86efac;
        border-color: rgba(34, 197, 94, 0.42);
      }
      .sc-btn-green:hover {
        background: rgba(34, 197, 94, 0.3);
        color: #dcfce7;
      }

      .sc-chips {
        display: flex;
        flex-wrap: wrap;
        gap: 4px;
      }
      .sc-chip {
        background: rgba(30, 41, 59, 0.9);
        color: #cbd5e1;
        border: 1px solid rgba(148, 163, 184, 0.22);
        border-radius: 999px;
        padding: 3px 8px;
        font-size: 11px;
        font-weight: 700;
        cursor: pointer;
      }
      .sc-chip:hover { border-color: rgba(56, 189, 248, 0.5); color: #f8fafc; }
      .sc-chip.active {
        background: #0284c7;
        border-color: #38bdf8;
        color: #fff;
      }
      .sc-chip.sniper.active {
        background: #d97706;
        border-color: #fbbf24;
        color: #fffbeb;
      }

      .sc-warn {
        background: rgba(245, 158, 11, 0.12);
        border: 1px solid rgba(245, 158, 11, 0.35);
        color: #fde68a;
        border-radius: 8px;
        padding: 6px 8px;
        font-size: 10.5px;
        line-height: 1.35;
        display: none;
      }
      .sc-warn.visible { display: block; }

      .sc-grid-2 {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 6px;
      }
      .sc-field {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 4px;
        background: rgba(15, 23, 42, 0.55);
        border: 1px solid rgba(148, 163, 184, 0.14);
        border-radius: 7px;
        padding: 3px 6px;
      }
      .sc-field input, .sc-field select {
        border: none;
        background: transparent;
        padding: 1px 2px;
        font-size: 11px;
      }

      .sc-deals-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        font-size: 11px;
        font-weight: 700;
        color: #cbd5e1;
        margin-top: 2px;
      }
      .sc-dim-toggle {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        font-size: 10.5px;
        color: #94a3b8;
        cursor: pointer;
        user-select: none;
      }
      .sc-list {
        display: flex;
        flex-direction: column;
        gap: 6px;
        max-height: 230px;
        overflow-y: auto;
        padding-right: 2px;
      }
      .sc-list::-webkit-scrollbar { width: 5px; }
      .sc-list::-webkit-scrollbar-thumb { background: rgba(148, 163, 184, 0.3); border-radius: 999px; }

      .sc-deal-row {
        background: rgba(30, 41, 59, 0.72);
        border: 1px solid rgba(148, 163, 184, 0.16);
        border-left: 3px solid #22c55e;
        border-radius: 8px;
        padding: 7px 8px;
        cursor: pointer;
        transition: background 0.12s ease, border-color 0.12s ease;
      }
      .sc-deal-row[data-tier="watch"] {
        border-left-color: #f59e0b;
      }
      .sc-deal-row:hover {
        background: rgba(30, 41, 59, 0.98);
        border-color: rgba(56, 189, 248, 0.45);
      }
      .sc-deal-top {
        display: flex;
        align-items: flex-start;
        justify-content: space-between;
        gap: 6px;
      }
      .sc-deal-title {
        font-size: 11.5px;
        font-weight: 600;
        color: #f1f5f9;
        line-height: 1.3;
        display: -webkit-box;
        -webkit-line-clamp: 2;
        -webkit-box-orient: vertical;
        overflow: hidden;
      }
      .sc-deal-profit {
        font-size: 12px;
        font-weight: 800;
        color: #4ade80;
        white-space: nowrap;
        flex-shrink: 0;
      }
      .sc-deal-row[data-tier="watch"] .sc-deal-profit {
        color: #fbbf24;
      }
      .sc-deal-meta {
        margin-top: 4px;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
        font-size: 10.5px;
        color: #94a3b8;
      }
      .sc-deal-tags {
        display: flex;
        align-items: center;
        gap: 5px;
        flex-wrap: wrap;
      }
      .sc-tag-sniper {
        color: #fbbf24;
        font-weight: 700;
      }
      .sc-open-link {
        color: #38bdf8;
        font-weight: 700;
        text-decoration: none;
        white-space: nowrap;
      }
      .sc-open-link:hover { text-decoration: underline; }
      .sc-empty {
        text-align: center;
        padding: 14px 8px;
        font-size: 11.5px;
        color: #94a3b8;
        background: rgba(15, 23, 42, 0.45);
        border-radius: 8px;
        border: 1px dashed rgba(148, 163, 184, 0.2);
      }
      .sc-sniper-bar {
        display: flex;
        align-items: center;
        gap: 5px;
        flex-wrap: wrap;
      }
    `;
    shadow.appendChild(style);

    const defaultPlatform =
      site === 'vinted' ? 'ebay_private' : defaultMarket.defaultPlatform || 'ebay_private';
    const platformOptions = Object.values(core.PLATFORMS)
      .map(
        (p) =>
          `<option value="${p.id}"${p.id === defaultPlatform ? ' selected' : ''}>${p.label}</option>`
      )
      .join('');

    const benchOptions =
      site === 'ebay'
        ? `
          <option value="ebay_sold" selected>${siteInfo.siteLabel} Sold (Auto)</option>
          <option value="vinted_uk">Vinted UK Active</option>
          <option value="page_median">Page Median (Instant)</option>
        `
        : site === 'amazon'
          ? workingCurrency === 'USD'
            ? `
              <option value="ebay_us_sold" selected>eBay US Sold (Auto)</option>
              <option value="page_median">Amazon Page Median</option>
            `
            : workingCurrency === 'EUR'
              ? `
                <option value="ebay_de_sold" selected>eBay DE Sold (Auto)</option>
                <option value="page_median">Amazon Page Median</option>
              `
              : `
                <option value="vinted_uk" selected>Vinted UK Active (Auto)</option>
                <option value="ebay_uk_sold">eBay UK Sold (1-Click Sync)</option>
                <option value="page_median">Amazon Page Median</option>
              `
          : `
            <option value="page_median" selected>Vinted Page Median (Instant)</option>
            <option value="ebay_uk_sold">eBay UK Sold (1-Click Sync)</option>
            <option value="ebay_us_sold">eBay US Sold (Auto)</option>
          `;

    const quickJumpHtml =
      site === 'ebay'
        ? `
          <div class="sc-sniper-bar">
            <span class="sc-label">Quick Hunt:</span>
            <a class="sc-btn sc-btn-green" id="sc-jump-bin" href="#">⚡ New BIN</a>
            <a class="sc-btn sc-btn-amber" id="sc-jump-auction" href="#">⏱ Ending Auctions</a>
            <a class="sc-btn" id="sc-jump-all" href="#">All</a>
          </div>
        `
        : site === 'amazon'
          ? `
            <div class="sc-sniper-bar">
              <span class="sc-label">Quick Hunt:</span>
              <a class="sc-btn sc-btn-amber" id="sc-jump-resale" href="#">📦 Amazon Resale</a>
              <a class="sc-btn" id="sc-jump-amz-all" href="#">All New</a>
              <a class="sc-btn sc-btn-green" id="sc-sync-ebay-btn" href="#" target="_blank" rel="noopener">${defaultMarket.name} Sold ↗</a>
            </div>
          `
          : `
            <div class="sc-sniper-bar">
              <span class="sc-label">Quick Hunt:</span>
              <a class="sc-btn sc-btn-green" id="sc-jump-newest" href="#">⚡ Newest First</a>
              <a class="sc-btn" id="sc-jump-low" href="#">${currSym} Low → High</a>
              <a class="sc-btn sc-btn-amber" id="sc-sync-ebay-btn" href="#" target="_blank" rel="noopener">eBay UK Sold ↗</a>
            </div>
          `;

    const filterChipsHtml =
      site === 'ebay'
        ? `
          <button type="button" class="sc-chip active" data-filter="all">All</button>
          <button type="button" class="sc-chip" data-filter="deals">🔥 Deals</button>
          <button type="button" class="sc-chip" data-filter="bin">BIN</button>
          <button type="button" class="sc-chip" data-filter="auction">Auction</button>
          <button type="button" class="sc-chip sniper" data-filter="sniper">⏱ ≤60m</button>
        `
        : site === 'amazon'
          ? `
            <button type="button" class="sc-chip active" data-filter="all">All</button>
            <button type="button" class="sc-chip" data-filter="deals">🔥 Deals</button>
            <button type="button" class="sc-chip sniper" data-filter="rrp_drop">📉 RRP Drop</button>
          `
          : `
            <button type="button" class="sc-chip active" data-filter="all">All</button>
            <button type="button" class="sc-chip" data-filter="deals">🔥 Deals Only</button>
          `;

    const card = document.createElement('section');
    card.className = 'sc-card';
    card.innerHTML = `
      <header class="sc-header" id="sc-header">
        <div class="sc-brand">
          <span class="sc-logo">${currSym}</span>
          <span class="sc-title">Deal Scanner</span>
          <span class="sc-ver">v2.5</span>
          <span class="sc-pill-count" id="sc-pill-count" data-empty="true">Scanning...</span>
          <span class="sc-pill-med" id="sc-pill-med"></span>
        </div>
        <button type="button" class="sc-toggle" id="sc-toggle" title="Collapse / Expand">—</button>
      </header>
      <div class="sc-body">
        <div class="sc-bench-box">
          <div class="sc-row">
            <span class="sc-label">Resale Ref</span>
            <select class="sc-select" id="sc-bench-source" style="flex:1">${benchOptions}</select>
            <button type="button" class="sc-btn" id="sc-rescan-btn" title="Re-scan page & refresh benchmark">↻</button>
          </div>
          <div class="sc-row">
            <div>
              <div class="sc-bench-val" id="sc-bench-val">—</div>
              <div class="sc-bench-sub" id="sc-bench-sub">Scanning listings on page...</div>
            </div>
            <div style="display:flex;align-items:center;gap:4px;">
              <span class="sc-label">Custom</span>
              <input type="number" step="1" min="0" class="sc-input sc-input-sm" id="sc-custom-bench" placeholder="${currSym} Auto" />
            </div>
          </div>
        </div>

        ${quickJumpHtml}

        <div class="sc-row">
          <input type="text" class="sc-input sc-input-full" id="sc-title-filter" placeholder="Filter titles (e.g. jacket -kids -cap)" />
        </div>

        <div class="sc-row" style="flex-wrap:wrap;gap:5px;">
          <div class="sc-chips" id="sc-chips">${filterChipsHtml}</div>
          ${
            site === 'ebay'
              ? `<select class="sc-select" id="sc-max-bids" title="Max bids on auctions">
                   <option value="">Any bids</option>
                   <option value="0">0 bids</option>
                   <option value="2">≤ 2 bids</option>
                   <option value="5">≤ 5 bids</option>
                 </select>`
              : ''
          }
        </div>

        <div class="sc-grid-2">
          <div class="sc-field">
            <span class="sc-label">Sell Fee</span>
            <select id="sc-platform" style="max-width:105px">${platformOptions}</select>
          </div>
          <div class="sc-field">
            <span class="sc-label">Min Profit</span>
            <input type="number" step="1" min="0" id="sc-min-profit" value="10" style="width:48px;text-align:right" />
          </div>
          <div class="sc-field">
            <span class="sc-label">Out Post</span>
            <input type="number" step="0.5" min="0" id="sc-outbound" value="${(site === 'vinted' ? 3.5 : defaultMarket.defaultOutbound).toFixed(2)}" style="width:52px;text-align:right" />
          </div>
          <div class="sc-field">
            <span class="sc-label">${site === 'vinted' ? 'Buy Est.' : 'Min ROI%'}</span>
            ${
              site === 'vinted'
                ? `<input type="number" step="0.5" min="0" id="sc-vinted-inbound" value="3.50" style="width:52px;text-align:right" title="Est. Vinted buyer protection + shipping" />`
                : `<input type="number" step="5" min="0" id="sc-min-roi" value="25" style="width:48px;text-align:right" />`
            }
          </div>
        </div>

        <div class="sc-warn" id="sc-warn"></div>

        <div class="sc-deals-head">
          <span id="sc-deals-summary">Top Opportunities (0)</span>
          <label class="sc-dim-toggle">
            <input type="checkbox" id="sc-dim-skips" />
            <span>Dim non-deals</span>
          </label>
        </div>

        <div class="sc-list" id="sc-list">
          <div class="sc-empty">Scanning cards on this page...</div>
        </div>
      </div>
    `;

    shadow.appendChild(card);
    (document.body || document.documentElement).appendChild(host);

    const els = {
      card,
      header: shadow.getElementById('sc-header'),
      toggle: shadow.getElementById('sc-toggle'),
      pillCount: shadow.getElementById('sc-pill-count'),
      pillMed: shadow.getElementById('sc-pill-med'),
      benchSource: shadow.getElementById('sc-bench-source'),
      benchVal: shadow.getElementById('sc-bench-val'),
      benchSub: shadow.getElementById('sc-bench-sub'),
      customBench: shadow.getElementById('sc-custom-bench'),
      rescanBtn: shadow.getElementById('sc-rescan-btn'),
      titleFilter: shadow.getElementById('sc-title-filter'),
      chips: shadow.getElementById('sc-chips'),
      maxBids: shadow.getElementById('sc-max-bids'),
      platform: shadow.getElementById('sc-platform'),
      minProfit: shadow.getElementById('sc-min-profit'),
      outbound: shadow.getElementById('sc-outbound'),
      vintedInbound: shadow.getElementById('sc-vinted-inbound'),
      minRoi: shadow.getElementById('sc-min-roi'),
      warn: shadow.getElementById('sc-warn'),
      dealsSummary: shadow.getElementById('sc-deals-summary'),
      dimSkips: shadow.getElementById('sc-dim-skips'),
      list: shadow.getElementById('sc-list'),
      jumpBin: shadow.getElementById('sc-jump-bin'),
      jumpAuction: shadow.getElementById('sc-jump-auction'),
      jumpAll: shadow.getElementById('sc-jump-all'),
      jumpNewest: shadow.getElementById('sc-jump-newest'),
      jumpLow: shadow.getElementById('sc-jump-low'),
      jumpResale: shadow.getElementById('sc-jump-resale'),
      jumpAmzAll: shadow.getElementById('sc-jump-amz-all'),
      syncEbayBtn: shadow.getElementById('sc-sync-ebay-btn')
    };

    const state = {
      fxRates: Object.assign({}, core.FALLBACK_FX_RATES),
      filterMode: 'all',
      externalBenchmark: 0,
      externalBenchmarkLabel: '',
      externalSampleCount: 0,
      externalStatusText: '',
      lastItems: [],
      badgedCards: new Set(),
      fetchSeq: 0
    };

    function updateQuickJumpLinks() {
      const q = getSearchQueryFromUrl(site);
      if (site === 'ebay') {
        if (els.jumpBin) els.jumpBin.href = buildEbaySortUrl('new_bin');
        if (els.jumpAuction) els.jumpAuction.href = buildEbaySortUrl('ending_auction');
        if (els.jumpAll) els.jumpAll.href = buildEbaySortUrl('all');
      } else if (site === 'amazon') {
        if (els.jumpResale) els.jumpResale.href = buildAmazonResaleUrl(true);
        if (els.jumpAmzAll) els.jumpAmzAll.href = buildAmazonResaleUrl(false);
        if (els.syncEbayBtn) {
          els.syncEbayBtn.href = core.buildEbaySoldCompsUrl(q || 'deal', defaultMarket.id, 8, 'any');
        }
      } else {
        if (els.jumpNewest) els.jumpNewest.href = buildVintedSortUrl('newest_first');
        if (els.jumpLow) els.jumpLow.href = buildVintedSortUrl('price_low_to_high');
        if (els.syncEbayBtn) {
          els.syncEbayBtn.href = core.buildEbaySoldCompsUrl(q || 'vintage', 'ebay_uk', 8, 'any');
        }
      }
    }

    function clearCardDecorations() {
      for (const el of state.badgedCards) {
        if (!el || !el.isConnected) continue;
        el.classList.remove(
          'uk-flipcalc-card-deal',
          'uk-flipcalc-card-sniper',
          'uk-flipcalc-card-dimmed'
        );
        const existing = el.querySelector(':scope > .uk-flipcalc-card-badge');
        if (existing) existing.remove();
      }
      state.badgedCards.clear();
    }

    function decorateCards(ranking, allScannedItems) {
      clearCardDecorations();
      if (!ranking || !ranking.benchmarkPrice) {
        return;
      }

      const dimSkips = Boolean(els.dimSkips && els.dimSkips.checked);
      const visibleIds = new Set(ranking.filtered.map((it) => it.id));
      const scoredById = new Map(ranking.scoredAll.map((it) => [it.id, it]));

      for (const rawItem of allScannedItems) {
        const el = rawItem.cardEl;
        if (!el || !el.isConnected) continue;
        state.badgedCards.add(el);

        const scored = scoredById.get(rawItem.id);
        const passesFilter = visibleIds.has(rawItem.id);

        if (!scored || !passesFilter) {
          if (dimSkips) {
            el.classList.add('uk-flipcalc-card-dimmed');
          }
          continue;
        }

        if (scored.tier === 'skip') {
          if (dimSkips) {
            el.classList.add('uk-flipcalc-card-dimmed');
          }
          continue;
        }

        el.classList.add('uk-flipcalc-card-relative');
        const badge = document.createElement('div');
        badge.className = 'uk-flipcalc-card-badge';

        const profitStr = core.formatMoney(scored.netProfit, workingCurrency, true);
        const roiStr = scored.roiPct !== null ? `${Math.round(scored.roiPct)}%` : '';

        if (scored.isSniperAuction) {
          el.classList.add('uk-flipcalc-card-sniper');
          badge.classList.add('uk-flipcalc-badge-sniper');
          const tStr = formatMinutesCompact(scored.timeLeftMinutes);
          const bStr = scored.bidCount !== null ? ` · ${scored.bidCount}b` : '';
          badge.textContent = `⏱ ${tStr}${bStr} · ${profitStr}`;
        } else if (scored.tier === 'deal') {
          el.classList.add('uk-flipcalc-card-deal');
          badge.classList.add('uk-flipcalc-badge-deal');
          badge.textContent = `🔥 ${profitStr} · ${roiStr}`;
        } else {
          badge.classList.add('uk-flipcalc-badge-watch');
          badge.textContent = `⚡ ${profitStr} · ${roiStr}`;
        }

        el.appendChild(badge);
      }
    }

    function renderScanner() {
      updateQuickJumpLinks();

      const scanned =
        site === 'ebay'
          ? scanEbaySearchCards(core, document, workingCurrency)
          : site === 'amazon'
            ? scanAmazonSearchCards(core, document, workingCurrency)
            : scanVintedCatalogCards(core, document, workingCurrency);
      state.lastItems = scanned;

      const customVal = parseFloat(els.customBench.value);
      const minProfit = parseFloat(els.minProfit.value);
      const minRoi = els.minRoi ? parseFloat(els.minRoi.value) : 25;
      const outbound = parseFloat(els.outbound.value);
      const defaultInbound = els.vintedInbound ? parseFloat(els.vintedInbound.value) : 0;
      const maxBidsVal = els.maxBids ? els.maxBids.value : '';

      const useExternal = els.benchSource.value !== 'page_median' && state.externalBenchmark > 0;
      const isRrpDropMode = state.filterMode === 'rrp_drop';

      const ranking = core.rankGridDeals(scanned, {
        targetCurrency: workingCurrency,
        fxRates: state.fxRates,
        titleFilter: els.titleFilter.value,
        filterMode: isRrpDropMode ? 'all' : state.filterMode,
        maxBids: maxBidsVal === '' ? null : parseInt(maxBidsVal, 10),
        customBenchmark: Number.isFinite(customVal) && customVal > 0 ? customVal : 0,
        externalBenchmark: useExternal ? state.externalBenchmark : 0,
        externalBenchmarkLabel: state.externalBenchmarkLabel,
        platform: els.platform.value,
        outboundShipping: Number.isFinite(outbound) ? outbound : 3.5,
        defaultInboundShipping: Number.isFinite(defaultInbound) ? defaultInbound : 0,
        minProfit: Number.isFinite(minProfit) ? minProfit : 10,
        minRoiPct: Number.isFinite(minRoi) ? minRoi : 25,
        sniperMaxMinutes: 60
      });

      if (isRrpDropMode) {
        ranking.filtered = ranking.scoredAll
          .filter((it) => it.rrpDropPct !== null && it.rrpDropPct >= 15)
          .sort((a, b) => (b.rrpDropPct || 0) - (a.rrpDropPct || 0));
        ranking.topDeals = ranking.filtered;
      }

      decorateCards(ranking, scanned);

      // Header pills
      const dealCount = ranking.deals.length;
      const sniperCount = ranking.sniperDeals.length;
      if (dealCount > 0) {
        els.pillCount.textContent =
          sniperCount > 0 ? `🔥 ${dealCount} Deals · ⏱ ${sniperCount}` : `🔥 ${dealCount} Deals`;
        els.pillCount.dataset.empty = 'false';
      } else {
        els.pillCount.textContent = `${ranking.matchedCount} scanned`;
        els.pillCount.dataset.empty = 'true';
      }

      if (ranking.benchmarkPrice > 0) {
        const medStr = core.formatMoney(ranking.benchmarkPrice, workingCurrency);
        els.benchVal.textContent = medStr;
        els.pillMed.textContent = `Ref ${medStr}`;
      } else {
        els.benchVal.textContent = '—';
        els.pillMed.textContent = '';
      }

      // Benchmark subtitle
      if (ranking.benchmarkSource === 'custom') {
        els.benchSub.textContent = `Custom target resale • ${ranking.matchedCount}/${ranking.totalOnPage} cards`;
      } else if (useExternal && state.externalBenchmark > 0) {
        els.benchSub.textContent = `${state.externalBenchmarkLabel} (${state.externalSampleCount} comps) • ${ranking.matchedCount} cards`;
      } else if (state.externalStatusText && els.benchSource.value !== 'page_median') {
        els.benchSub.textContent = state.externalStatusText;
      } else if (ranking.benchmarkSource === 'page_median' && ranking.pageSummary) {
        const p25 = core.formatMoney(ranking.pageSummary.p25, workingCurrency);
        const p75 = core.formatMoney(ranking.pageSummary.p75, workingCurrency);
        els.benchSub.textContent = `Page median (${p25}–${p75}) • ${ranking.matchedCount} cards`;
      } else {
        els.benchSub.textContent = `Need ≥3 listings or set Custom ${currSym}`;
      }

      // Broad search / spread warning
      const q = getSearchQueryFromUrl(site);
      const qWords = q ? q.split(/\s+/).filter(Boolean).length : 0;
      const spreadWide =
        ranking.benchmarkSource === 'page_median' &&
        ranking.pageSummary &&
        ranking.pageSummary.riskFlags &&
        ranking.pageSummary.riskFlags.highSpread;
      if (!els.customBench.value && (spreadWide || (qWords <= 1 && ranking.matchedCount >= 6 && !els.titleFilter.value.trim()))) {
        els.warn.textContent =
          '⚠ Broad category mix detected — type a model/item word in Filter above (e.g. "jacket -kids") or set Custom target resale for accurate profits.';
        els.warn.classList.add('visible');
      } else {
        els.warn.classList.remove('visible');
      }

      // Render Top Deals list
      const listItems = ranking.topDeals.slice(0, 15);
      els.dealsSummary.textContent = isRrpDropMode
        ? `RRP Price Drops (${ranking.topDeals.length} of ${ranking.matchedCount})`
        : `Top Opportunities (${ranking.topDeals.length} of ${ranking.matchedCount})`;

      if (ranking.totalOnPage === 0) {
        els.list.innerHTML = `<div class="sc-empty">No listings detected yet — scroll or click ↻ to rescan.</div>`;
        return;
      }

      if (listItems.length === 0) {
        els.list.innerHTML = `<div class="sc-empty">No items meet Min Profit (${core.formatMoney(Number.isFinite(minProfit) ? minProfit : 10, workingCurrency)}) right now.<br/>Try lowering Min Profit, switching Sort to Newest / Resale, or setting Custom Resale.</div>`;
        return;
      }

      els.list.innerHTML = listItems
        .map((it) => {
          const buyStr = core.formatMoney(it.buyTotal, workingCurrency);
          const profitStr =
            it.netProfit !== null ? core.formatMoney(it.netProfit, workingCurrency, true) : '—';
          const roiStr = it.roiPct !== null ? `+${Math.round(it.roiPct)}% ROI` : '';
          const discStr = it.discountPct !== null && it.discountPct > 0 ? `-${Math.round(it.discountPct)}%` : '';
          const rrpTag =
            it.rrpDropPct && it.rrpDropPct >= 15
              ? `<span class="sc-tag-sniper">-${it.rrpDropPct}% RRP</span>`
              : '';
          const resaleTag = it.isResale ? `<span class="sc-tag-sniper">Resale</span>` : '';
          const sniperTag =
            it.listingType === 'auction'
              ? `<span class="sc-tag-sniper">⏱ ${formatMinutesCompact(it.timeLeftMinutes) || 'Auction'}${it.bidCount !== null ? ` · ${it.bidCount}b` : ''}</span>`
              : '';

          return `
            <div class="sc-deal-row" data-tier="${it.tier}" data-item-id="${escapeHtml(it.id)}">
              <div class="sc-deal-top">
                <div class="sc-deal-title">${escapeHtml(it.title)}</div>
                <div class="sc-deal-profit">${isRrpDropMode && it.rrpDropPct ? `-${it.rrpDropPct}%` : profitStr}</div>
              </div>
              <div class="sc-deal-meta">
                <div class="sc-deal-tags">
                  <span>Buy ${buyStr}</span>
                  ${roiStr ? `<span>${roiStr}</span>` : ''}
                  ${discStr && !isRrpDropMode ? `<span>${discStr}</span>` : ''}
                  ${rrpTag}
                  ${resaleTag}
                  ${sniperTag}
                </div>
                <a class="sc-open-link" href="${escapeHtml(it.url)}" target="_blank" rel="noopener">Open ↗</a>
              </div>
            </div>
          `;
        })
        .join('');

      // Click row -> scroll & pulse card on page; clicking Open opens new tab
      const rows = els.list.querySelectorAll('.sc-deal-row');
      const cardById = new Map(listItems.map((it) => [it.id, it.cardEl]));
      rows.forEach((row) => {
        row.addEventListener('click', (e) => {
          if (e.target && e.target.closest('a.sc-open-link')) {
            return;
          }
          const targetCard = cardById.get(row.dataset.itemId);
          if (targetCard && targetCard.isConnected) {
            targetCard.scrollIntoView({ behavior: 'smooth', block: 'center' });
            targetCard.classList.remove('uk-flipcalc-card-pulse');
            void targetCard.offsetWidth;
            targetCard.classList.add('uk-flipcalc-card-pulse');
          }
        });
      });
    }

    async function loadBenchmark(forceRefresh) {
      const source = els.benchSource.value;
      const query = getSearchQueryFromUrl(site);
      const seq = ++state.fetchSeq;

      state.externalBenchmark = 0;
      state.externalBenchmarkLabel = '';
      state.externalSampleCount = 0;
      state.externalStatusText = '';

      if (source === 'page_median') {
        renderScanner();
        return;
      }

      if (!query) {
        state.externalStatusText = 'No keyword in URL — using Page Median';
        renderScanner();
        return;
      }

      // 1) Same-origin eBay Sold Comps (1 single fetch!)
      if (source === 'ebay_sold' && site === 'ebay') {
        state.externalStatusText = `Fetching ${siteInfo.siteLabel} Sold median...`;
        renderScanner();

        const params = new URLSearchParams({
          _nkw: query,
          LH_Sold: '1',
          LH_Complete: '1',
          _sop: '13'
        });
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 7500);
        try {
          const resp = await fetch(`/sch/i.html?${params.toString()}`, {
            method: 'GET',
            credentials: 'same-origin',
            cache: forceRefresh ? 'no-store' : 'default',
            signal: controller.signal
          });
          clearTimeout(timer);
          if (seq !== state.fetchSeq) return;
          if (resp.ok) {
            const html = await resp.text();
            const parsed = core.parseEbaySoldHtml(html, workingCurrency);
            if (!parsed.blocked && parsed.items.length >= 2) {
              const summary = core.analyzeSoldComps(parsed.items, {
                targetCurrency: workingCurrency,
                marketCurrency: workingCurrency,
                fxRates: state.fxRates,
                query
              });
              if (summary && summary.median > 0) {
                state.externalBenchmark = summary.median;
                state.externalBenchmarkLabel = `${siteInfo.siteLabel} Sold`;
                state.externalSampleCount = summary.count;
                state.externalStatusText = '';
                renderScanner();
                return;
              }
            }
          }
        } catch (_) {
          clearTimeout(timer);
        }

        if (seq !== state.fetchSeq) return;
        state.externalStatusText = 'Sold lookup unavailable — using Page Median';
        renderScanner();
        return;
      }

      // 2) Vinted UK Active Comps (when hunting on eBay and checking Vinted resale)
      if (source === 'vinted_uk') {
        state.externalStatusText = 'Fetching Vinted UK Active median...';
        renderScanner();
        const bgResp = await sendRuntimeMessage(
          {
            type: 'FETCH_VINTED_COMPS',
            query,
            condition: 'any',
            forceRefresh: Boolean(forceRefresh)
          },
          12000
        );
        if (seq !== state.fetchSeq) return;
        if (bgResp && bgResp.ok && bgResp.json) {
          const parsed = core.parseVintedApiItems(bgResp.json, 'GBP', '');
          if (parsed.items.length >= 2) {
            const summary = core.analyzeSoldComps(parsed.items, {
              targetCurrency: workingCurrency,
              marketCurrency: 'GBP',
              fxRates: state.fxRates,
              query
            });
            if (summary && summary.median > 0) {
              state.externalBenchmark = summary.median;
              state.externalBenchmarkLabel = 'Vinted UK Active';
              state.externalSampleCount = summary.count;
              state.externalStatusText = '';
              renderScanner();
              return;
            }
          }
        }
        state.externalStatusText = 'Vinted lookup failed — using Page Median';
        renderScanner();
        return;
      }

      // 3) eBay UK Sold on Vinted catalog (check synced storage first, or prompt 1-click Sync)
      if (source === 'ebay_uk_sold') {
        const synced = await readSyncedComps();
        if (seq !== state.fetchSeq) return;
        if (
          synced &&
          synced.marketId === 'ebay_uk' &&
          Array.isArray(synced.items) &&
          synced.items.length >= 2 &&
          Date.now() - synced.updatedAt < 20 * 60 * 1000
        ) {
          const sq = String(synced.query || '').toLowerCase();
          const cq = query.toLowerCase();
          if (sq === cq || sq.includes(cq) || cq.includes(sq)) {
            const summary = core.analyzeSoldComps(synced.items, {
              targetCurrency: workingCurrency,
              marketCurrency: 'GBP',
              fxRates: state.fxRates,
              query
            });
            if (summary && summary.median > 0) {
              state.externalBenchmark = summary.median;
              state.externalBenchmarkLabel = 'eBay UK Sold (Synced)';
              state.externalSampleCount = summary.count;
              state.externalStatusText = '';
              renderScanner();
              return;
            }
          }
        }
        state.externalStatusText = 'Click "eBay UK Sold ↗" below to auto-sync sold median';
        renderScanner();
        return;
      }

      // 4) eBay US / DE Sold (background fetch with live FX)
      if (source === 'ebay_us_sold' || source === 'ebay_de_sold') {
        const targetMarketId = source === 'ebay_de_sold' ? 'ebay_de' : 'ebay_us';
        const targetMarketCurr = source === 'ebay_de_sold' ? 'EUR' : 'USD';
        const targetMarketLabel = source === 'ebay_de_sold' ? 'eBay DE Sold' : 'eBay US Sold';
        state.externalStatusText = `Fetching ${targetMarketLabel} median...`;
        renderScanner();
        const bgResp = await sendRuntimeMessage(
          {
            type: 'FETCH_SOLD_COMPS',
            marketId: targetMarketId,
            query,
            condition: 'any',
            forceRefresh: Boolean(forceRefresh)
          },
          14000
        );
        if (seq !== state.fetchSeq) return;
        if (bgResp && bgResp.ok && bgResp.html && !bgResp.blocked) {
          const parsed = core.parseEbaySoldHtml(bgResp.html, targetMarketCurr);
          if (!parsed.blocked && parsed.items.length >= 2) {
            const summary = core.analyzeSoldComps(parsed.items, {
              targetCurrency: workingCurrency,
              marketCurrency: targetMarketCurr,
              fxRates: state.fxRates,
              query
            });
            if (summary && summary.median > 0) {
              state.externalBenchmark = summary.median;
              state.externalBenchmarkLabel = targetMarketLabel;
              state.externalSampleCount = summary.count;
              state.externalStatusText = '';
              renderScanner();
              return;
            }
          }
        }
        state.externalStatusText = `${targetMarketLabel} lookup failed — using Page Median`;
        renderScanner();
      }
    }

    // Collapse / Expand
    const setCollapsed = (collapsed) => {
      els.card.classList.toggle('sc-collapsed', collapsed);
      els.toggle.textContent = collapsed ? '+' : '—';
      saveScannerPrefs({ collapsed });
    };
    els.header.addEventListener('click', () => {
      setCollapsed(!els.card.classList.contains('sc-collapsed'));
    });

    // Filter chips
    els.chips.addEventListener('click', (e) => {
      const btn = e.target.closest('.sc-chip');
      if (!btn) return;
      state.filterMode = btn.dataset.filter || 'all';
      els.chips.querySelectorAll('.sc-chip').forEach((c) => {
        c.classList.toggle('active', c === btn);
      });
      renderScanner();
    });

    // Inputs & preferences
    els.benchSource.addEventListener('change', () => loadBenchmark(false));
    els.rescanBtn.addEventListener('click', () => loadBenchmark(true));
    els.customBench.addEventListener('input', renderScanner);
    els.titleFilter.addEventListener('input', renderScanner);
    if (els.maxBids) els.maxBids.addEventListener('change', renderScanner);

    els.platform.addEventListener('change', () => {
      saveScannerPrefs({ platform: els.platform.value });
      renderScanner();
    });
    els.minProfit.addEventListener('input', () => {
      const v = parseFloat(els.minProfit.value);
      if (Number.isFinite(v)) saveScannerPrefs({ minProfit: v });
      renderScanner();
    });
    els.outbound.addEventListener('input', () => {
      const v = parseFloat(els.outbound.value);
      if (Number.isFinite(v)) saveScannerPrefs({ outbound: v });
      renderScanner();
    });
    if (els.vintedInbound) {
      els.vintedInbound.addEventListener('input', () => {
        const v = parseFloat(els.vintedInbound.value);
        if (Number.isFinite(v)) saveScannerPrefs({ vintedInbound: v });
        renderScanner();
      });
    }
    if (els.minRoi) {
      els.minRoi.addEventListener('input', () => {
        const v = parseFloat(els.minRoi.value);
        if (Number.isFinite(v)) saveScannerPrefs({ minRoi: v });
        renderScanner();
      });
    }
    els.dimSkips.addEventListener('change', () => {
      saveScannerPrefs({ dimSkips: els.dimSkips.checked });
      renderScanner();
    });

    // Live-receive eBay UK Sold sync when user clicks "eBay UK Sold ↗" on Vinted or Amazon UK
    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.onChanged) {
      chrome.storage.onChanged.addListener((changes, areaName) => {
        if (areaName !== 'local' || !changes[SYNCED_COMPS_STORAGE_KEY]) {
          return;
        }
        const nextVal = changes[SYNCED_COMPS_STORAGE_KEY].newValue;
        if ((site === 'vinted' || site === 'amazon') && nextVal && nextVal.marketId === 'ebay_uk') {
          if (Array.from(els.benchSource.options).some((o) => o.value === 'ebay_uk_sold')) {
            els.benchSource.value = 'ebay_uk_sold';
            loadBenchmark(false);
          }
        }
      });
    }

    // Watch for infinite scroll / SPA filter updates (ignoring our own badge DOM edits)
    let mutTimer = null;
    const observer = new MutationObserver((mutations) => {
      const relevant = mutations.some((m) => {
        if (m.target && m.target.id === SCANNER_HOST_ID) return false;
        for (const n of m.addedNodes) {
          if (n && n.nodeType === 1 && n.classList && n.classList.contains('uk-flipcalc-card-badge')) {
            return false;
          }
        }
        return true;
      });
      if (!relevant) return;
      clearTimeout(mutTimer);
      mutTimer = setTimeout(() => {
        renderScanner();
        observer.takeRecords();
      }, 650);
    });
    observer.observe(document.body || document.documentElement, {
      childList: true,
      subtree: true
    });

    const isStillSearchPage = () => {
      if (site === 'ebay') {
        return core.isEbayBrowsePath(window.location.pathname, window.location.search);
      }
      if (site === 'vinted') {
        const p = new URLSearchParams(window.location.search);
        return core.isVintedBrowsePath(window.location.pathname) && p.get('flipcalc_sync') !== '1';
      }
      if (site === 'amazon') {
        const p = new URLSearchParams(window.location.search);
        return core.isAmazonBrowsePath(window.location.pathname) && p.get('flipcalc_amz_ref') !== '1';
      }
      return false;
    };

    let lastUrl = window.location.href;
    const urlTimer = setInterval(() => {
      if (window.location.href !== lastUrl) {
        lastUrl = window.location.href;
        if (!isStillSearchPage()) {
          clearInterval(urlTimer);
          clearTimeout(mutTimer);
          observer.disconnect();
          clearCardDecorations();
          if (host && host.parentNode) {
            host.parentNode.removeChild(host);
          }
          if (ctx && typeof ctx.onLeaveSearchPage === 'function') {
            ctx.onLeaveSearchPage();
          }
          return;
        }
        loadBenchmark(false);
      }
    }, 800);

    // Boot: load FX rates & saved scanner prefs, then scan & fetch benchmark
    Promise.all([
      loadScannerPrefs(),
      sendRuntimeMessage({ type: 'FETCH_FX_RATES', forceRefresh: false }, 5000)
    ]).then(([prefs, fxResp]) => {
      if (fxResp && fxResp.ok && fxResp.rates) {
        state.fxRates = Object.assign({}, core.FALLBACK_FX_RATES, fxResp.rates);
      }
      if (prefs.platform && core.PLATFORMS[prefs.platform]) {
        els.platform.value = prefs.platform;
      }
      if (Number.isFinite(prefs.minProfit)) {
        els.minProfit.value = String(prefs.minProfit);
      }
      if (Number.isFinite(prefs.outbound)) {
        els.outbound.value = Number(prefs.outbound).toFixed(2);
      }
      if (els.vintedInbound && Number.isFinite(prefs.vintedInbound)) {
        els.vintedInbound.value = Number(prefs.vintedInbound).toFixed(2);
      }
      if (els.minRoi && Number.isFinite(prefs.minRoi)) {
        els.minRoi.value = String(prefs.minRoi);
      }
      if (typeof prefs.dimSkips === 'boolean') {
        els.dimSkips.checked = prefs.dimSkips;
      }
      if (prefs.collapsed === true) {
        els.card.classList.add('sc-collapsed');
        els.toggle.textContent = '+';
      }

      // If URL is already Ending Auctions on eBay, pre-highlight the Auction chip
      if (site === 'ebay') {
        const p = new URLSearchParams(window.location.search);
        if (p.get('LH_Auction') === '1' && p.get('_sop') === '1') {
          state.filterMode = 'auction';
          els.chips.querySelectorAll('.sc-chip').forEach((c) => {
            c.classList.toggle('active', c.dataset.filter === 'auction');
          });
        }
      }

      renderScanner();
      observer.takeRecords();
      loadBenchmark(false);
      // One delayed rescan for late-hydrated cards (e.g. Vinted React hydration)
      setTimeout(() => {
        if (isStillSearchPage()) {
          renderScanner();
          observer.takeRecords();
        }
      }, 1400);
    });
  }

  root.UKFlipCalcScanner = {
    init,
    scanEbaySearchCards,
    scanVintedCatalogCards,
    scanAmazonSearchCards
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);
