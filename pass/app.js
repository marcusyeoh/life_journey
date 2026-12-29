import { SITE_CONFIG, CONTENT } from './content.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const COPY = CONTENT.en;

let activeTab = 'player';
let lastTrigger = null;

// Hero background video state
let videoUserPaused = false;
let videoReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
let videoInView = true;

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
  const copy = COPY.hero?.videoControls;
  if (!toggleBtn || !iconSvg || !copy) return;

  const isPaused = videoUserPaused || videoReducedMotion;
  toggleBtn.setAttribute('aria-pressed', String(isPaused));
  toggleBtn.setAttribute('aria-label', isPaused ? copy.play : copy.pause);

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
}

function renderPromises(copy) {
  const list = document.getElementById('promises-list');
  if (!list) return;
  list.innerHTML = '';

  copy.passport.promises.forEach((item) => {
    const li = document.createElement('li');
    li.className = 'spec-trio__item';

    const h3 = document.createElement('h3');
    h3.className = 'spec-trio__title';
    h3.textContent = item.title;

    const p = document.createElement('p');
    p.className = 'spec-trio__body';
    p.textContent = item.body;

    li.append(h3, p);
    list.appendChild(li);
  });
}

function renderHubs(copy) {
  const grid = document.getElementById('hubs-grid');
  if (!grid) return;
  grid.innerHTML = '';

  copy.community.hubs.forEach((hub, idx) => {
    const enCity = CONTENT.en.community.hubs[idx]?.city || hub.city;
    const li = document.createElement('li');

    const btn = document.createElement('button');
    btn.className = `circuit-tile circuit-tile--${hub.state}`;
    btn.type = 'button';
    btn.setAttribute('data-open-dialog', 'player');
    btn.setAttribute('data-city', enCity);

    const cue = document.createElementNS(SVG_NS, 'svg');
    cue.setAttribute('class', 'circuit-tile__cue');
    cue.setAttribute('width', '12');
    cue.setAttribute('height', '12');
    cue.setAttribute('viewBox', '0 0 16 16');
    cue.setAttribute('fill', 'none');
    cue.setAttribute('aria-hidden', 'true');
    const cuePath = document.createElementNS(SVG_NS, 'path');
    cuePath.setAttribute('d', 'M5 3.5h7.5V11M12.5 3.5L3.5 12.5');
    cuePath.setAttribute('stroke', 'currentColor');
    cuePath.setAttribute('stroke-width', '1.75');
    cuePath.setAttribute('stroke-linecap', 'round');
    cuePath.setAttribute('stroke-linejoin', 'round');
    cue.appendChild(cuePath);

    const code = document.createElement('span');
    code.className = 'circuit-tile__code';
    code.textContent = hub.code;

    const city = document.createElement('span');
    city.className = 'circuit-tile__city';
    city.textContent = hub.city;

    const status = document.createElement('span');
    status.className = 'circuit-tile__status';
    status.textContent = hub.status;

    const note = document.createElement('span');
    note.className = 'circuit-tile__note';
    note.textContent = hub.note;

    btn.append(cue, code, city, status, note);
    li.appendChild(btn);
    grid.appendChild(li);
  });
}

function renderShowdowns(copy) {
  document.querySelectorAll('[data-scoreboard-link]').forEach((a) => {
    a.setAttribute('href', copy.showdowns.appUrl || SITE_CONFIG.scoreboardUrl);
  });

  const list = document.getElementById('showdowns-list');
  if (!list) return;
  list.innerHTML = '';

  const statusClasses = {
    'kl-weekly': 'status-pill--live',
    'mdn-launch': 'status-pill--next',
    'sea-open': 'status-pill--planned',
  };

  copy.showdowns.rows.forEach((row) => {
    const li = document.createElement('li');
    li.className = 'event-row';

    const main = document.createElement('div');
    main.className = 'event-row__main';

    const city = document.createElement('p');
    city.className = 'event-row__city';
    city.textContent = row.city;

    const session = document.createElement('p');
    session.className = 'event-row__session';
    session.textContent = row.session;

    main.append(city, session);

    const format = document.createElement('p');
    format.className = 'event-row__format';
    format.textContent = row.format;

    const statusWrap = document.createElement('div');
    statusWrap.className = 'event-row__status';
    const badge = document.createElement('span');
    badge.className = `status-pill ${statusClasses[row.id] || 'status-pill--planned'}`;
    badge.textContent = row.status;
    statusWrap.appendChild(badge);

    const actionWrap = document.createElement('div');
    actionWrap.className = 'event-row__action';
    const btn = document.createElement('button');
    btn.className = 'btn btn--secondary btn--sm';
    btn.type = 'button';
    btn.setAttribute('data-open-dialog', row.mode || 'player');
    btn.setAttribute('data-city', row.presetCity || 'Kuala Lumpur');
    if (row.presetPass) {
      btn.setAttribute('data-pass', row.presetPass);
    }
    btn.textContent = row.actionLabel;
    actionWrap.appendChild(btn);

    li.append(main, format, statusWrap, actionWrap);
    list.appendChild(li);
  });
}

