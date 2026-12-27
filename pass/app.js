import { SITE_CONFIG, CONTENT } from './content.js';

const STORAGE_KEY = 'picklepass-lang';
const VALID_LANGS = new Set(SITE_CONFIG.supportedLangs);
const SVG_NS = 'http://www.w3.org/2000/svg';

let currentLang = getInitialLang();
let activeTab = 'player';
let lastTrigger = null;

// Hero background video state
let videoUserPaused = false;
let videoReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
let videoInView = true;

function getInitialLang() {
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    if (saved && VALID_LANGS.has(saved)) {
      return saved;
    }
  } catch {
    // Ignore storage errors in restricted browsing modes.
  }
  return SITE_CONFIG.defaultLang;
}

function getValueByPath(obj, path) {
  return path.split('.').reduce((acc, part) => (acc ? acc[part] : undefined), obj);
}

function buildWhatsAppUrl(message) {
  const digits = String(SITE_CONFIG.whatsappNumber || '').replace(/\D/g, '');
  const base = digits ? `https://wa.me/${digits}` : 'https://wa.me/';
  return `${base}?text=${encodeURIComponent(message)}`;
}

function renderVideoButtonState() {
  const toggleBtn = document.getElementById('hero-video-toggle');
  const iconSvg = document.getElementById('hero-video-icon');
  const labelEl = document.getElementById('hero-video-label');
  const copy = CONTENT[currentLang]?.hero?.videoControls;
  if (!toggleBtn || !iconSvg || !labelEl || !copy) return;

  const isPaused = videoUserPaused || videoReducedMotion;
  toggleBtn.setAttribute('aria-pressed', String(isPaused));
  labelEl.textContent = isPaused ? copy.play : copy.pause;

  iconSvg.innerHTML = '';
  if (isPaused) {
    const tri = document.createElementNS(SVG_NS, 'path');
    tri.setAttribute('d', 'M4.5 2.75L12.75 8L4.5 13.25V2.75Z');
    tri.setAttribute('fill', 'currentColor');
    iconSvg.appendChild(tri);
  } else {
    const r1 = document.createElementNS(SVG_NS, 'rect');
    r1.setAttribute('x', '3');
    r1.setAttribute('y', '2.5');
    r1.setAttribute('width', '3.5');
    r1.setAttribute('height', '11');
    r1.setAttribute('rx', '0.75');
    r1.setAttribute('fill', 'currentColor');
    const r2 = document.createElementNS(SVG_NS, 'rect');
    r2.setAttribute('x', '9.5');
    r2.setAttribute('y', '2.5');
    r2.setAttribute('width', '3.5');
    r2.setAttribute('height', '11');
    r2.setAttribute('rx', '0.75');
    r2.setAttribute('fill', 'currentColor');
    iconSvg.append(r1, r2);
  }
}

function syncHeroVideoPlayback() {
  const video = document.getElementById('hero-video');
  if (!video) return;

  const shouldPlay = !videoUserPaused && !videoReducedMotion && videoInView;
  if (shouldPlay) {
    const playPromise = video.play();
    if (playPromise && typeof playPromise.catch === 'function') {
      playPromise.catch(() => {
        // Autoplay blocked silently; crisp poster remains visible.
      });
    }
  } else {
    video.pause();
  }
  renderVideoButtonState();
}

function initHeroVideo() {
  const video = document.getElementById('hero-video');
  const toggleBtn = document.getElementById('hero-video-toggle');
  const hero = document.getElementById('top');
  if (!video || !toggleBtn) return;

  if (videoReducedMotion) {
    video.pause();
  }

  toggleBtn.addEventListener('click', () => {
    const currentlyPaused = videoUserPaused || videoReducedMotion;
    if (currentlyPaused) {
      videoUserPaused = false;
      videoReducedMotion = false;
    } else {
      videoUserPaused = true;
    }
    syncHeroVideoPlayback();
  });

  const motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  if (typeof motionQuery.addEventListener === 'function') {
    motionQuery.addEventListener('change', (event) => {
      videoReducedMotion = event.matches;
      syncHeroVideoPlayback();
    });
  }

  if (hero && 'IntersectionObserver' in window) {
    const io = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          videoInView = entry.isIntersecting;
          syncHeroVideoPlayback();
        });
      },
      { threshold: 0.05 }
    );
    io.observe(hero);
  }

  syncHeroVideoPlayback();
}

