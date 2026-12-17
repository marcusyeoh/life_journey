/**
 * Life Journey Pickleball — KL Market Insights Dashboard
 * Self-contained analytics engine, interactive SVG visualizations, and Meet Explorer.
 */
(function (global) {
  'use strict';

  var DATA_URL = '/market_insights_data.json';
  var PAGE_SIZE = 30;

  var SKILL_ORDER = [
    'Open / All Levels / Unspecified',
    'Beginner (<2.5)',
    'Low Intermediate (2.5–2.99)',
    'Intermediate (3.0–3.49)',
    'Advanced (3.5+)'
  ];

  var SKILL_SHORT = {
    'Open / All Levels / Unspecified': 'Open / Unspec.',
    'Beginner (<2.5)': 'Beginner (<2.5)',
    'Low Intermediate (2.5–2.99)': 'Low Int. (2.5–2.99)',
    'Intermediate (3.0–3.49)': 'Interm. (3.0–3.49)',
    'Advanced (3.5+)': 'Advanced (3.5+)'
  };

  var FORMAT_ORDER = [
    'Social',
    'King Court',
    'DUPR-Rated',
    'Coaching / Drill'
  ];

  var SESSION_BANDS = [
    { key: '<20', label: '<20', match: function (v) { return v < 20; } },
    { key: '20-24', label: '20–24', match: function (v) { return v >= 20 && v < 25; } },
    { key: '25-29', label: '25–29', match: function (v) { return v >= 25 && v < 30; } },
    { key: '30-34', label: '30–34', match: function (v) { return v >= 30 && v < 35; } },
    { key: '35-39', label: '35–39', match: function (v) { return v >= 35 && v < 40; } },
    { key: '40+', label: '40+', match: function (v) { return v >= 40; } }
  ];

  var HOURLY_BANDS = [
    { key: '<8', label: '<8', match: function (v) { return v < 8; } },
    { key: '8-10', label: '8–10', match: function (v) { return v >= 8 && v < 10; } },
    { key: '10-12', label: '10–12', match: function (v) { return v >= 10 && v < 12; } },
    { key: '12-15', label: '12–15', match: function (v) { return v >= 12 && v < 15; } },
    { key: '15+', label: '15+', match: function (v) { return v >= 15; } }
  ];

  function round2(val) {
    if (val === null || val === undefined || !Number.isFinite(val)) return null;
    return Math.round((val + Number.EPSILON) * 100) / 100;
  }

  function linearPercentile(sortedVals, q) {
    var n = sortedVals.length;
    if (n === 0) return null;
    if (n === 1) return sortedVals[0];
    var pos = q * (n - 1);
    var lo = Math.floor(pos);
    var hi = Math.ceil(pos);
    if (lo === hi) return sortedVals[lo];
    var frac = pos - lo;
    return sortedVals[lo] * (1 - frac) + sortedVals[hi] * frac;
  }

  function computeNumericStats(totalCount, rawValues) {
    var vals = [];
    for (var i = 0; i < rawValues.length; i++) {
      var v = rawValues[i];
      if (typeof v === 'number' && Number.isFinite(v)) {
        vals.push(v);
      }
    }
    vals.sort(function (a, b) { return a - b; });
    var pricedCount = vals.length;
    if (pricedCount === 0) {
      return {
        count: totalCount,
        priced_count: 0,
        mean: null,
        median: null,
        p25: null,
        p75: null,
        min: null,
        max: null
      };
    }
    var sum = 0;
    for (var j = 0; j < pricedCount; j++) {
      sum += vals[j];
    }
    return {
      count: totalCount,
      priced_count: pricedCount,
      mean: round2(sum / pricedCount),
      median: round2(linearPercentile(vals, 0.5)),
      p25: round2(linearPercentile(vals, 0.25)),
      p75: round2(linearPercentile(vals, 0.75)),
      min: round2(vals[0]),
      max: round2(vals[pricedCount - 1])
    };
  }

  function escapeHtml(str) {
    if (str === null || str === undefined) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatMyr(val) {
    if (val === null || val === undefined || !Number.isFinite(val)) return '—';
    return 'RM ' + val.toFixed(2);
  }

  function formatNum(val, decimals) {
    if (val === null || val === undefined || !Number.isFinite(val)) return '—';
    return val.toFixed(decimals === undefined ? 2 : decimals);
  }

  function matchesWindow(meet, winKey) {
    if (winKey === 'primary') return meet.window_bucket === 'target_4day';
    if (winKey === 'benchmark') {
      return meet.window_bucket === 'benchmark_upcoming' || meet.window_bucket === 'benchmark_recent';
    }
    return true;
  }

  function filterMeets(meets, filters) {
    var win = filters.window || 'primary';
    var region = filters.region || 'all';
    var excludeCoaching = Boolean(filters.excludeCoaching);
    var format = filters.format || 'all';
    var skill = filters.skill || 'all';
    var search = (filters.search || '').trim().toLowerCase();

    return meets.filter(function (m) {
      if (!matchesWindow(m, win)) return false;
      if (region !== 'all' && m.region !== region) return false;
      if (excludeCoaching && m.is_coaching_or_drill) return false;
      if (format !== 'all' && m.primary_format !== format) return false;
      if (skill !== 'all' && m.skill_bucket !== skill) return false;
      if (search) {
        var hay = [
          m.title || '',
          m.venue || '',
          m.club || '',
          m.sub_area || '',
          m.dupr || '',
          m.code || ''
        ].join(' ').toLowerCase();
        if (hay.indexOf(search) === -1) return false;
      }
      return true;
    });
  }

  function skillRank(bucket) {
    var idx = SKILL_ORDER.indexOf(bucket);
    return idx === -1 ? 99 : idx;
  }

  function compareNullableNumbers(a, b, asc) {
    var aNull = a === null || a === undefined || !Number.isFinite(a);
    var bNull = b === null || b === undefined || !Number.isFinite(b);
    if (aNull && bNull) return 0;
    if (aNull) return 1;
    if (bNull) return -1;
    return asc ? a - b : b - a;
  }

  function sortMeets(meets, sortKey) {
    var copy = meets.slice();
    copy.sort(function (a, b) {
      if (sortKey === 'date_asc' || sortKey === 'date_desc') {
        var da = (a.date || '9999-99-99') + ' ' + String(a.start_hour_24 !== null && a.start_hour_24 !== undefined ? a.start_hour_24 : 99).padStart(5, '0');
        var db = (b.date || '9999-99-99') + ' ' + String(b.start_hour_24 !== null && b.start_hour_24 !== undefined ? b.start_hour_24 : 99).padStart(5, '0');
        var cmp = da < db ? -1 : (da > db ? 1 : 0);
        if (cmp !== 0) return sortKey === 'date_asc' ? cmp : -cmp;
        return (a.code || '').localeCompare(b.code || '');
      }
      if (sortKey === 'fee_asc') {
        var f1 = compareNullableNumbers(a.fee_myr, b.fee_myr, true);
        if (f1 !== 0) return f1;
      } else if (sortKey === 'fee_desc') {
        var f2 = compareNullableNumbers(a.fee_myr, b.fee_myr, false);
        if (f2 !== 0) return f2;
      } else if (sortKey === 'rate_asc') {
        var r1 = compareNullableNumbers(a.rate_per_hour_myr, b.rate_per_hour_myr, true);
        if (r1 !== 0) return r1;
      } else if (sortKey === 'rate_desc') {
        var r2 = compareNullableNumbers(a.rate_per_hour_myr, b.rate_per_hour_myr, false);
        if (r2 !== 0) return r2;
      } else if (sortKey === 'duration_asc') {
        var h1 = compareNullableNumbers(a.hours, b.hours, true);
        if (h1 !== 0) return h1;
      } else if (sortKey === 'duration_desc') {
        var h2 = compareNullableNumbers(a.hours, b.hours, false);
        if (h2 !== 0) return h2;
      } else if (sortKey === 'skill_asc' || sortKey === 'skill_desc') {
        var sCmp = skillRank(a.skill_bucket) - skillRank(b.skill_bucket);
        if (sCmp !== 0) return sortKey === 'skill_asc' ? sCmp : -sCmp;
      }
      return (a.date || '').localeCompare(b.date || '') || (a.code || '').localeCompare(b.code || '');
    });
    return copy;
  }

  function buildBands(meets, valueField, bands) {
    var counts = bands.map(function () { return 0; });
    var totalPriced = 0;
    for (var i = 0; i < meets.length; i++) {
      var val = meets[i][valueField];
      if (typeof val !== 'number' || !Number.isFinite(val)) continue;
      totalPriced += 1;
      for (var b = 0; b < bands.length; b++) {
        if (bands[b].match(val)) {
          counts[b] += 1;
          break;
        }
      }
    }
    return bands.map(function (band, idx) {
      return {
        key: band.key,
        label: band.label,
        count: counts[idx],
        share: totalPriced > 0 ? round2((counts[idx] / totalPriced) * 100) : 0
      };
    });
  }

  function buildSessionBands(meets) {
    return buildBands(meets, 'fee_myr', SESSION_BANDS);
  }

  function buildHourlyBands(meets) {
    return buildBands(meets, 'rate_per_hour_myr', HOURLY_BANDS);
  }

  function buildSkillBreakdown(meets) {
    var total = meets.length;
    return SKILL_ORDER.map(function (tier) {
      var subset = meets.filter(function (m) { return m.skill_bucket === tier; });
      var feeStats = computeNumericStats(subset.length, subset.map(function (m) { return m.fee_myr; }));
      var rateStats = computeNumericStats(subset.length, subset.map(function (m) { return m.rate_per_hour_myr; }));
      return {
        tier: tier,
        shortLabel: SKILL_SHORT[tier] || tier,
        count: subset.length,
        share: total > 0 ? round2((subset.length / total) * 100) : 0,
        medianFee: feeStats.median,
        medianRate: rateStats.median
      };
    });
  }

  function buildGeoTop(meets, field, limit) {
    var groups = {};
    for (var i = 0; i < meets.length; i++) {
      var rawName = (meets[i][field] || '').trim();
      if (!rawName) rawName = 'Unspecified';
      if (!groups[rawName]) groups[rawName] = [];
      groups[rawName].push(meets[i]);
    }
    var list = Object.keys(groups).map(function (name) {
      var subset = groups[name];
      var rateStats = computeNumericStats(subset.length, subset.map(function (m) { return m.rate_per_hour_myr; }));
      var feeStats = computeNumericStats(subset.length, subset.map(function (m) { return m.fee_myr; }));
      return {
        name: name,
        count: subset.length,
        medianFee: feeStats.median,
        medianRate: rateStats.median
      };
    });
    list.sort(function (a, b) {
      return b.count - a.count || a.name.localeCompare(b.name);
    });
    return list.slice(0, limit || 10);
  }

  // ---- Browser Dashboard Controller ----
  if (typeof document !== 'undefined') {
    var state = {
      data: null,
      filters: {
        window: 'primary',
        region: 'all',
        excludeCoaching: false,
        format: 'all',
        skill: 'all',
        search: ''
      },
      sort: 'date_asc',
      geoMode: 'sub_areas',
      page: 1,
      extraLimit: 0,
      filteredMeets: [],
      sortedMeets: []
    };

    var els = {};

    function cacheElements() {
      els.themeToggle = document.getElementById('theme-toggle');
      els.themeIcon = document.getElementById('theme-icon');
      els.windowBadgeText = document.getElementById('window-badge-text');
      els.freshnessMyt = document.getElementById('freshness-myt');
      els.coverageNote = document.getElementById('coverage-note');
      els.totalPoolCount = document.getElementById('total-pool-count');
      els.exportCsvBtn = document.getElementById('export-csv-btn');

      els.loadingSkeleton = document.getElementById('loading-skeleton');
      els.errorBanner = document.getElementById('error-banner');
      els.errorMessage = document.getElementById('error-message');
      els.retryFetchBtn = document.getElementById('retry-fetch-btn');
      els.dashboardContent = document.getElementById('dashboard-content');

      els.filteredCountPill = document.getElementById('filtered-count-pill');
      els.excludeCoaching = document.getElementById('filter-exclude-coaching');
      els.resetFiltersBtn = document.getElementById('reset-filters-btn');
      els.windowGroup = document.getElementById('filter-window-group');
      els.regionGroup = document.getElementById('filter-region-group');
      els.formatSelect = document.getElementById('filter-format');
      els.skillSelect = document.getElementById('filter-skill');

      els.kpiMeetsTotal = document.getElementById('kpi-meets-total');
      els.kpiMeetsSplit = document.getElementById('kpi-meets-split');
      els.kpiMeetsPriced = document.getElementById('kpi-meets-priced');
      els.kpiSessionMedian = document.getElementById('kpi-session-median');
      els.kpiSessionMean = document.getElementById('kpi-session-mean');
      els.kpiSessionIqr = document.getElementById('kpi-session-iqr');
      els.kpiHourlyMedian = document.getElementById('kpi-hourly-median');
      els.kpiHourlyMean = document.getElementById('kpi-hourly-mean');
      els.kpiHourlyIqr = document.getElementById('kpi-hourly-iqr');
      els.kpiDurationMedian = document.getElementById('kpi-duration-median');
      els.kpiPeakShare = document.getElementById('kpi-peak-share');
      els.kpiDuprShare = document.getElementById('kpi-dupr-share');

      els.calloutsGrid = document.getElementById('callouts-grid');

      els.chartSessionBadge = document.getElementById('chart-session-badge');
      els.chartHourlyBadge = document.getElementById('chart-hourly-badge');
      els.chartSessionBands = document.getElementById('chart-session-bands');
      els.chartHourlyBands = document.getElementById('chart-hourly-bands');
      els.chartSkillTiers = document.getElementById('chart-skill-tiers');
      els.geoRegionBars = document.getElementById('geo-region-bars');
      els.chartGeoConcentration = document.getElementById('chart-geo-concentration');
      els.chartDayFormat = document.getElementById('chart-day-format');

      els.meetSearch = document.getElementById('meet-search');
      els.meetSort = document.getElementById('meet-sort');
      els.explorerShowingText = document.getElementById('explorer-showing-text');
      els.meetTableBody = document.getElementById('meet-table-body');
      els.explorerEmpty = document.getElementById('explorer-empty');
      els.emptyResetBtn = document.getElementById('empty-reset-btn');
      els.explorerPagination = document.getElementById('explorer-pagination');
      els.paginationInfo = document.getElementById('pagination-info');
      els.prevPageBtn = document.getElementById('prev-page-btn');
      els.showMoreBtn = document.getElementById('show-more-btn');
      els.nextPageBtn = document.getElementById('next-page-btn');

      els.tooltip = document.getElementById('chart-tooltip');
    }

    function syncThemeIcon() {
      var isLight = document.documentElement.getAttribute('data-theme') === 'light';
      els.themeIcon.textContent = isLight ? 'dark_mode' : 'light_mode';
    }

    function initTheme() {
      syncThemeIcon();
      els.themeToggle.addEventListener('click', function () {
        var isLight = document.documentElement.getAttribute('data-theme') === 'light';
        if (isLight) {
          document.documentElement.removeAttribute('data-theme');
          localStorage.setItem('mi_theme', 'dark');
        } else {
          document.documentElement.setAttribute('data-theme', 'light');
          localStorage.setItem('mi_theme', 'light');
        }
        syncThemeIcon();
      });
    }

    function showTooltip(evt, title, lines) {
      if (!els.tooltip) return;
      var html = '<div class="mi-tooltip-title">' + escapeHtml(title) + '</div>';
      for (var i = 0; i < lines.length; i++) {
        html += '<div>' + escapeHtml(lines[i]) + '</div>';
      }
      els.tooltip.innerHTML = html;
      els.tooltip.classList.remove('is-hidden');
      els.tooltip.setAttribute('aria-hidden', 'false');
      positionTooltip(evt);
    }

    function positionTooltip(evt) {
      if (!els.tooltip || els.tooltip.classList.contains('is-hidden')) return;
      var clientX = evt.touches && evt.touches[0] ? evt.touches[0].clientX : evt.clientX;
      var clientY = evt.touches && evt.touches[0] ? evt.touches[0].clientY : evt.clientY;
      var pad = 14;
      var rect = els.tooltip.getBoundingClientRect();
      var left = clientX + pad;
      var top = clientY - rect.height - pad;
      if (left + rect.width > window.innerWidth - 10) {
        left = Math.max(10, clientX - rect.width - pad);
      }
      if (top < 10) {
        top = Math.min(window.innerHeight - rect.height - 10, clientY + pad);
      }
      els.tooltip.style.left = left + 'px';
      els.tooltip.style.top = top + 'px';
    }

    function hideTooltip() {
      if (!els.tooltip) return;
      els.tooltip.classList.add('is-hidden');
      els.tooltip.setAttribute('aria-hidden', 'true');
    }

    function attachChartTooltips(container) {
      var nodes = container.querySelectorAll('[data-tip-title]');
      nodes.forEach(function (node) {
        var title = node.getAttribute('data-tip-title') || '';
        var linesRaw = node.getAttribute('data-tip-lines') || '';
        var lines = linesRaw ? linesRaw.split('||') : [];
        node.addEventListener('mouseenter', function (e) { showTooltip(e, title, lines); });
        node.addEventListener('mousemove', positionTooltip);
        node.addEventListener('mouseleave', hideTooltip);
        node.addEventListener('click', function (e) {
          e.stopPropagation();
          showTooltip(e, title, lines);
        });
      });
    }

    function renderMeta(meta) {
      if (!meta) return;
      if (meta.primary_window && meta.primary_window.label) {
        els.windowBadgeText.textContent = meta.primary_window.label;
      }
      if (meta.generated_at_myt) {
        els.freshnessMyt.textContent = 'Updated: ' + meta.generated_at_myt;
      }
      if (meta.coverage_note) {
        els.coverageNote.textContent = meta.coverage_note;
      }
      if (meta.counts && typeof meta.counts.total_meets === 'number') {
        els.totalPoolCount.textContent = meta.counts.total_meets.toLocaleString() + ' meets';
      }
    }

    function renderKpis(meets) {
      var total = meets.length;
      var klCount = 0;
      var selCount = 0;
      var peakCount = 0;
      var peakKnown = 0;
      var duprCount = 0;

      for (var i = 0; i < meets.length; i++) {
        var m = meets[i];
        if (m.region === 'KL City') klCount++;
        else if (m.region === 'Selangor / Klang Valley') selCount++;
        if (m.peak_window === 'Peak' || m.peak_window === 'Off-Peak') {
          peakKnown++;
          if (m.peak_window === 'Peak') peakCount++;
        }
        if (m.skill_bucket !== 'Open / All Levels / Unspecified' || (m.dupr && m.dupr.trim() !== '') || m.primary_format === 'DUPR-Rated') {
          duprCount++;
        }
      }

      var feeStats = computeNumericStats(total, meets.map(function (m) { return m.fee_myr; }));
      var rateStats = computeNumericStats(total, meets.map(function (m) { return m.rate_per_hour_myr; }));
      var durStats = computeNumericStats(total, meets.map(function (m) { return m.hours; }));

      els.filteredCountPill.textContent = total.toLocaleString() + (total === 1 ? ' meet' : ' meets');
      els.kpiMeetsTotal.textContent = total.toLocaleString();
      els.kpiMeetsSplit.textContent = 'KL City: ' + klCount.toLocaleString() + ' • Selangor: ' + selCount.toLocaleString();
      els.kpiMeetsPriced.textContent = feeStats.priced_count.toLocaleString() + ' priced (' +
        (total > 0 ? Math.round((feeStats.priced_count / total) * 100) : 0) + '%)';

      els.kpiSessionMedian.textContent = feeStats.median !== null ? 'RM ' + formatNum(feeStats.median, 2) : '—';
      els.kpiSessionMean.textContent = feeStats.mean !== null ? 'Mean: RM ' + formatNum(feeStats.mean, 2) : 'Mean: —';
      els.kpiSessionIqr.textContent = feeStats.p25 !== null
        ? 'IQR: RM ' + formatNum(feeStats.p25, 0) + '–' + formatNum(feeStats.p75, 0) + ' • Range: ' + formatNum(feeStats.min, 0) + '–' + formatNum(feeStats.max, 0)
        : 'No priced sessions';

      els.kpiHourlyMedian.textContent = rateStats.median !== null ? 'RM ' + formatNum(rateStats.median, 2) + '/hr' : '—';
      els.kpiHourlyMean.textContent = rateStats.mean !== null ? 'Mean: RM ' + formatNum(rateStats.mean, 2) + '/hr' : 'Mean: —';
      els.kpiHourlyIqr.textContent = rateStats.p25 !== null
        ? 'IQR: RM ' + formatNum(rateStats.p25, 2) + '–' + formatNum(rateStats.p75, 2) + ' • Range: ' + formatNum(rateStats.min, 2) + '–' + formatNum(rateStats.max, 2)
        : 'No hourly rate data';

      els.kpiDurationMedian.textContent = durStats.median !== null ? formatNum(durStats.median, 1) + ' hrs' : '—';
      var peakPct = peakKnown > 0 ? Math.round((peakCount / peakKnown) * 100) + '%' : '—';
      var duprPct = total > 0 ? Math.round((duprCount / total) * 100) + '%' : '—';
      els.kpiPeakShare.textContent = 'Peak (>6pm / Wkend): ' + peakPct + ' (' + peakCount + '/' + peakKnown + ')';
      els.kpiDuprShare.textContent = 'DUPR / Skill-tagged: ' + duprPct + ' (' + duprCount + ' meets)';
    }

    function renderCallouts(meets) {
      if (meets.length === 0) {
        els.calloutsGrid.innerHTML = '<div class="mi-card mi-callout-card" style="grid-column: 1 / -1;"><div class="mi-callout-desc">Adjust filters to view live market &amp; pricing signals.</div></div>';
        return;
      }

      // 1. KL City vs Selangor Rate Spread
      var klMeets = meets.filter(function (m) { return m.region === 'KL City'; });
      var selMeets = meets.filter(function (m) { return m.region === 'Selangor / Klang Valley'; });
      var klRate = computeNumericStats(klMeets.length, klMeets.map(function (m) { return m.rate_per_hour_myr; }));
      var selRate = computeNumericStats(selMeets.length, selMeets.map(function (m) { return m.rate_per_hour_myr; }));
      var klFee = computeNumericStats(klMeets.length, klMeets.map(function (m) { return m.fee_myr; }));
      var selFee = computeNumericStats(selMeets.length, selMeets.map(function (m) { return m.fee_myr; }));

      var geoMetric = 'Single Region';
      var geoDesc = 'Switch Region to "All Greater KL" to compare KL City vs Selangor pricing.';
      var geoTag = 'Region Spread';
      if (klRate.median !== null && selRate.median !== null) {
        var diffHr = round2(klRate.median - selRate.median);
        var pctHr = selRate.median > 0 ? Math.round((diffHr / selRate.median) * 100) : 0;
        geoMetric = (diffHr >= 0 ? '+' : '') + 'RM ' + formatNum(diffHr, 2) + '/hr';
        geoDesc = 'KL City median RM ' + formatNum(klRate.median, 2) + '/hr (RM ' + formatNum(klFee.median, 0) + '/sess) vs Selangor RM ' +
          formatNum(selRate.median, 2) + '/hr (RM ' + formatNum(selFee.median, 0) + '/sess) — ' +
          (diffHr >= 0 ? '+' : '') + pctHr + '% hourly spread.';
      } else if (klRate.median !== null) {
        geoMetric = 'RM ' + formatNum(klRate.median, 2) + '/hr';
        geoDesc = 'KL City slice (' + klMeets.length + ' meets), median session RM ' + formatNum(klFee.median, 2) + '.';
      } else if (selRate.median !== null) {
        geoMetric = 'RM ' + formatNum(selRate.median, 2) + '/hr';
        geoDesc = 'Selangor slice (' + selMeets.length + ' meets), median session RM ' + formatNum(selFee.median, 2) + '.';
      }

      // 2. Peak vs Off-Peak Delta
      var peakMeets = meets.filter(function (m) { return m.peak_window === 'Peak'; });
      var offMeets = meets.filter(function (m) { return m.peak_window === 'Off-Peak'; });
      var peakRate = computeNumericStats(peakMeets.length, peakMeets.map(function (m) { return m.rate_per_hour_myr; }));
      var offRate = computeNumericStats(offMeets.length, offMeets.map(function (m) { return m.rate_per_hour_myr; }));
      var peakMetric = '—';
      var peakDesc = 'Insufficient peak vs off-peak records in current slice.';
      if (peakRate.median !== null && offRate.median !== null) {
        var pDiff = round2(peakRate.median - offRate.median);
        var pPct = offRate.median > 0 ? Math.round((pDiff / offRate.median) * 100) : 0;
        peakMetric = (pDiff >= 0 ? '+' : '') + 'RM ' + formatNum(pDiff, 2) + '/hr';
        peakDesc = 'Peak (>6pm / Wkend) median RM ' + formatNum(peakRate.median, 2) + '/hr (' + peakMeets.length + ' meets) vs Off-Peak RM ' +
          formatNum(offRate.median, 2) + '/hr (' + offMeets.length + ' meets), a ' + (pPct >= 0 ? '+' : '') + pPct + '% premium.';
      } else if (peakRate.median !== null) {
        peakMetric = 'RM ' + formatNum(peakRate.median, 2) + '/hr';
        peakDesc = peakMeets.length + ' Peak meets in slice.';
      } else if (offRate.median !== null) {
        peakMetric = 'RM ' + formatNum(offRate.median, 2) + '/hr';
        peakDesc = offMeets.length + ' Off-Peak meets in slice.';
      }

      // 3. Core Price Sweet Spot
      var sBands = buildSessionBands(meets);
      var hBands = buildHourlyBands(meets);
      var topSBand = sBands.slice().sort(function (a, b) { return b.count - a.count; })[0];
      var topHBand = hBands.slice().sort(function (a, b) { return b.count - a.count; })[0];
      var sweetMetric = topSBand && topSBand.count > 0 ? 'RM ' + topSBand.label : '—';
      var sweetDesc = topSBand && topSBand.count > 0
        ? topSBand.share + '% of priced sessions fall in RM ' + topSBand.label + '/session; modal hourly band is RM ' + topHBand.label + '/hr (' + topHBand.share + '%).'
        : 'No priced sessions in current filter.';

      // 4. DUPR / Skill Supply Gap
      var skillStats = buildSkillBreakdown(meets);
      var openRow = skillStats[0];
      var gradedRows = skillStats.slice(1).filter(function (r) { return r.count > 0; });
      var advRow = skillStats[4];
      var ratedPct = round2(100 - (openRow ? openRow.share : 100));
      var gapMetric = (openRow ? openRow.share : 0) + '% Open';
      var gapDesc = 'Only ' + formatNum(ratedPct, 1) + '% of meets specify a DUPR tier. Advanced (3.5+) holds just ' +
        (advRow ? advRow.count : 0) + ' meets (' + (advRow ? advRow.share : 0) + '%)' +
        (gradedRows.length > 0 && advRow && advRow.medianRate !== null ? ' at RM ' + formatNum(advRow.medianRate, 2) + '/hr median.' : '.');

      var cards = [
        { tag: geoTag, cls: 'mi-tag-gold', metric: geoMetric, desc: geoDesc },
        { tag: 'Peak Premium', cls: 'mi-tag-cyan', metric: peakMetric, desc: peakDesc },
        { tag: 'Price Sweet Spot', cls: 'mi-tag-green', metric: sweetMetric, desc: sweetDesc },
        { tag: 'DUPR Supply Gap', cls: 'mi-tag-red', metric: gapMetric, desc: gapDesc }
      ];

      els.calloutsGrid.innerHTML = cards.map(function (c) {
        return '<article class="mi-card mi-callout-card">' +
          '<div class="mi-callout-top"><span class="mi-callout-tag ' + c.cls + '">' + escapeHtml(c.tag) + '</span></div>' +
          '<div class="mi-callout-metric">' + escapeHtml(c.metric) + '</div>' +
          '<p class="mi-callout-desc">' + escapeHtml(c.desc) + '</p>' +
          '</article>';
      }).join('');
    }

    function renderVerticalBarChart(container, items, opts) {
      var total = items.reduce(function (acc, it) { return acc + it.count; }, 0);
      if (total === 0) {
        container.innerHTML = '<div class="mi-chart-empty">No priced records in this slice</div>';
        return;
      }

      var width = 520;
      var height = 225;
      var padL = 36;
      var padR = 16;
      var padT = 24;
      var padB = 38;
      var innerW = width - padL - padR;
      var innerH = height - padT - padB;
      var maxVal = Math.max.apply(null, items.map(function (it) { return it.count; })) || 1;
      var step = innerW / items.length;
      var barW = Math.min(48, step * 0.62);

      var svg = '<svg class="mi-svg" viewBox="0 0 ' + width + ' ' + height + '" role="img" aria-label="' + escapeHtml(opts.ariaLabel) + '">';
      // Horizontal grid lines
      for (var g = 0; g <= 4; g++) {
        var gy = padT + innerH - (innerH * g / 4);
        var tickVal = Math.round((maxVal * g) / 4);
        svg += '<line class="mi-svg-grid" x1="' + padL + '" y1="' + gy.toFixed(1) + '" x2="' + (width - padR) + '" y2="' + gy.toFixed(1) + '"/>';
        svg += '<text class="mi-svg-label" x="' + (padL - 6) + '" y="' + (gy + 4).toFixed(1) + '" text-anchor="end">' + tickVal + '</text>';
      }

      var maxCount = maxVal;
      for (var i = 0; i < items.length; i++) {
        var it = items[i];
        var barH = (it.count / maxVal) * innerH;
        var x = padL + i * step + (step - barW) / 2;
        var y = padT + innerH - barH;
        var isPeak = it.count === maxCount && it.count > 0;
        var fill = isPeak ? (opts.highlightColor || '#FFD60A') : (opts.barColor || 'rgba(100, 210, 255, 0.78)');
        var tipTitle = opts.prefix + it.label + opts.suffix;
        var tipLines = [
          'Meets: ' + it.count + ' (' + it.share + '%)',
          isPeak ? 'Modal band in active slice' : 'Share of priced meets'
        ].join('||');

        svg += '<g class="mi-svg-bar" data-tip-title="' + escapeHtml(tipTitle) + '" data-tip-lines="' + escapeHtml(tipLines) + '">';
        svg += '<rect x="' + x.toFixed(1) + '" y="' + y.toFixed(1) + '" width="' + barW.toFixed(1) + '" height="' + Math.max(barH, 2).toFixed(1) + '" rx="6" fill="' + fill + '"/>';
        if (it.count > 0) {
          svg += '<text class="mi-svg-value" x="' + (x + barW / 2).toFixed(1) + '" y="' + (y - 6).toFixed(1) + '" text-anchor="middle">' + it.count + '</text>';
        }
        svg += '<text class="mi-svg-label" x="' + (x + barW / 2).toFixed(1) + '" y="' + (height - 14) + '" text-anchor="middle">' + escapeHtml(it.label) + '</text>';
        svg += '</g>';
      }
      svg += '</svg>';
      container.innerHTML = svg;
      attachChartTooltips(container);
    }

    function renderSkillChart(meets) {
      var rows = buildSkillBreakdown(meets);
      if (meets.length === 0) {
        els.chartSkillTiers.innerHTML = '<div class="mi-chart-empty">No meets match current filter</div>';
        return;
      }

      var width = 920;
      var rowH = 44;
      var padT = 12;
      var padB = 18;
      var labelW = 165;
      var rightInfoW = 240;
      var barMaxW = width - labelW - rightInfoW - 24;
      var height = padT + padB + rows.length * rowH;
      var maxCount = Math.max.apply(null, rows.map(function (r) { return r.count; })) || 1;

      var colors = ['#64D2FF', '#32D74B', '#FFD60A', '#FF9F0A', '#FF453A'];
      var svg = '<svg class="mi-svg" viewBox="0 0 ' + width + ' ' + height + '" role="img" aria-label="DUPR skill tier distribution">';

      for (var i = 0; i < rows.length; i++) {
        var r = rows[i];
        var y = padT + i * rowH;
        var barW = r.count > 0 ? Math.max((r.count / maxCount) * barMaxW, 6) : 0;
        var tipLines = [
          'Meets: ' + r.count + ' (' + r.share + '%)',
          'Median Session: ' + (r.medianFee !== null ? 'RM ' + formatNum(r.medianFee, 2) : '—'),
          'Median Hourly: ' + (r.medianRate !== null ? 'RM ' + formatNum(r.medianRate, 2) + '/hr' : '—')
        ].join('||');

        svg += '<g class="mi-svg-bar" data-tip-title="' + escapeHtml(r.tier) + '" data-tip-lines="' + escapeHtml(tipLines) + '">';
        svg += '<text class="mi-svg-label" x="' + (labelW - 10) + '" y="' + (y + 23) + '" text-anchor="end">' + escapeHtml(r.shortLabel) + '</text>';
        svg += '<rect x="' + labelW + '" y="' + (y + 9) + '" width="' + barMaxW + '" height="20" rx="10" fill="rgba(255,255,255,0.06)"/>';
        if (barW > 0) {
          svg += '<rect x="' + labelW + '" y="' + (y + 9) + '" width="' + barW.toFixed(1) + '" height="20" rx="10" fill="' + colors[i % colors.length] + '"/>';
        }
        var statText = r.count + ' (' + r.share + '%) • ' +
          (r.medianFee !== null ? 'RM ' + formatNum(r.medianFee, 0) : '—') + ' | ' +
          (r.medianRate !== null ? 'RM ' + formatNum(r.medianRate, 2) + '/hr' : '—');
        svg += '<text class="mi-svg-value" x="' + (labelW + barMaxW + 12) + '" y="' + (y + 23) + '">' + escapeHtml(statText) + '</text>';
        svg += '</g>';
      }
      svg += '</svg>';
      els.chartSkillTiers.innerHTML = svg;
      attachChartTooltips(els.chartSkillTiers);
    }

    function renderGeoConcentration(meets) {
      var klMeets = meets.filter(function (m) { return m.region === 'KL City'; });
      var selMeets = meets.filter(function (m) { return m.region === 'Selangor / Klang Valley'; });
      var total = meets.length || 1;
      var klRate = computeNumericStats(klMeets.length, klMeets.map(function (m) { return m.rate_per_hour_myr; }));
      var selRate = computeNumericStats(selMeets.length, selMeets.map(function (m) { return m.rate_per_hour_myr; }));

      els.geoRegionBars.innerHTML = [
        {
          label: 'KL City',
          count: klMeets.length,
          pct: Math.round((klMeets.length / total) * 100),
          rate: klRate.median,
          color: '#FFD60A'
        },
        {
          label: 'Selangor / Klang Valley',
          count: selMeets.length,
          pct: Math.round((selMeets.length / total) * 100),
          rate: selRate.median,
          color: '#32D74B'
        }
      ].map(function (r) {
        return '<div class="mi-geo-bar-row">' +
          '<span class="mi-geo-label">' + escapeHtml(r.label) + '</span>' +
          '<div class="mi-geo-track"><div class="mi-geo-fill" style="width:' + r.pct + '%;background:' + r.color + ';"></div></div>' +
          '<span class="mi-geo-stat">' + r.count + ' (' + r.pct + '%) • ' + (r.rate !== null ? 'RM ' + formatNum(r.rate, 2) + '/hr' : '—') + '</span>' +
          '</div>';
      }).join('');

      var field = state.geoMode === 'venues' ? 'venue' : 'sub_area';
      var topItems = buildGeoTop(meets, field, 8);
      if (topItems.length === 0) {
        els.chartGeoConcentration.innerHTML = '<div class="mi-chart-empty">No location records in this slice</div>';
        return;
      }

      var width = 520;
      var rowH = 34;
      var padT = 8;
      var labelW = 148;
      var valW = 128;
      var barMaxW = width - labelW - valW - 14;
      var height = padT + topItems.length * rowH + 6;
      var maxCount = Math.max.apply(null, topItems.map(function (it) { return it.count; })) || 1;

      var svg = '<svg class="mi-svg" viewBox="0 0 ' + width + ' ' + height + '" role="img" aria-label="Top locations">';
      for (var i = 0; i < topItems.length; i++) {
        var it = topItems[i];
        var y = padT + i * rowH;
        var barW = Math.max((it.count / maxCount) * barMaxW, 4);
        var dispName = it.name.length > 21 ? it.name.slice(0, 20) + '…' : it.name;
        var tipLines = [
          'Meets: ' + it.count,
          'Median Fee: ' + (it.medianFee !== null ? 'RM ' + formatNum(it.medianFee, 2) : '—'),
          'Median Hourly: ' + (it.medianRate !== null ? 'RM ' + formatNum(it.medianRate, 2) + '/hr' : '—')
        ].join('||');

        svg += '<g class="mi-svg-bar" data-tip-title="' + escapeHtml(it.name) + '" data-tip-lines="' + escapeHtml(tipLines) + '">';
        svg += '<text class="mi-svg-label" x="' + (labelW - 8) + '" y="' + (y + 18) + '" text-anchor="end">' + escapeHtml(dispName) + '</text>';
        svg += '<rect x="' + labelW + '" y="' + (y + 6) + '" width="' + barMaxW + '" height="16" rx="8" fill="rgba(255,255,255,0.06)"/>';
        svg += '<rect x="' + labelW + '" y="' + (y + 6) + '" width="' + barW.toFixed(1) + '" height="16" rx="8" fill="' + (i === 0 ? '#FFD60A' : '#5E5CE6') + '"/>';
        var rightStr = it.count + ' • ' + (it.medianRate !== null ? 'RM ' + formatNum(it.medianRate, 2) + '/hr' : '—');
        svg += '<text class="mi-svg-value" x="' + (labelW + barMaxW + 8) + '" y="' + (y + 18) + '">' + escapeHtml(rightStr) + '</text>';
        svg += '</g>';
      }
      svg += '</svg>';
      els.chartGeoConcentration.innerHTML = svg;
      attachChartTooltips(els.chartGeoConcentration);
    }

    function renderDayFormatChart(meets) {
      if (meets.length === 0) {
        els.chartDayFormat.innerHTML = '<div class="mi-chart-empty">No meets in this slice</div>';
        return;
      }

      var dayGroups = ['Weekday', 'Weekend'].map(function (dt) {
        var sub = meets.filter(function (m) { return m.day_type === dt; });
        var fee = computeNumericStats(sub.length, sub.map(function (m) { return m.fee_myr; }));
        var rate = computeNumericStats(sub.length, sub.map(function (m) { return m.rate_per_hour_myr; }));
        return { label: dt, count: sub.length, medianFee: fee.median, medianRate: rate.median };
      });

      var fmtGroups = FORMAT_ORDER.map(function (fmt) {
        var sub = meets.filter(function (m) { return m.primary_format === fmt; });
        var fee = computeNumericStats(sub.length, sub.map(function (m) { return m.fee_myr; }));
        var rate = computeNumericStats(sub.length, sub.map(function (m) { return m.rate_per_hour_myr; }));
        return {
          label: fmt,
          count: sub.length,
          share: Math.round((sub.length / meets.length) * 100),
          medianFee: fee.median,
          medianRate: rate.median
        };
      });

      var width = 520;
      var height = 270;
      var labelW = 128;
      var valW = 152;
      var barMaxW = width - labelW - valW - 14;
      var maxDay = Math.max(dayGroups[0].count, dayGroups[1].count, 1);
      var maxFmt = Math.max.apply(null, fmtGroups.map(function (f) { return f.count; })) || 1;

      var svg = '<svg class="mi-svg" viewBox="0 0 ' + width + ' ' + height + '" role="img" aria-label="Weekday vs Weekend and Format Mix">';
      svg += '<text class="mi-svg-label" x="4" y="16" style="font-weight:800;fill:#FFD60A;">DAY TYPE SPLIT</text>';

      for (var d = 0; d < dayGroups.length; d++) {
        var dg = dayGroups[d];
        var y = 26 + d * 34;
        var w = dg.count > 0 ? Math.max((dg.count / maxDay) * barMaxW, 4) : 0;
        var dTip = [
          'Meets: ' + dg.count + ' (' + Math.round((dg.count / meets.length) * 100) + '%)',
          'Median Fee: ' + (dg.medianFee !== null ? 'RM ' + formatNum(dg.medianFee, 2) : '—'),
          'Median Hourly: ' + (dg.medianRate !== null ? 'RM ' + formatNum(dg.medianRate, 2) + '/hr' : '—')
        ].join('||');
        svg += '<g class="mi-svg-bar" data-tip-title="' + escapeHtml(dg.label + ' Sessions') + '" data-tip-lines="' + escapeHtml(dTip) + '">';
        svg += '<text class="mi-svg-label" x="' + (labelW - 8) + '" y="' + (y + 16) + '" text-anchor="end">' + escapeHtml(dg.label) + '</text>';
        svg += '<rect x="' + labelW + '" y="' + (y + 4) + '" width="' + barMaxW + '" height="16" rx="8" fill="rgba(255,255,255,0.06)"/>';
        if (w > 0) {
          svg += '<rect x="' + labelW + '" y="' + (y + 4) + '" width="' + w.toFixed(1) + '" height="16" rx="8" fill="' + (d === 0 ? '#64D2FF' : '#FFD60A') + '"/>';
        }
        var dRight = dg.count + ' • ' + (dg.medianRate !== null ? 'RM ' + formatNum(dg.medianRate, 2) + '/hr' : '—');
        svg += '<text class="mi-svg-value" x="' + (labelW + barMaxW + 8) + '" y="' + (y + 16) + '">' + escapeHtml(dRight) + '</text>';
        svg += '</g>';
      }

      svg += '<line class="mi-svg-grid" x1="0" y1="102" x2="' + width + '" y2="102"/>';
      svg += '<text class="mi-svg-label" x="4" y="122" style="font-weight:800;fill:#32D74B;">FORMAT MIX</text>';

      var fmtColors = ['#32D74B', '#FFD60A', '#64D2FF', '#FF453A'];
      for (var f = 0; f < fmtGroups.length; f++) {
        var fg = fmtGroups[f];
        var fy = 132 + f * 33;
        var fw = fg.count > 0 ? Math.max((fg.count / maxFmt) * barMaxW, 4) : 0;
        var fTip = [
          'Meets: ' + fg.count + ' (' + fg.share + '%)',
          'Median Fee: ' + (fg.medianFee !== null ? 'RM ' + formatNum(fg.medianFee, 2) : '—'),
          'Median Hourly: ' + (fg.medianRate !== null ? 'RM ' + formatNum(fg.medianRate, 2) + '/hr' : '—')
        ].join('||');
        svg += '<g class="mi-svg-bar" data-tip-title="' + escapeHtml(fg.label) + '" data-tip-lines="' + escapeHtml(fTip) + '">';
        svg += '<text class="mi-svg-label" x="' + (labelW - 8) + '" y="' + (fy + 16) + '" text-anchor="end">' + escapeHtml(fg.label) + '</text>';
        svg += '<rect x="' + labelW + '" y="' + (fy + 4) + '" width="' + barMaxW + '" height="16" rx="8" fill="rgba(255,255,255,0.06)"/>';
        if (fw > 0) {
          svg += '<rect x="' + labelW + '" y="' + (fy + 4) + '" width="' + fw.toFixed(1) + '" height="16" rx="8" fill="' + fmtColors[f] + '"/>';
        }
        var fRight = fg.count + ' (' + fg.share + '%) • ' + (fg.medianRate !== null ? 'RM ' + formatNum(fg.medianRate, 2) + '/hr' : '—');
        svg += '<text class="mi-svg-value" x="' + (labelW + barMaxW + 8) + '" y="' + (fy + 16) + '">' + escapeHtml(fRight) + '</text>';
        svg += '</g>';
      }

      svg += '</svg>';
      els.chartDayFormat.innerHTML = svg;
      attachChartTooltips(els.chartDayFormat);
    }

    function renderCharts(meets) {
      var sessionBands = buildSessionBands(meets);
      var hourlyBands = buildHourlyBands(meets);
      var pricedSession = sessionBands.reduce(function (acc, b) { return acc + b.count; }, 0);
      var pricedHourly = hourlyBands.reduce(function (acc, b) { return acc + b.count; }, 0);

      els.chartSessionBadge.textContent = pricedSession + ' priced';
      els.chartHourlyBadge.textContent = pricedHourly + ' priced';

      renderVerticalBarChart(els.chartSessionBands, sessionBands, {
        ariaLabel: 'MYR per session price bands',
        prefix: 'Session Fee: RM ',
        suffix: '',
        highlightColor: '#FFD60A',
        barColor: 'rgba(100, 210, 255, 0.78)'
      });

      renderVerticalBarChart(els.chartHourlyBands, hourlyBands, {
        ariaLabel: 'MYR per hour rate bands',
        prefix: 'Hourly Rate: RM ',
        suffix: '/hr',
        highlightColor: '#32D74B',
        barColor: 'rgba(94, 92, 230, 0.82)'
      });

      renderSkillChart(meets);
      renderGeoConcentration(meets);
      renderDayFormatChart(meets);
    }

    function renderExplorer() {
      var list = state.sortedMeets;
      var total = list.length;

      if (total === 0) {
        els.meetTableBody.innerHTML = '';
        els.explorerEmpty.classList.remove('is-hidden');
        els.explorerPagination.classList.add('is-hidden');
        els.explorerShowingText.textContent = 'Showing 0 of 0 meets';
        return;
      }

      els.explorerEmpty.classList.add('is-hidden');
      els.explorerPagination.classList.remove('is-hidden');

      var effectiveSize = PAGE_SIZE + state.extraLimit;
      var totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
      if (state.page > totalPages) state.page = totalPages;

      var startIdx = (state.page - 1) * PAGE_SIZE;
      var endIdx = Math.min(total, startIdx + effectiveSize);
      var slice = list.slice(startIdx, endIdx);

      els.explorerShowingText.textContent = 'Showing ' + (startIdx + 1) + '–' + endIdx + ' of ' + total.toLocaleString() + ' meets';
      els.paginationInfo.textContent = 'Page ' + state.page + ' of ' + totalPages;
      els.prevPageBtn.disabled = state.page <= 1;
      els.nextPageBtn.disabled = endIdx >= total;
      els.showMoreBtn.disabled = endIdx >= total;

      var rowsHtml = slice.map(function (m) {
        var reclubUrl = 'https://reclub.co/m/' + encodeURIComponent(m.code || '');
        var fmtClass = m.is_coaching_or_drill ? 'mi-pill mi-pill-coach'
          : (m.primary_format === 'DUPR-Rated' ? 'mi-pill mi-pill-gold'
            : (m.primary_format === 'King Court' ? 'mi-pill mi-pill-green' : 'mi-pill'));
        var skillLabel = m.dupr ? ('DUPR ' + m.dupr) : (SKILL_SHORT[m.skill_bucket] || m.skill_bucket || 'Open');
        var durStr = m.hours !== null && m.hours !== undefined ? formatNum(m.hours, 1) + 'h' : '—';
        var feeStr = formatMyr(m.fee_myr);
        var rateStr = m.rate_per_hour_myr !== null && m.rate_per_hour_myr !== undefined
          ? 'RM ' + formatNum(m.rate_per_hour_myr, 2) + '/hr'
          : '—';

        return '<tr>' +
          '<td>' +
            '<div class="mi-cell-main">' + escapeHtml(m.date || '—') + '</div>' +
            '<div class="mi-cell-sub">' + escapeHtml(m.time || '') + (m.peak_window && m.peak_window !== 'Unknown' ? ' • ' + escapeHtml(m.peak_window) : '') + '</div>' +
          '</td>' +
          '<td>' +
            '<div class="mi-cell-main">' + escapeHtml(m.title || 'Untitled Meet') + '</div>' +
            '<div class="mi-cell-sub">' + escapeHtml(m.club || '—') + '</div>' +
          '</td>' +
          '<td>' +
            '<div class="mi-cell-main">' + escapeHtml(m.sub_area || '—') + '</div>' +
            '<div class="mi-cell-sub">' + escapeHtml(m.venue || '—') + ' (' + escapeHtml(m.region || '') + ')</div>' +
          '</td>' +
          '<td><span class="' + fmtClass + '">' + escapeHtml(m.primary_format || 'Social') + '</span></td>' +
          '<td>' +
            '<div class="mi-cell-main">' + escapeHtml(skillLabel) + '</div>' +
            '<div class="mi-cell-sub">' + escapeHtml(m.skill_bucket || '') + '</div>' +
          '</td>' +
          '<td class="mi-num">' + escapeHtml(durStr) + '</td>' +
          '<td class="mi-num"><strong>' + escapeHtml(feeStr) + '</strong></td>' +
          '<td class="mi-num">' + escapeHtml(rateStr) + '</td>' +
          '<td class="mi-center">' +
            '<a class="mi-reclub-link" href="' + escapeHtml(reclubUrl) + '" target="_blank" rel="noopener noreferrer">' +
              '<span>Open</span><span class="material-symbols-outlined">open_in_new</span>' +
            '</a>' +
          '</td>' +
        '</tr>';
      }).join('');

      els.meetTableBody.innerHTML = rowsHtml;
    }

    function updateHeaderSortIndicators() {
      var colMap = {
        date: state.sort === 'date_asc' || state.sort === 'date_desc',
        skill: state.sort === 'skill_asc' || state.sort === 'skill_desc',
        duration: state.sort === 'duration_asc' || state.sort === 'duration_desc',
        fee: state.sort === 'fee_asc' || state.sort === 'fee_desc',
        rate: state.sort === 'rate_asc' || state.sort === 'rate_desc'
      };
      document.querySelectorAll('.mi-th-btn').forEach(function (btn) {
        var col = btn.getAttribute('data-sort-col');
        var active = Boolean(colMap[col]);
        btn.classList.toggle('is-sorted', active);
        var arrow = btn.querySelector('.mi-sort-arrow');
        if (arrow) {
          if (!active) arrow.textContent = 'unfold_more';
          else arrow.textContent = state.sort.endsWith('_asc') ? 'arrow_upward' : 'arrow_downward';
        }
      });
    }

    function applyStateAndRender() {
      if (!state.data || !Array.isArray(state.data.meets)) return;
      state.filteredMeets = filterMeets(state.data.meets, state.filters);
      state.sortedMeets = sortMeets(state.filteredMeets, state.sort);

      renderKpis(state.filteredMeets);
      renderCallouts(state.filteredMeets);
      renderCharts(state.filteredMeets);
      updateHeaderSortIndicators();
      renderExplorer();
      els.exportCsvBtn.disabled = state.sortedMeets.length === 0;
    }

    function csvCell(val) {
      var s = val === null || val === undefined ? '' : String(val);
      if (/[",\r\n]/.test(s)) {
        return '"' + s.replace(/"/g, '""') + '"';
      }
      return s;
    }

    function exportFilteredCsv() {
      if (!state.sortedMeets.length) return;
      var headers = [
        'code', 'reclub_url', 'window_bucket', 'date', 'day_type', 'time', 'peak_window',
        'hours', 'region', 'sub_area', 'venue', 'club', 'title', 'primary_format',
        'is_coaching_or_drill', 'skill_bucket', 'dupr', 'fee_myr', 'rate_per_hour_myr'
      ];
      var lines = [headers.join(',')];
      for (var i = 0; i < state.sortedMeets.length; i++) {
        var m = state.sortedMeets[i];
        var row = [
          m.code,
          'https://reclub.co/m/' + (m.code || ''),
          m.window_bucket,
          m.date,
          m.day_type,
          m.time,
          m.peak_window,
          m.hours,
          m.region,
          m.sub_area,
          m.venue,
          m.club,
          m.title,
          m.primary_format,
          m.is_coaching_or_drill,
          m.skill_bucket,
          m.dupr,
          m.fee_myr,
          m.rate_per_hour_myr
        ].map(csvCell);
        lines.push(row.join(','));
      }
      var blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url;
      a.download = 'kl_pickleball_market_insights_' + state.filters.window + '.csv';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    }

    function resetFilters() {
      state.filters = {
        window: 'primary',
        region: 'all',
        excludeCoaching: false,
        format: 'all',
        skill: 'all',
        search: ''
      };
      state.page = 1;
      state.extraLimit = 0;

      els.windowGroup.querySelectorAll('.mi-seg-btn').forEach(function (b) {
        b.classList.toggle('is-active', b.getAttribute('data-window') === 'primary');
      });
      els.regionGroup.querySelectorAll('.mi-seg-btn').forEach(function (b) {
        b.classList.toggle('is-active', b.getAttribute('data-region') === 'all');
      });
      els.excludeCoaching.checked = false;
      els.formatSelect.value = 'all';
      els.skillSelect.value = 'all';
      els.meetSearch.value = '';
      applyStateAndRender();
    }

    function bindEvents() {
      els.windowGroup.addEventListener('click', function (e) {
        var btn = e.target.closest('[data-window]');
        if (!btn) return;
        state.filters.window = btn.getAttribute('data-window');
        state.page = 1;
        state.extraLimit = 0;
        els.windowGroup.querySelectorAll('.mi-seg-btn').forEach(function (b) {
          b.classList.toggle('is-active', b === btn);
        });
        applyStateAndRender();
      });

      els.regionGroup.addEventListener('click', function (e) {
        var btn = e.target.closest('[data-region]');
        if (!btn) return;
        state.filters.region = btn.getAttribute('data-region');
        state.page = 1;
        state.extraLimit = 0;
        els.regionGroup.querySelectorAll('.mi-seg-btn').forEach(function (b) {
          b.classList.toggle('is-active', b === btn);
        });
        applyStateAndRender();
      });

      els.excludeCoaching.addEventListener('change', function () {
        state.filters.excludeCoaching = els.excludeCoaching.checked;
        state.page = 1;
        state.extraLimit = 0;
        applyStateAndRender();
      });

      els.formatSelect.addEventListener('change', function () {
        state.filters.format = els.formatSelect.value;
        state.page = 1;
        state.extraLimit = 0;
        applyStateAndRender();
      });

      els.skillSelect.addEventListener('change', function () {
        state.filters.skill = els.skillSelect.value;
        state.page = 1;
        state.extraLimit = 0;
        applyStateAndRender();
      });

      var searchTimer = null;
      els.meetSearch.addEventListener('input', function () {
        clearTimeout(searchTimer);
        searchTimer = setTimeout(function () {
          state.filters.search = els.meetSearch.value;
          state.page = 1;
          state.extraLimit = 0;
          applyStateAndRender();
        }, 120);
      });

      els.meetSort.addEventListener('change', function () {
        state.sort = els.meetSort.value;
        state.page = 1;
        state.extraLimit = 0;
        applyStateAndRender();
      });

      document.querySelectorAll('.mi-th-btn').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var col = btn.getAttribute('data-sort-col');
          var ascKey = col + '_asc';
          var descKey = col + '_desc';
          if (col === 'duration') {
            state.sort = state.sort === descKey ? ascKey : descKey;
          } else {
            state.sort = state.sort === ascKey ? descKey : ascKey;
          }
          els.meetSort.value = state.sort;
          state.page = 1;
          state.extraLimit = 0;
          applyStateAndRender();
        });
      });

      document.querySelectorAll('[data-geo-mode]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          state.geoMode = btn.getAttribute('data-geo-mode');
          document.querySelectorAll('[data-geo-mode]').forEach(function (b) {
            b.classList.toggle('is-active', b === btn);
          });
          renderGeoConcentration(state.filteredMeets);
        });
      });

      els.prevPageBtn.addEventListener('click', function () {
        if (state.page > 1) {
          state.page -= 1;
          state.extraLimit = 0;
          renderExplorer();
        }
      });

      els.nextPageBtn.addEventListener('click', function () {
        state.page += 1;
        state.extraLimit = 0;
        renderExplorer();
      });

      els.showMoreBtn.addEventListener('click', function () {
        state.extraLimit += PAGE_SIZE;
        renderExplorer();
      });

      els.resetFiltersBtn.addEventListener('click', resetFilters);
      els.emptyResetBtn.addEventListener('click', resetFilters);
      els.exportCsvBtn.addEventListener('click', exportFilteredCsv);
      els.retryFetchBtn.addEventListener('click', loadData);
      document.addEventListener('click', hideTooltip);
    }

    function loadData() {
      els.errorBanner.classList.add('is-hidden');
      els.loadingSkeleton.classList.remove('is-hidden');
      els.dashboardContent.classList.add('is-hidden');
      els.exportCsvBtn.disabled = true;

      fetch(DATA_URL, { cache: 'no-cache' })
        .then(function (resp) {
          if (!resp.ok) {
            throw new Error('HTTP ' + resp.status + ' while fetching ' + DATA_URL);
          }
          return resp.json();
        })
        .then(function (json) {
          if (!json || !Array.isArray(json.meets)) {
            throw new Error('Invalid dataset format: missing meets array.');
          }
          state.data = json;
          renderMeta(json.meta);
          els.loadingSkeleton.classList.add('is-hidden');
          els.dashboardContent.classList.remove('is-hidden');
          applyStateAndRender();
        })
        .catch(function (err) {
          els.loadingSkeleton.classList.add('is-hidden');
          els.errorMessage.textContent = err && err.message ? err.message : 'Network error loading market data.';
          els.errorBanner.classList.remove('is-hidden');
        });
    }

    document.addEventListener('DOMContentLoaded', function () {
      cacheElements();
      initTheme();
      bindEvents();
      loadData();
    });
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      round2: round2,
      linearPercentile: linearPercentile,
      computeNumericStats: computeNumericStats,
      filterMeets: filterMeets,
      sortMeets: sortMeets,
      buildSessionBands: buildSessionBands,
      buildHourlyBands: buildHourlyBands,
      buildSkillBreakdown: buildSkillBreakdown,
      buildGeoTop: buildGeoTop,
      escapeHtml: escapeHtml
    };
  }
})(typeof window !== 'undefined' ? window : globalThis);