function renderStayHighlights(copy) {
  const list = document.getElementById('stay-highlights');
  if (!list) return;
  list.innerHTML = '';

  copy.stay.highlights.forEach((item) => {
    const li = document.createElement('li');
    li.className = 'spec-trio__item';

    const h3 = document.createElement('h3');
    h3.className = 'spec-trio__title';
    h3.textContent = item.title;

    const p = document.createElement('p');
    p.className = 'spec-trio__body';
    p.textContent = item.body;

    li.append(h3, p);
    list.appendChild(li);
  });
}

function renderPackages(copy) {
  const pkg = copy.packages;
  if (!pkg) return;

  const grid = document.getElementById('packages-grid');
  if (grid) {
    grid.innerHTML = '';

    pkg.tiers.forEach((tier) => {
      const article = document.createElement('article');
      article.className = tier.featured ? 'pass-card pass-card--featured' : 'pass-card';

      const header = document.createElement('header');
      header.className = 'pass-card__header';

      const badge = document.createElement('span');
      badge.className = tier.featured
        ? 'status-pill status-pill--featured'
        : 'status-pill status-pill--live';
      badge.textContent = tier.badge;

      const title = document.createElement('h3');
      title.className = 'pass-card__title';
      title.textContent = tier.name;

      header.append(badge, title);

      const content = document.createElement('div');
      content.className = 'pass-card__content';

      const price = document.createElement('p');
      price.className = 'pass-price';

      const prefix = document.createElement('span');
      prefix.className = 'pass-price__prefix';
      prefix.textContent = tier.pricePrefix;

      const current = document.createElement('span');
      current.className = 'pass-price__current';
      current.textContent = tier.price;

      const regular = document.createElement('del');
      regular.className = 'pass-price__regular';
      const sr = document.createElement('span');
      sr.className = 'visually-hidden';
      sr.textContent = pkg.regularPriceSrPrefix;
      regular.append(sr, document.createTextNode(tier.regularPrice));

      const note = document.createElement('span');
      note.className = 'pass-price__note';
      note.textContent = tier.priceNote;

      price.append(prefix, current, regular, note);

      const summary = document.createElement('p');
      summary.className = 'pass-card__summary';
      summary.textContent = tier.summary;

      const ul = document.createElement('ul');
      ul.className = 'pass-card__features';
      tier.features.forEach((feat) => {
        const li = document.createElement('li');
        li.textContent = feat;
        ul.appendChild(li);
      });

      content.append(price, summary, ul);

      const footer = document.createElement('footer');
      footer.className = 'pass-card__footer';

      const btn = document.createElement('button');
      btn.className = tier.featured
        ? 'btn btn--primary pass-card__cta'
        : 'btn btn--secondary pass-card__cta';
      btn.type = 'button';
      btn.setAttribute('data-open-dialog', 'player');
      btn.setAttribute('data-city', 'Kuala Lumpur');
      btn.setAttribute('data-pass', tier.presetPass);
      btn.textContent = tier.ctaLabel;

      footer.appendChild(btn);
      article.append(header, content, footer);
      grid.appendChild(article);
    });
  }

  const perksList = document.getElementById('packages-perks');
  if (perksList) {
    perksList.innerHTML = '';

    pkg.perks.forEach((item) => {
      const li = document.createElement('li');
      li.className = 'spec-trio__item';

      const h3 = document.createElement('h3');
      h3.className = 'spec-trio__title';
      h3.textContent = item.title;

      if (item.regularPrice) {
        h3.appendChild(document.createTextNode(' '));
        const del = document.createElement('del');
        del.className = 'perk-regular';
        const sr = document.createElement('span');
        sr.className = 'visually-hidden';
        sr.textContent = pkg.regularPriceSrPrefix;
        del.append(sr, document.createTextNode(item.regularPrice));
        h3.appendChild(del);
      }

      const p = document.createElement('p');
      p.className = 'spec-trio__body';
      p.textContent = item.body;

      li.append(h3, p);
      perksList.appendChild(li);
    });
  }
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

  const playerPass = document.getElementById('player-pass');
  if (playerPass && Array.isArray(copy.modal.player.passOptions)) {
    const selectedPass = playerPass.value;
    playerPass.innerHTML = '';
    copy.modal.player.passOptions.forEach((optData) => {
      const opt = document.createElement('option');
      opt.value = optData.value;
      opt.textContent = optData.label;
      if (optData.value === selectedPass) opt.selected = true;
      playerPass.appendChild(opt);
    });
    if (playerPass.selectedIndex < 0 && playerPass.options.length > 0) {
      playerPass.selectedIndex = 0;
    }
  }

  const playerDuration = document.getElementById('player-duration');
  if (playerDuration && Array.isArray(copy.modal.player.durationOptions)) {
    const selectedDuration = playerDuration.value || '3D2N';
    playerDuration.innerHTML = '';
    copy.modal.player.durationOptions.forEach((optData) => {
      const opt = document.createElement('option');
      opt.value = optData.value;
      opt.textContent = optData.label;
      if (optData.value === selectedDuration) opt.selected = true;
      playerDuration.appendChild(opt);
    });
    if (playerDuration.selectedIndex < 0 && playerDuration.options.length > 0) {
      playerDuration.selectedIndex = 0;
    }
  }

  const playerDate = document.getElementById('player-date');
  if (playerDate) {
    const now = new Date();
    const yyyy = now.getFullYear();
    const mm = String(now.getMonth() + 1).padStart(2, '0');
    const dd = String(now.getDate()).padStart(2, '0');
    playerDate.min = `${yyyy}-${mm}-${dd}`;
  }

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

function updateDialogTitle(copy = COPY) {
  const titleEl = document.getElementById('dialog-title');
  if (!titleEl) return;
  titleEl.textContent = activeTab === 'partner' ? copy.modal.partner.title : copy.modal.player.title;
}

function hydrateContent() {
  const copy = COPY;

  document.documentElement.lang = 'en';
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

  renderNav(copy);
  renderPromises(copy);
  renderHubs(copy);
  renderShowdowns(copy);
  renderStayHighlights(copy);
  renderPackages(copy);
  renderModalCopy(copy);
  renderVideoButtonState();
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
    help.classList.remove('sheet-form__help--ok');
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

    const passSelect = document.getElementById('player-pass');
    const durationSelect = document.getElementById('player-duration');
    if (passSelect && mode === 'player') {
      const presetPass = trigger.getAttribute('data-pass') || 'KL Play Pass (From RM 690)';
      passSelect.value = presetPass;
      if (passSelect.selectedIndex < 0 && passSelect.options.length > 0) {
        passSelect.selectedIndex = 0;
      }
      if (durationSelect) {
        durationSelect.value = presetPass === 'Weekly Club Showdown'
          ? '1-Day Showdown / Custom'
          : '3D2N';
      }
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

  // Accessible segmented tab switching with arrow keys.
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
    link.textContent = COPY.modal[activeTab].submitLabel;
    container.appendChild(link);
  };

  const partnerCityInput = document.getElementById('partner-city');
  if (partnerCityInput) {
    partnerCityInput.addEventListener('input', () => {
      partnerCityInput.dataset.dirty = 'true';
    });
  }

  const playerDateInput = document.getElementById('player-date');
  if (playerDateInput) {
    playerDateInput.addEventListener('click', () => {
      if (typeof playerDateInput.showPicker === 'function') {
        try {
          playerDateInput.showPicker();
        } catch {
          // Fall back to native segment editing if picker cannot open.
        }
      }
    });
  }

  const formPlayer = document.getElementById('form-player');
  if (formPlayer) {
    formPlayer.addEventListener('submit', (event) => {
      event.preventDefault();
      const copy = COPY;
      const nameInput = document.getElementById('player-name');
      const passInput = document.getElementById('player-pass');
      const durationInput = document.getElementById('player-duration');
      const dateInput = document.getElementById('player-date');
      const cityInput = document.getElementById('player-city');
      const duprInput = document.getElementById('player-dupr');
      const help = document.getElementById('player-help');

      const name = nameInput.value.trim();
      if (!name) {
        nameInput.setAttribute('aria-invalid', 'true');
        help.classList.remove('sheet-form__help--ok');
        help.textContent = copy.modal.validationError;
        nameInput.focus();
        return;
      }

      nameInput.removeAttribute('aria-invalid');
      const selectedPass = passInput
        ? (passInput.options[passInput.selectedIndex]?.textContent || passInput.value)
        : '';
      const selectedDuration = durationInput
        ? (durationInput.options[durationInput.selectedIndex]?.textContent || durationInput.value)
        : '';
      const message = copy.modal.player.messageTemplate({
        name,
        pass: selectedPass,
        duration: selectedDuration,
        date: dateInput ? dateInput.value : '',
        city: cityInput.options[cityInput.selectedIndex]?.textContent || cityInput.value,
        dupr: duprInput.value.trim(),
      });
      const url = buildWhatsAppUrl(message);
      help.classList.add('sheet-form__help--ok');
      help.textContent = copy.modal.fallbackNotice;
      showFallbackLink('player-fallback', url);
      window.open(url, '_blank', 'noopener,noreferrer');
    });
  }

  const formPartner = document.getElementById('form-partner');
  if (formPartner) {
    formPartner.addEventListener('submit', (event) => {
      event.preventDefault();
      const copy = COPY;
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
        help.classList.remove('sheet-form__help--ok');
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
      help.classList.add('sheet-form__help--ok');
      help.textContent = copy.modal.fallbackNotice;
      showFallbackLink('partner-fallback', url);
      window.open(url, '_blank', 'noopener,noreferrer');
    });
  }
}

hydrateContent();
initHeroVideo();
initDialog();