function renderTicker(copy) {
  const strip = document.getElementById('ticker-strip');
  if (strip && copy.ticker?.ariaLabel) {
    strip.setAttribute('aria-label', copy.ticker.ariaLabel);
  }

  const list = document.getElementById('ticker-list');
  if (!list || !copy.ticker?.items) return;
  list.innerHTML = '';

  copy.ticker.items.forEach((item) => {
    const li = document.createElement('li');
    li.className = 'ticker-strip__item';

    const a = document.createElement('a');
    a.className = 'ticker-strip__link';
    if (item.tone === 'home') a.classList.add('ticker-strip__link--home');
    if (item.tone === 'next') a.classList.add('ticker-strip__link--next');
    a.href = item.href;

    const code = document.createElement('span');
    code.className = 'ticker-strip__code';
    code.textContent = item.code;

    const label = document.createElement('span');
    label.className = 'ticker-strip__label';
    label.textContent = item.label;

    a.append(code, label);

    if (item.status) {
      const status = document.createElement('span');
      status.className = 'ticker-strip__status';
      status.textContent = item.status;
      a.appendChild(status);
    }

    li.appendChild(a);
    list.appendChild(li);
  });
}

function renderNav(copy) {
  copy.nav.links.forEach((link) => {
    const navAnchor = document.querySelector(`[data-nav-id="${link.id}"]`);
    if (navAnchor) {
      navAnchor.textContent = link.label;
      navAnchor.setAttribute('href', link.href);
    }
  });

  const footerList = document.getElementById('footer-nav-list');
  if (footerList) {
    footerList.innerHTML = '';
    copy.footer.links.forEach((link) => {
      const li = document.createElement('li');
      const a = document.createElement('a');
      a.className = 'footer-nav__link';
      a.href = link.href;
      a.textContent = link.label;
      li.appendChild(a);
      footerList.appendChild(li);
    });
  }

  const toggleGroup = document.getElementById('lang-toggle');
  if (toggleGroup) {
    toggleGroup.setAttribute('aria-label', copy.nav.langToggle.ariaLabel);
    toggleGroup.querySelectorAll('[data-lang]').forEach((btn) => {
      const lang = btn.getAttribute('data-lang');
      btn.textContent = lang === 'zh' ? copy.nav.langToggle.zhLabel : copy.nav.langToggle.enLabel;
      btn.setAttribute('aria-pressed', String(lang === currentLang));
    });
  }
}

function renderPromises(copy) {
  const list = document.getElementById('promises-list');
  if (!list) return;
  list.innerHTML = '';

  copy.passport.promises.forEach((item) => {
    const li = document.createElement('li');
    li.className = 'spec-ledger__item';

    const h3 = document.createElement('h3');
    h3.className = 'spec-ledger__title';
    h3.textContent = item.title;

    const p = document.createElement('p');
    p.className = 'spec-ledger__body';
    p.textContent = item.body;

    li.append(h3, p);
    list.appendChild(li);
  });
}

function renderHubs(copy) {
  const grid = document.getElementById('hubs-grid');
  if (!grid) return;
  grid.innerHTML = '';

  copy.community.hubs.forEach((hub) => {
    const li = document.createElement('li');
    li.className = `circuit-tile circuit-tile--${hub.state}`;

    const top = document.createElement('div');
    top.className = 'circuit-tile__top';

    const code = document.createElement('span');
    code.className = 'circuit-tile__code';
    code.textContent = hub.code;

    const status = document.createElement('span');
    status.className = 'circuit-tile__status';
    status.textContent = hub.status;

    top.append(code, status);

    const city = document.createElement('p');
    city.className = 'circuit-tile__city';
    city.textContent = hub.city;

    const note = document.createElement('p');
    note.className = 'circuit-tile__note';
    note.textContent = hub.note;

    li.append(top, city, note);
    grid.appendChild(li);
  });
}

function renderShowdowns(copy) {
  const cols = copy.showdowns.columns;
  Object.entries(cols).forEach(([key, label]) => {
    const th = document.querySelector(`[data-col="${key}"]`);
    if (th) th.textContent = label;
  });

  document.querySelectorAll('[data-scoreboard-link]').forEach((a) => {
    a.setAttribute('href', copy.showdowns.appUrl || SITE_CONFIG.scoreboardUrl);
  });

  const tbody = document.getElementById('showdowns-tbody');
  if (!tbody) return;
  tbody.innerHTML = '';

  const rowCityDefaults = {
    'kl-weekly': 'Kuala Lumpur',
    'mdn-launch': 'Medan',
    'sea-open': 'Bali',
  };

  const statusClasses = {
    'kl-weekly': 'status-tag--live',
    'mdn-launch': 'status-tag--next',
    'sea-open': 'status-tag--planned',
  };

  copy.showdowns.rows.forEach((row) => {
    const tr = document.createElement('tr');
    tr.setAttribute('data-row-id', row.id);

    const tdCity = document.createElement('td');
    tdCity.className = 'schedule-cell--city';
    tdCity.setAttribute('data-label', cols.city);
    tdCity.textContent = row.city;

    const tdSession = document.createElement('td');
    tdSession.className = 'schedule-cell--session';
    tdSession.setAttribute('data-label', cols.session);
    tdSession.textContent = row.session;

    const tdFormat = document.createElement('td');
    tdFormat.setAttribute('data-label', cols.format);
    tdFormat.textContent = row.format;

    const tdStatus = document.createElement('td');
    tdStatus.setAttribute('data-label', cols.status);
    const badge = document.createElement('span');
    badge.className = `status-tag ${statusClasses[row.id] || 'status-tag--planned'}`;
    badge.textContent = row.status;
    tdStatus.appendChild(badge);

    const tdAction = document.createElement('td');
    tdAction.className = 'schedule-cell--action';
    tdAction.setAttribute('data-label', cols.action);
    const btn = document.createElement('button');
    btn.className = 'btn btn--quiet btn--sm';
    btn.type = 'button';
    btn.setAttribute('data-open-dialog', row.mode || 'player');
    btn.setAttribute('data-city', rowCityDefaults[row.id] || 'Kuala Lumpur');
    btn.textContent = row.actionLabel;
    tdAction.appendChild(btn);

    tr.append(tdCity, tdSession, tdFormat, tdStatus, tdAction);
    tbody.appendChild(tr);
  });
}

function renderStayHighlights(copy) {
  const list = document.getElementById('stay-highlights');
  if (!list) return;
  list.innerHTML = '';

  copy.stay.highlights.forEach((item) => {
    const li = document.createElement('li');
    li.className = 'stay-highlight';

    const h3 = document.createElement('h3');
    h3.className = 'stay-highlight__title';
    h3.textContent = item.title;

    const p = document.createElement('p');
    p.className = 'stay-highlight__body';
    p.textContent = item.body;

    li.append(h3, p);
    list.appendChild(li);
  });
}

function renderModalCopy(copy) {
  const closeBtn = document.querySelector('[data-close-dialog]');
  if (closeBtn) closeBtn.setAttribute('aria-label', copy.modal.closeLabel);

  const tabPlayer = document.getElementById('tab-player');
  const tabPartner = document.getElementById('tab-partner');
  if (tabPlayer) tabPlayer.textContent = copy.modal.tabs.player;
  if (tabPartner) tabPartner.textContent = copy.modal.tabs.partner;

  const playerName = document.getElementById('player-name');
  if (playerName) playerName.placeholder = copy.modal.player.namePlaceholder;
  const playerDupr = document.getElementById('player-dupr');
  if (playerDupr) playerDupr.placeholder = copy.modal.player.duprPlaceholder;

  const playerCity = document.getElementById('player-city');
  if (playerCity) {
    const selectedValue = playerCity.value;
    playerCity.innerHTML = '';
    copy.community.hubs.forEach((hub, idx) => {
      const opt = document.createElement('option');
      const enCity = CONTENT.en.community.hubs[idx]?.city || hub.city;
      opt.value = enCity;
      opt.textContent = hub.city;
      if (enCity === selectedValue) opt.selected = true;
      playerCity.appendChild(opt);
    });
    if (playerCity.selectedIndex < 0 && playerCity.options.length > 0) {
      playerCity.selectedIndex = 0;
    }
  }

  const partnerName = document.getElementById('partner-name');
  if (partnerName) partnerName.placeholder = copy.modal.partner.namePlaceholder;
  const partnerOrg = document.getElementById('partner-org');
  if (partnerOrg) partnerOrg.placeholder = copy.modal.partner.orgPlaceholder;

  const partnerCity = document.getElementById('partner-city');
  if (partnerCity && partnerCity.dataset.dirty !== 'true') {
    partnerCity.value = copy.community.hubs[0]?.city || CONTENT.en.community.hubs[0].city;
  }

  const partnerSelect = document.getElementById('partner-type');
  if (partnerSelect) {
    const prevIndex = Math.max(0, partnerSelect.selectedIndex);
    partnerSelect.innerHTML = '';
    copy.modal.partner.inquiryTypes.forEach((type, idx) => {
      const opt = document.createElement('option');
      opt.value = type;
      opt.textContent = type;
      if (idx === prevIndex) opt.selected = true;
      partnerSelect.appendChild(opt);
    });
  }

  const playerFallback = document.getElementById('player-fallback');
  if (playerFallback && !playerFallback.querySelector('a')) {
    playerFallback.textContent = copy.modal.fallbackNotice;
  }

  const partnerFallback = document.getElementById('partner-fallback');
  if (partnerFallback && !partnerFallback.querySelector('a')) {
    partnerFallback.textContent = copy.modal.fallbackNotice;
  }

  updateDialogTitle(copy);
}

function updateDialogTitle(copy = CONTENT[currentLang]) {
  const titleEl = document.getElementById('dialog-title');
  if (!titleEl) return;
  titleEl.textContent = activeTab === 'partner' ? copy.modal.partner.title : copy.modal.player.title;
}

function applyLanguage(lang) {
  currentLang = VALID_LANGS.has(lang) ? lang : SITE_CONFIG.defaultLang;
  const copy = CONTENT[currentLang];

  document.documentElement.lang = currentLang === 'zh' ? 'zh-Hans' : 'en';
  document.title = copy.meta.title;

  const metaDesc = document.querySelector('meta[name="description"]');
  if (metaDesc) metaDesc.setAttribute('content', copy.meta.description);

  document.querySelectorAll('[data-i18n]').forEach((el) => {
    const value = getValueByPath(copy, el.getAttribute('data-i18n'));
    if (typeof value === 'string') {
      el.textContent = value;
    }
  });

  document.querySelectorAll('[data-i18n-alt]').forEach((el) => {
    const value = getValueByPath(copy, el.getAttribute('data-i18n-alt'));
    if (typeof value === 'string') {
      el.setAttribute('alt', value);
    }
  });

  renderTicker(copy);
  renderNav(copy);
  renderPromises(copy);
  renderHubs(copy);
  renderShowdowns(copy);
  renderStayHighlights(copy);
  renderModalCopy(copy);
  renderVideoButtonState();

  try {
    window.localStorage.setItem(STORAGE_KEY, currentLang);
  } catch {
    // Ignore storage errors.
  }
}

function setActiveTab(tabName) {
  activeTab = tabName === 'partner' ? 'partner' : 'player';

  const tabPlayer = document.getElementById('tab-player');
  const tabPartner = document.getElementById('tab-partner');
  const panelPlayer = document.getElementById('panel-player');
  const panelPartner = document.getElementById('panel-partner');

  const isPlayer = activeTab === 'player';

  if (tabPlayer) {
    tabPlayer.setAttribute('aria-selected', String(isPlayer));
    tabPlayer.setAttribute('tabindex', isPlayer ? '0' : '-1');
  }
  if (tabPartner) {
    tabPartner.setAttribute('aria-selected', String(!isPlayer));
    tabPartner.setAttribute('tabindex', !isPlayer ? '0' : '-1');
  }
  if (panelPlayer) panelPlayer.hidden = !isPlayer;
  if (panelPartner) panelPartner.hidden = isPlayer;

  updateDialogTitle();
}

function clearFormMessages(formId) {
  const form = document.getElementById(formId);
  if (!form) return;
  form.querySelectorAll('[aria-invalid]').forEach((el) => el.removeAttribute('aria-invalid'));
  const help = form.querySelector('[aria-live]');
  if (help) {
    help.textContent = '';
    help.classList.remove('dialog-form__help--ok');
  }
}

function initDialog() {
  const dialog = document.getElementById('inquiry-dialog');
  if (!dialog) return;

  const openDialog = (trigger) => {
    lastTrigger = trigger;
    const mode = trigger.getAttribute('data-open-dialog') || 'player';
    setActiveTab(mode);
    clearFormMessages('form-player');
    clearFormMessages('form-partner');

    const presetCity = trigger.getAttribute('data-city');
    if (presetCity) {
      const citySelect = document.getElementById('player-city');
      if (citySelect) citySelect.value = presetCity;
    }

    const presetInquiry = trigger.getAttribute('data-inquiry-type');
    if (presetInquiry && mode === 'partner') {
      const typeSelect = document.getElementById('partner-type');
      if (typeSelect) {
        const idx = CONTENT.en.modal.partner.inquiryTypes.indexOf(presetInquiry);
        if (idx >= 0 && typeSelect.options[idx]) {
          typeSelect.selectedIndex = idx;
        }
      }
    }

    if (!dialog.open) {
      dialog.showModal();
    }

    const firstField = activeTab === 'partner'
      ? document.getElementById('partner-name')
      : document.getElementById('player-name');
    if (firstField) {
      firstField.focus();
    }
  };

  document.addEventListener('click', (event) => {
    const trigger = event.target.closest('[data-open-dialog]');
    if (trigger) {
      openDialog(trigger);
      return;
    }

    if (event.target.closest('[data-close-dialog]')) {
      dialog.close('cancel');
    }
  });

  dialog.addEventListener('close', () => {
    const _returnValue = dialog.returnValue;
    dialog.returnValue = '';
    if (lastTrigger && typeof lastTrigger.focus === 'function') {
      lastTrigger.focus();
    }
    lastTrigger = null;
  });

  // Safari light-dismiss fallback for browsers without HTMLDialogElement.prototype.closedBy.
  if (!('closedBy' in HTMLDialogElement.prototype)) {
    let pointerStartedOutside = false;

    const isOutside = (event) => {
      const rect = dialog.getBoundingClientRect();
      return (
        event.clientX < rect.left ||
        event.clientX > rect.right ||
        event.clientY < rect.top ||
        event.clientY > rect.bottom
      );
    };

    dialog.addEventListener('pointerdown', (event) => {
      pointerStartedOutside = event.target === dialog && isOutside(event);
    });

    dialog.addEventListener('pointerup', (event) => {
      if (pointerStartedOutside && event.target === dialog && isOutside(event)) {
        dialog.close('dismiss');
      }
      pointerStartedOutside = false;
    });
  }

  // Accessible tab switching with arrow keys.
  const tabList = dialog.querySelector('[role="tablist"]');
  if (tabList) {
    const tabs = Array.from(tabList.querySelectorAll('[role="tab"]'));

    tabs.forEach((tab) => {
      tab.addEventListener('click', () => {
        setActiveTab(tab.getAttribute('data-tab'));
      });
    });

    tabList.addEventListener('keydown', (event) => {
      const currentIndex = tabs.indexOf(document.activeElement);
      if (currentIndex === -1) return;

      let nextIndex = -1;
      if (event.key === 'ArrowRight') nextIndex = (currentIndex + 1) % tabs.length;
      if (event.key === 'ArrowLeft') nextIndex = (currentIndex - 1 + tabs.length) % tabs.length;
      if (event.key === 'Home') nextIndex = 0;
      if (event.key === 'End') nextIndex = tabs.length - 1;

      if (nextIndex >= 0) {
        event.preventDefault();
        tabs[nextIndex].focus();
        setActiveTab(tabs[nextIndex].getAttribute('data-tab'));
      }
    });
  }

  const showFallbackLink = (containerId, url) => {
    const container = document.getElementById(containerId);
    if (!container) return;
    container.textContent = '';
    const link = document.createElement('a');
    link.href = url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.textContent = CONTENT[currentLang].modal[activeTab].submitLabel;
    container.appendChild(link);
  };

  const partnerCityInput = document.getElementById('partner-city');
  if (partnerCityInput) {
    partnerCityInput.addEventListener('input', () => {
      partnerCityInput.dataset.dirty = 'true';
    });
  }

  const formPlayer = document.getElementById('form-player');
  if (formPlayer) {
    formPlayer.addEventListener('submit', (event) => {
      event.preventDefault();
      const copy = CONTENT[currentLang];
      const nameInput = document.getElementById('player-name');
      const cityInput = document.getElementById('player-city');
      const duprInput = document.getElementById('player-dupr');
      const stayInput = document.getElementById('player-stay');
      const help = document.getElementById('player-help');

      const name = nameInput.value.trim();
      if (!name) {
        nameInput.setAttribute('aria-invalid', 'true');
        help.classList.remove('dialog-form__help--ok');
        help.textContent = copy.modal.validationError;
        nameInput.focus();
        return;
      }

      nameInput.removeAttribute('aria-invalid');
      const message = copy.modal.player.messageTemplate({
        name,
        city: cityInput.options[cityInput.selectedIndex]?.textContent || cityInput.value,
        dupr: duprInput.value.trim(),
        wantsStay: stayInput.checked,
      });
      const url = buildWhatsAppUrl(message);
      help.classList.add('dialog-form__help--ok');
      help.textContent = copy.modal.fallbackNotice;
      showFallbackLink('player-fallback', url);
      window.open(url, '_blank', 'noopener,noreferrer');
    });
  }

  const formPartner = document.getElementById('form-partner');
  if (formPartner) {
    formPartner.addEventListener('submit', (event) => {
      event.preventDefault();
      const copy = CONTENT[currentLang];
      const nameInput = document.getElementById('partner-name');
      const orgInput = document.getElementById('partner-org');
      const cityInput = document.getElementById('partner-city');
      const typeInput = document.getElementById('partner-type');
      const help = document.getElementById('partner-help');

      const name = nameInput.value.trim();
      const org = orgInput.value.trim();
      const city = cityInput.value.trim();

      let firstInvalid = null;
      [
        [nameInput, name],
        [orgInput, org],
        [cityInput, city],
      ].forEach(([el, val]) => {
        if (!val) {
          el.setAttribute('aria-invalid', 'true');
          if (!firstInvalid) firstInvalid = el;
        } else {
          el.removeAttribute('aria-invalid');
        }
      });

      if (firstInvalid) {
        help.classList.remove('dialog-form__help--ok');
        help.textContent = copy.modal.validationError;
        firstInvalid.focus();
        return;
      }

      const message = copy.modal.partner.messageTemplate({
        name,
        org,
        city,
        inquiryType: typeInput.value,
      });
      const url = buildWhatsAppUrl(message);
      help.classList.add('dialog-form__help--ok');
      help.textContent = copy.modal.fallbackNotice;
      showFallbackLink('partner-fallback', url);
      window.open(url, '_blank', 'noopener,noreferrer');
    });
  }
}

function initLanguageToggle() {
  const toggleGroup = document.getElementById('lang-toggle');
  if (!toggleGroup) return;

  toggleGroup.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-lang]');
    if (!btn) return;
    const lang = btn.getAttribute('data-lang');
    if (lang && lang !== currentLang) {
      applyLanguage(lang);
    }
  });
}

applyLanguage(currentLang);
initLanguageToggle();
initHeroVideo();
initDialog();
