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

  function findBandByKey(bands, key) {
    for (var i = 0; i < bands.length; i++) {
      if (bands[i].key === key) return bands[i];
    }
    return null;
  }

  function filterByDrilldown(meets, drilldown) {
    if (!drilldown || !drilldown.type) return meets.slice();
    var type = drilldown.type;
    var value = drilldown.value;

    if (type === 'session_band') {
      var sBand = findBandByKey(SESSION_BANDS, value);
      if (!sBand) return [];
      return meets.filter(function (m) {
        return typeof m.fee_myr === 'number' && Number.isFinite(m.fee_myr) && sBand.match(m.fee_myr);
      });
    }
    if (type === 'hourly_band') {
      var hBand = findBandByKey(HOURLY_BANDS, value);
      if (!hBand) return [];
      return meets.filter(function (m) {
        return typeof m.rate_per_hour_myr === 'number' && Number.isFinite(m.rate_per_hour_myr) && hBand.match(m.rate_per_hour_myr);
      });
    }
    if (type === 'skill') {
      return meets.filter(function (m) { return m.skill_bucket === value; });
    }
    if (type === 'region') {
      return meets.filter(function (m) { return m.region === value; });
    }
    if (type === 'sub_area') {
      return meets.filter(function (m) {
        return ((m.sub_area || '').trim() || 'Unspecified') === value;
      });
    }
    if (type === 'venue') {
      return meets.filter(function (m) {
        return ((m.venue || '').trim() || 'Unspecified') === value;
      });
    }
    if (type === 'day_type') {
      return meets.filter(function (m) { return m.day_type === value; });
    }
    if (type === 'format') {
      return meets.filter(function (m) { return m.primary_format === value; });
    }
    return meets.slice();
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
      sortedMeets: [],
      drilldown: null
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
      els.kpiSessionSpreadBar = document.getElementById('kpi-session-spread-bar');
      els.kpiHourlyMedian = document.getElementById('kpi-hourly-median');
      els.kpiHourlyMean = document.getElementById('kpi-hourly-mean');
      els.kpiHourlyIqr = document.getElementById('kpi-hourly-iqr');
      els.kpiHourlySpreadBar = document.getElementById('kpi-hourly-spread-bar');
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

      els.drilldownBackdrop = document.getElementById('drilldown-backdrop');
      els.drilldownDrawer = document.getElementById('drilldown-drawer');
      els.drilldownTitle = document.getElementById('drilldown-title');
      els.drilldownSubtitle = document.getElementById('drilldown-subtitle');
      els.drilldownCloseBtn = document.getElementById('drilldown-close-btn');
      els.drilldownStats = document.getElementById('drilldown-stats');
      els.drilldownSearch = document.getElementById('drilldown-search');
      els.drilldownSort = document.getElementById('drilldown-sort');
      els.drilldownExportBtn = document.getElementById('drilldown-export-btn');
      els.drilldownList = document.getElementById('drilldown-list');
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

    function isDrillSelected(type, value) {
      return Boolean(state.drilldown && state.drilldown.type === type && state.drilldown.value === value);
    }

    function syncChartSelection() {
      document.querySelectorAll('[data-drill-type]').forEach(function (node) {
        var t = node.getAttribute('data-drill-type');
        var v = node.getAttribute('data-drill-value');
        node.classList.toggle('is-selected', isDrillSelected(t, v));
      });
    }

    function attachChartTooltips(container) {
      var nodes = container.querySelectorAll('[data-tip-title], [data-drill-type]');
      nodes.forEach(function (node) {
        var title = node.getAttribute('data-tip-title') || '';
        var linesRaw = node.getAttribute('data-tip-lines') || '';
        var lines = linesRaw ? linesRaw.split('||') : [];
        if (title) {
          node.addEventListener('mouseenter', function (e) { showTooltip(e, title, lines); });
          node.addEventListener('mousemove', positionTooltip);
          node.addEventListener('mouseleave', hideTooltip);
        }

        var drillType = node.getAttribute('data-drill-type');
        if (drillType) {
          var drillValue = node.getAttribute('data-drill-value') || '';
          var drillLabel = node.getAttribute('data-drill-label') || title || drillValue;
          var activateDrill = function (e) {
            e.stopPropagation();
            hideTooltip();
            openDrilldown({
              type: drillType,
              value: drillValue,
              label: drillLabel,
              triggerEl: node
            });
          };
          node.addEventListener('click', activateDrill);
          node.addEventListener('keydown', function (e) {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              activateDrill(e);
            }
          });
        } else if (title) {
          node.addEventListener('click', function (e) {
            e.stopPropagation();
            showTooltip(e, title, lines);
          });
        }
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

    function renderSpreadBar(container, stats) {
      if (!container) return;
      if (!stats || stats.min === null || stats.max === null || stats.max <= stats.min) {
        container.innerHTML = '';
        return;
      }
      var span = stats.max - stats.min;
      var p25Pct = Math.max(0, Math.min(100, ((stats.p25 - stats.min) / span) * 100));
      var p75Pct = Math.max(p25Pct, Math.min(100, ((stats.p75 - stats.min) / span) * 100));
      var medPct = Math.max(0, Math.min(100, ((stats.median - stats.min) / span) * 100));
      container.innerHTML =
        '<div class="mi-range-track">' +
          '<div class="mi-range-iqr" style="left:' + p25Pct.toFixed(1) + '%;width:' + Math.max(2, p75Pct - p25Pct).toFixed(1) + '%;"></div>' +
          '<div class="mi-range-med" style="left:' + medPct.toFixed(1) + '%;"></div>' +
        '</div>';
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
      els.kpiMeetsSplit.textContent = 'KL City: ' + klCount.toLocaleString() + ', Selangor: ' + selCount.toLocaleString();
      els.kpiMeetsPriced.textContent = feeStats.priced_count.toLocaleString() + ' priced (' +
        (total > 0 ? Math.round((feeStats.priced_count / total) * 100) : 0) + '%)';

      els.kpiSessionMedian.innerHTML = feeStats.median !== null
        ? 'RM ' + formatNum(feeStats.median, 2) + '<span class="mi-ledger-unit">/sess</span>'
        : '—';
      els.kpiSessionMean.textContent = feeStats.mean !== null ? 'Mean: RM ' + formatNum(feeStats.mean, 2) : 'Mean: N/A';
      els.kpiSessionIqr.textContent = feeStats.p25 !== null
        ? 'P25 to P75: RM ' + formatNum(feeStats.p25, 0) + ' to ' + formatNum(feeStats.p75, 0) + ' | Range: ' + formatNum(feeStats.min, 0) + ' to ' + formatNum(feeStats.max, 0)
        : 'No priced sessions';
      renderSpreadBar(els.kpiSessionSpreadBar, feeStats);

      els.kpiHourlyMedian.innerHTML = rateStats.median !== null
        ? 'RM ' + formatNum(rateStats.median, 2) + '<span class="mi-ledger-unit">/hr</span>'
        : '—';
      els.kpiHourlyMean.textContent = rateStats.mean !== null ? 'Mean: RM ' + formatNum(rateStats.mean, 2) + '/hr' : 'Mean: N/A';
      els.kpiHourlyIqr.textContent = rateStats.p25 !== null
        ? 'P25 to P75: RM ' + formatNum(rateStats.p25, 2) + ' to ' + formatNum(rateStats.p75, 2) + ' | Range: ' + formatNum(rateStats.min, 2) + ' to ' + formatNum(rateStats.max, 2)
        : 'No hourly rate data';
      renderSpreadBar(els.kpiHourlySpreadBar, rateStats);

      els.kpiDurationMedian.innerHTML = durStats.median !== null
        ? formatNum(durStats.median, 1) + '<span class="mi-ledger-unit">hrs</span>'
        : '—';
      var peakPct = peakKnown > 0 ? Math.round((peakCount / peakKnown) * 100) + '%' : 'N/A';
      var duprPct = total > 0 ? Math.round((duprCount / total) * 100) + '%' : 'N/A';
      els.kpiPeakShare.textContent = 'Peak (after 6pm or weekend): ' + peakPct + ' (' + peakCount + '/' + peakKnown + ')';
      els.kpiDuprShare.textContent = 'DUPR or skill-tagged: ' + duprPct + ' (' + duprCount + ' meets)';
    }

    function renderCallouts(meets) {
      if (meets.length === 0) {
        els.calloutsGrid.innerHTML = '<div class="mi-signal-cell" style="grid-column: 1 / -1;"><p class="mi-signal-desc">Adjust filters to view live market and pricing signals.</p></div>';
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
      var geoDesc = 'Switch Region to All Greater KL to compare KL City vs Selangor pricing.';
      var geoTag = 'Region Spread';
      if (klRate.median !== null && selRate.median !== null) {
        var diffHr = round2(klRate.median - selRate.median);
        var pctHr = selRate.median > 0 ? Math.round((diffHr / selRate.median) * 100) : 0;
        geoMetric = (diffHr >= 0 ? '+' : '') + 'RM ' + formatNum(diffHr, 2) + '/hr';
        geoDesc = 'KL City median RM ' + formatNum(klRate.median, 2) + '/hr (RM ' + formatNum(klFee.median, 0) + '/sess) vs Selangor RM ' +
          formatNum(selRate.median, 2) + '/hr (RM ' + formatNum(selFee.median, 0) + '/sess), a ' +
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
      var peakMetric = 'N/A';
      var peakDesc = 'Insufficient peak vs off-peak records in current slice.';
      if (peakRate.median !== null && offRate.median !== null) {
        var pDiff = round2(peakRate.median - offRate.median);
        var pPct = offRate.median > 0 ? Math.round((pDiff / offRate.median) * 100) : 0;
        peakMetric = (pDiff >= 0 ? '+' : '') + 'RM ' + formatNum(pDiff, 2) + '/hr';
        peakDesc = 'Peak (after 6pm or weekend) median RM ' + formatNum(peakRate.median, 2) + '/hr (' + peakMeets.length + ' meets) vs Off-Peak RM ' +
          formatNum(offRate.median, 2) + '/hr (' + offMeets.length + ' meets), a ' + (pPct >= 0 ? '+' : '') + pPct + '% delta.';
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
      var sweetMetric = topSBand && topSBand.count > 0 ? 'RM ' + topSBand.label : 'N/A';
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
        { tag: geoTag, cls: 'mi-swatch', metric: geoMetric, desc: geoDesc },
        { tag: 'Peak Delta', cls: 'mi-swatch mi-swatch--2', metric: peakMetric, desc: peakDesc },
        { tag: 'Modal Sweet Spot', cls: 'mi-swatch mi-swatch--3', metric: sweetMetric, desc: sweetDesc },
        { tag: 'DUPR Supply Gap', cls: 'mi-swatch mi-swatch--4', metric: gapMetric, desc: gapDesc }
      ];

      els.calloutsGrid.innerHTML = cards.map(function (c) {
        return '<article class="mi-signal-cell">' +
          '<div class="mi-signal-kicker"><span class="' + c.cls + '" aria-hidden="true"></span><span>' + escapeHtml(c.tag) + '</span></div>' +
          '<div class="mi-signal-metric">' + escapeHtml(c.metric) + '</div>' +
          '<p class="mi-signal-desc">' + escapeHtml(c.desc) + '</p>' +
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
      var barW = Math.min(24, step * 0.52);

      var svg = '<svg class="mi-svg" viewBox="0 0 ' + width + ' ' + height + '" role="group" aria-label="' + escapeHtml(opts.ariaLabel) + '">';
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
        var barCls = isPeak ? (opts.highlightClass || 'mi-svg-bar-accent') : (opts.barClass || 'mi-svg-bar-neutral');
        var tipTitle = opts.prefix + it.label + opts.suffix;
        var tipLines = [
          'Meets: ' + it.count + ' (' + it.share + '%)',
          isPeak ? 'Modal band in active slice' : 'Share of priced meets'
        ].join('||');

        var drillAttr = opts.drillType
          ? ' tabindex="0" role="button" aria-label="' + escapeHtml('Inspect meets in ' + tipTitle) + '"' +
            ' data-drill-type="' + escapeHtml(opts.drillType) + '"' +
            ' data-drill-value="' + escapeHtml(it.key) + '"' +
            ' data-drill-label="' + escapeHtml(tipTitle) + '"'
          : '';
        var selCls = opts.drillType && isDrillSelected(opts.drillType, it.key) ? ' is-selected' : '';

        svg += '<g class="mi-svg-bar' + selCls + '" data-tip-title="' + escapeHtml(tipTitle) + '" data-tip-lines="' + escapeHtml(tipLines) + '"' + drillAttr + '>';
        svg += '<rect class="' + barCls + '" x="' + x.toFixed(1) + '" y="' + y.toFixed(1) + '" width="' + barW.toFixed(1) + '" height="' + Math.max(barH, 2).toFixed(1) + '" rx="0"/>';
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
      var rowH = 40;
      var padT = 10;
      var padB = 14;
      var labelW = 165;
      var rightInfoW = 240;
      var barMaxW = width - labelW - rightInfoW - 24;
      var height = padT + padB + rows.length * rowH;
      var maxCount = Math.max.apply(null, rows.map(function (r) { return r.count; })) || 1;

      var barClasses = ['mi-svg-bar-neutral', 'mi-svg-bar-3', 'mi-svg-bar-accent', 'mi-svg-bar-2', 'mi-svg-bar-muted'];
      var svg = '<svg class="mi-svg" viewBox="0 0 ' + width + ' ' + height + '" role="group" aria-label="DUPR skill tier distribution">';

      for (var i = 0; i < rows.length; i++) {
        var r = rows[i];
        var y = padT + i * rowH;
        var barW = r.count > 0 ? Math.max((r.count / maxCount) * barMaxW, 4) : 0;
        var tipLines = [
          'Meets: ' + r.count + ' (' + r.share + '%)',
          'Median Session: ' + (r.medianFee !== null ? 'RM ' + formatNum(r.medianFee, 2) : 'N/A'),
          'Median Hourly: ' + (r.medianRate !== null ? 'RM ' + formatNum(r.medianRate, 2) + '/hr' : 'N/A')
        ].join('||');

        var skillSelCls = isDrillSelected('skill', r.tier) ? ' is-selected' : '';
        svg += '<g class="mi-svg-bar' + skillSelCls + '" tabindex="0" role="button" aria-label="' + escapeHtml('Inspect meets in ' + r.tier) + '"' +
          ' data-tip-title="' + escapeHtml(r.tier) + '" data-tip-lines="' + escapeHtml(tipLines) + '"' +
          ' data-drill-type="skill" data-drill-value="' + escapeHtml(r.tier) + '" data-drill-label="' + escapeHtml('Skill: ' + r.tier) + '">';
        svg += '<text class="mi-svg-label" x="' + (labelW - 10) + '" y="' + (y + 22) + '" text-anchor="end">' + escapeHtml(r.shortLabel) + '</text>';
        svg += '<rect class="mi-svg-track" x="' + labelW + '" y="' + (y + 10) + '" width="' + barMaxW + '" height="16" rx="0"/>';
        if (barW > 0) {
          svg += '<rect class="' + barClasses[i % barClasses.length] + '" x="' + labelW + '" y="' + (y + 10) + '" width="' + barW.toFixed(1) + '" height="16" rx="0"/>';
        }
        var statText = r.count + ' (' + r.share + '%) | ' +
          (r.medianFee !== null ? 'RM ' + formatNum(r.medianFee, 0) : 'N/A') + ' | ' +
          (r.medianRate !== null ? 'RM ' + formatNum(r.medianRate, 2) + '/hr' : 'N/A');
        svg += '<text class="mi-svg-value" x="' + (labelW + barMaxW + 12) + '" y="' + (y + 22) + '">' + escapeHtml(statText) + '</text>';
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
          value: 'KL City',
          count: klMeets.length,
          pct: Math.round((klMeets.length / total) * 100),
          rate: klRate.median,
          fillCls: 'mi-geo-fill--accent',
          swatchCls: 'mi-swatch'
        },
        {
          label: 'Selangor / KV',
          value: 'Selangor / Klang Valley',
          count: selMeets.length,
          pct: Math.round((selMeets.length / total) * 100),
          rate: selRate.median,
          fillCls: 'mi-geo-fill--second',
          swatchCls: 'mi-swatch mi-swatch--2'
        }
      ].map(function (r) {
        var rSel = isDrillSelected('region', r.value) ? ' is-selected' : '';
        return '<div class="mi-geo-bar-row mi-geo-bar-row--clickable' + rSel + '" tabindex="0" role="button"' +
          ' aria-label="' + escapeHtml('Inspect meets in ' + r.value) + '"' +
          ' data-drill-type="region" data-drill-value="' + escapeHtml(r.value) + '" data-drill-label="' + escapeHtml('Region: ' + r.value) + '">' +
          '<span class="mi-geo-label"><span class="' + r.swatchCls + '" aria-hidden="true"></span><span>' + escapeHtml(r.label) + '</span></span>' +
          '<div class="mi-geo-track"><div class="mi-geo-fill ' + r.fillCls + '" style="transform:scaleX(' + (r.pct / 100).toFixed(3) + ');"></div></div>' +
          '<span class="mi-geo-stat">' + r.count + ' (' + r.pct + '%) | ' + (r.rate !== null ? 'RM ' + formatNum(r.rate, 2) + '/hr' : 'N/A') + '</span>' +
          '</div>';
      }).join('');
      attachChartTooltips(els.geoRegionBars);

      var field = state.geoMode === 'venues' ? 'venue' : 'sub_area';
      var geoDrillType = state.geoMode === 'venues' ? 'venue' : 'sub_area';
      var geoPrefix = state.geoMode === 'venues' ? 'Venue: ' : 'Area: ';
      var topItems = buildGeoTop(meets, field, 8);
      if (topItems.length === 0) {
        els.chartGeoConcentration.innerHTML = '<div class="mi-chart-empty">No location records in this slice</div>';
        return;
      }

      var width = 520;
      var rowH = 32;
      var padT = 8;
      var labelW = 148;
      var valW = 128;
      var barMaxW = width - labelW - valW - 14;
      var height = padT + topItems.length * rowH + 6;
      var maxCount = Math.max.apply(null, topItems.map(function (it) { return it.count; })) || 1;

      var svg = '<svg class="mi-svg" viewBox="0 0 ' + width + ' ' + height + '" role="group" aria-label="Top locations">';
      for (var i = 0; i < topItems.length; i++) {
        var it = topItems[i];
        var y = padT + i * rowH;
        var barW = Math.max((it.count / maxCount) * barMaxW, 4);
        var dispName = it.name.length > 21 ? it.name.slice(0, 20) + '…' : it.name;
        var tipLines = [
          'Meets: ' + it.count,
          'Median Fee: ' + (it.medianFee !== null ? 'RM ' + formatNum(it.medianFee, 2) : 'N/A'),
          'Median Hourly: ' + (it.medianRate !== null ? 'RM ' + formatNum(it.medianRate, 2) + '/hr' : 'N/A')
        ].join('||');

        var gSelCls = isDrillSelected(geoDrillType, it.name) ? ' is-selected' : '';
        svg += '<g class="mi-svg-bar' + gSelCls + '" tabindex="0" role="button" aria-label="' + escapeHtml('Inspect meets in ' + it.name) + '"' +
          ' data-tip-title="' + escapeHtml(it.name) + '" data-tip-lines="' + escapeHtml(tipLines) + '"' +
          ' data-drill-type="' + escapeHtml(geoDrillType) + '" data-drill-value="' + escapeHtml(it.name) + '" data-drill-label="' + escapeHtml(geoPrefix + it.name) + '">';
        svg += '<text class="mi-svg-label" x="' + (labelW - 8) + '" y="' + (y + 18) + '" text-anchor="end">' + escapeHtml(dispName) + '</text>';
        svg += '<rect class="mi-svg-track" x="' + labelW + '" y="' + (y + 7) + '" width="' + barMaxW + '" height="14" rx="0"/>';
        svg += '<rect class="' + (i === 0 ? 'mi-svg-bar-accent' : 'mi-svg-bar-3') + '" x="' + labelW + '" y="' + (y + 7) + '" width="' + barW.toFixed(1) + '" height="14" rx="0"/>';
        var rightStr = it.count + ' | ' + (it.medianRate !== null ? 'RM ' + formatNum(it.medianRate, 2) + '/hr' : 'N/A');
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

      var svg = '<svg class="mi-svg" viewBox="0 0 ' + width + ' ' + height + '" role="group" aria-label="Weekday vs Weekend and Format Mix">';
      svg += '<text class="mi-svg-label mi-svg-label--strong" x="4" y="16">Day type split</text>';

      for (var d = 0; d < dayGroups.length; d++) {
        var dg = dayGroups[d];
        var y = 26 + d * 34;
        var w = dg.count > 0 ? Math.max((dg.count / maxDay) * barMaxW, 4) : 0;
        var dTip = [
          'Meets: ' + dg.count + ' (' + Math.round((dg.count / meets.length) * 100) + '%)',
          'Median Fee: ' + (dg.medianFee !== null ? 'RM ' + formatNum(dg.medianFee, 2) : 'N/A'),
          'Median Hourly: ' + (dg.medianRate !== null ? 'RM ' + formatNum(dg.medianRate, 2) + '/hr' : 'N/A')
        ].join('||');
        var dSelCls = isDrillSelected('day_type', dg.label) ? ' is-selected' : '';
        svg += '<g class="mi-svg-bar' + dSelCls + '" tabindex="0" role="button" aria-label="' + escapeHtml('Inspect ' + dg.label + ' sessions') + '"' +
          ' data-tip-title="' + escapeHtml(dg.label + ' Sessions') + '" data-tip-lines="' + escapeHtml(dTip) + '"' +
          ' data-drill-type="day_type" data-drill-value="' + escapeHtml(dg.label) + '" data-drill-label="' + escapeHtml(dg.label + ' Sessions') + '">';
        svg += '<text class="mi-svg-label" x="' + (labelW - 8) + '" y="' + (y + 16) + '" text-anchor="end">' + escapeHtml(dg.label) + '</text>';
        svg += '<rect class="mi-svg-track" x="' + labelW + '" y="' + (y + 5) + '" width="' + barMaxW + '" height="14" rx="0"/>';
        if (w > 0) {
          svg += '<rect class="' + (d === 0 ? 'mi-svg-bar-3' : 'mi-svg-bar-accent') + '" x="' + labelW + '" y="' + (y + 5) + '" width="' + w.toFixed(1) + '" height="14" rx="0"/>';
        }
        var dRight = dg.count + ' | ' + (dg.medianRate !== null ? 'RM ' + formatNum(dg.medianRate, 2) + '/hr' : 'N/A');
        svg += '<text class="mi-svg-value" x="' + (labelW + barMaxW + 8) + '" y="' + (y + 16) + '">' + escapeHtml(dRight) + '</text>';
        svg += '</g>';
      }

      svg += '<line class="mi-svg-grid" x1="0" y1="102" x2="' + width + '" y2="102"/>';
      svg += '<text class="mi-svg-label mi-svg-label--strong" x="4" y="122">Format mix</text>';

      var fmtClasses = ['mi-svg-bar-accent', 'mi-svg-bar-3', 'mi-svg-bar-2', 'mi-svg-bar-muted'];
      for (var f = 0; f < fmtGroups.length; f++) {
        var fg = fmtGroups[f];
        var fy = 132 + f * 33;
        var fw = fg.count > 0 ? Math.max((fg.count / maxFmt) * barMaxW, 4) : 0;
        var fTip = [
          'Meets: ' + fg.count + ' (' + fg.share + '%)',
          'Median Fee: ' + (fg.medianFee !== null ? 'RM ' + formatNum(fg.medianFee, 2) : 'N/A'),
          'Median Hourly: ' + (fg.medianRate !== null ? 'RM ' + formatNum(fg.medianRate, 2) + '/hr' : 'N/A')
        ].join('||');
        var fSelCls = isDrillSelected('format', fg.label) ? ' is-selected' : '';
        svg += '<g class="mi-svg-bar' + fSelCls + '" tabindex="0" role="button" aria-label="' + escapeHtml('Inspect ' + fg.label + ' sessions') + '"' +
          ' data-tip-title="' + escapeHtml(fg.label) + '" data-tip-lines="' + escapeHtml(fTip) + '"' +
          ' data-drill-type="format" data-drill-value="' + escapeHtml(fg.label) + '" data-drill-label="' + escapeHtml('Format: ' + fg.label) + '">';
        svg += '<text class="mi-svg-label" x="' + (labelW - 8) + '" y="' + (fy + 16) + '" text-anchor="end">' + escapeHtml(fg.label) + '</text>';
        svg += '<rect class="mi-svg-track" x="' + labelW + '" y="' + (fy + 5) + '" width="' + barMaxW + '" height="14" rx="0"/>';
        if (fw > 0) {
          svg += '<rect class="' + fmtClasses[f] + '" x="' + labelW + '" y="' + (fy + 5) + '" width="' + fw.toFixed(1) + '" height="14" rx="0"/>';
        }
        var fRight = fg.count + ' (' + fg.share + '%) | ' + (fg.medianRate !== null ? 'RM ' + formatNum(fg.medianRate, 2) + '/hr' : 'N/A');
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
        drillType: 'session_band',
        highlightClass: 'mi-svg-bar-accent',
        barClass: 'mi-svg-bar-neutral'
      });

      renderVerticalBarChart(els.chartHourlyBands, hourlyBands, {
        ariaLabel: 'MYR per hour rate bands',
        prefix: 'Hourly Rate: RM ',
        suffix: '/hr',
        drillType: 'hourly_band',
        highlightClass: 'mi-svg-bar-accent',
        barClass: 'mi-svg-bar-3'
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
        var fmtClass = m.is_coaching_or_drill ? 'mi-pill mi-pill--coach'
          : (m.primary_format === 'DUPR-Rated' ? 'mi-pill mi-pill--gold'
            : (m.primary_format === 'King Court' ? 'mi-pill mi-pill--green' : 'mi-pill'));
        var skillLabel = m.dupr ? ('DUPR ' + m.dupr) : (SKILL_SHORT[m.skill_bucket] || m.skill_bucket || 'Open');
        var durStr = m.hours !== null && m.hours !== undefined ? formatNum(m.hours, 1) + 'h' : '—';
        var feeStr = formatMyr(m.fee_myr);
        var rateStr = m.rate_per_hour_myr !== null && m.rate_per_hour_myr !== undefined
          ? 'RM ' + formatNum(m.rate_per_hour_myr, 2) + '/hr'
          : '—';

        return '<tr>' +
          '<td>' +
            '<div class="mi-cell-main mi-mono">' + escapeHtml(m.date || '—') + '</div>' +
            '<div class="mi-cell-sub mi-mono">' + escapeHtml(m.time || '') + (m.peak_window && m.peak_window !== 'Unknown' ? ' (' + escapeHtml(m.peak_window) + ')' : '') + '</div>' +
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

    function getDrilldownMeets() {
      if (!state.drilldown) return [];
      var base = filterByDrilldown(state.filteredMeets, state.drilldown);
      var q = (state.drilldown.search || '').trim().toLowerCase();
      if (q) {
        base = base.filter(function (m) {
          var hay = [m.title || '', m.venue || '', m.club || '', m.sub_area || '', m.dupr || '', m.code || ''].join(' ').toLowerCase();
          return hay.indexOf(q) !== -1;
        });
      }
      return sortMeets(base, state.drilldown.sort || 'fee_desc');
    }

    function renderDrilldown() {
      if (!state.drilldown || !els.drilldownDrawer) return;
      var categoryMeets = filterByDrilldown(state.filteredMeets, state.drilldown);
      var shownMeets = getDrilldownMeets();

      els.drilldownTitle.textContent = state.drilldown.label || 'Category Meets';
      els.drilldownSubtitle.textContent = shownMeets.length === categoryMeets.length
        ? categoryMeets.length.toLocaleString() + (categoryMeets.length === 1 ? ' meet in active slice' : ' meets in active slice')
        : 'Showing ' + shownMeets.length.toLocaleString() + ' of ' + categoryMeets.length.toLocaleString() + ' meets';

      var feeStats = computeNumericStats(shownMeets.length, shownMeets.map(function (m) { return m.fee_myr; }));
      var rateStats = computeNumericStats(shownMeets.length, shownMeets.map(function (m) { return m.rate_per_hour_myr; }));
      var klCount = shownMeets.filter(function (m) { return m.region === 'KL City'; }).length;
      var selCount = shownMeets.filter(function (m) { return m.region === 'Selangor / Klang Valley'; }).length;

      els.drilldownStats.innerHTML =
        '<div class="mi-drawer-stat-cell">' +
          '<div class="mi-drawer-stat-label">Median Fee</div>' +
          '<div class="mi-drawer-stat-val">' + (feeStats.median !== null ? 'RM ' + formatNum(feeStats.median, 2) : 'N/A') + '</div>' +
        '</div>' +
        '<div class="mi-drawer-stat-cell">' +
          '<div class="mi-drawer-stat-label">Median MYR / hr</div>' +
          '<div class="mi-drawer-stat-val">' + (rateStats.median !== null ? 'RM ' + formatNum(rateStats.median, 2) + '/hr' : 'N/A') + '</div>' +
        '</div>' +
        '<div class="mi-drawer-stat-cell">' +
          '<div class="mi-drawer-stat-label">Region Split</div>' +
          '<div class="mi-drawer-stat-val">KL ' + klCount + ' / Sel ' + selCount + '</div>' +
        '</div>';

      els.drilldownExportBtn.disabled = shownMeets.length === 0;

      if (shownMeets.length === 0) {
        els.drilldownList.innerHTML = '<div class="mi-drawer-empty">No meets match this category and search filter.</div>';
        return;
      }

      els.drilldownList.innerHTML = shownMeets.map(function (m) {
        var reclubUrl = 'https://reclub.co/m/' + encodeURIComponent(m.code || '');
        var fmtClass = m.is_coaching_or_drill ? 'mi-pill mi-pill--coach'
          : (m.primary_format === 'DUPR-Rated' ? 'mi-pill mi-pill--gold'
            : (m.primary_format === 'King Court' ? 'mi-pill mi-pill--green' : 'mi-pill'));
        var skillLabel = m.dupr ? ('DUPR ' + m.dupr) : (SKILL_SHORT[m.skill_bucket] || m.skill_bucket || 'Open');
        var durStr = m.hours !== null && m.hours !== undefined ? formatNum(m.hours, 1) + 'h' : 'N/A';
        var feeStr = formatMyr(m.fee_myr);
        var rateStr = m.rate_per_hour_myr !== null && m.rate_per_hour_myr !== undefined
          ? 'RM ' + formatNum(m.rate_per_hour_myr, 2) + '/hr'
          : 'N/A';

        return '<article class="mi-drawer-item">' +
          '<div class="mi-drawer-item-top">' +
            '<div class="mi-drawer-item-title">' + escapeHtml(m.title || 'Untitled Meet') + '</div>' +
            '<div class="mi-drawer-item-fee">' + escapeHtml(feeStr) + '</div>' +
          '</div>' +
          '<div class="mi-drawer-item-meta">' +
            '<span class="mi-mono">' + escapeHtml((m.date || '') + ' ' + (m.time || '') + ' (' + durStr + ')') + '</span>' +
            '<span class="mi-mono">' + escapeHtml(rateStr) + '</span>' +
          '</div>' +
          '<div class="mi-drawer-item-meta">' +
            '<span>' + escapeHtml((m.venue || 'Venue N/A') + ' (' + (m.sub_area || m.region || '') + ')') + '</span>' +
            '<span>' + escapeHtml(m.club || '') + '</span>' +
          '</div>' +
          '<div class="mi-drawer-item-foot">' +
            '<div class="mi-drawer-item-tags">' +
              '<span class="' + fmtClass + '">' + escapeHtml(m.primary_format || 'Social') + '</span>' +
              '<span class="mi-pill">' + escapeHtml(skillLabel) + '</span>' +
            '</div>' +
            '<a class="mi-reclub-link" href="' + escapeHtml(reclubUrl) + '" target="_blank" rel="noopener noreferrer">' +
              '<span>Open</span><span class="material-symbols-outlined">open_in_new</span>' +
            '</a>' +
          '</div>' +
        '</article>';
      }).join('');
    }

    function openDrilldown(cfg) {
      var defaultSort = (cfg.type === 'session_band' || cfg.type === 'hourly_band') ? 'fee_desc' : 'date_asc';
      state.drilldown = {
        type: cfg.type,
        value: cfg.value,
        label: cfg.label,
        search: '',
        sort: defaultSort,
        triggerEl: cfg.triggerEl || null
      };
      els.drilldownSearch.value = '';
      els.drilldownSort.value = defaultSort;
      renderDrilldown();
      syncChartSelection();

      els.drilldownBackdrop.classList.remove('is-hidden');
      els.drilldownDrawer.classList.remove('is-hidden');
      els.drilldownBackdrop.setAttribute('aria-hidden', 'false');
      els.drilldownDrawer.setAttribute('aria-hidden', 'false');
      document.body.classList.add('is-drawer-open');

      requestAnimationFrame(function () {
        els.drilldownBackdrop.classList.add('is-open');
        els.drilldownDrawer.classList.add('is-open');
      });
      els.drilldownCloseBtn.focus();
    }

    function closeDrilldown() {
      if (!state.drilldown) return;
      var triggerEl = state.drilldown.triggerEl;
      state.drilldown = null;
      syncChartSelection();

      els.drilldownBackdrop.classList.remove('is-open');
      els.drilldownDrawer.classList.remove('is-open');
      els.drilldownBackdrop.setAttribute('aria-hidden', 'true');
      els.drilldownDrawer.setAttribute('aria-hidden', 'true');
      document.body.classList.remove('is-drawer-open');

      setTimeout(function () {
        if (!state.drilldown) {
          els.drilldownBackdrop.classList.add('is-hidden');
          els.drilldownDrawer.classList.add('is-hidden');
        }
      }, 220);

      if (triggerEl && typeof triggerEl.focus === 'function') {
        triggerEl.focus();
      }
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
      if (state.drilldown) {
        renderDrilldown();
      }
      els.exportCsvBtn.disabled = state.sortedMeets.length === 0;
    }

    function csvCell(val) {
      var s = val === null || val === undefined ? '' : String(val);
      if (/[",\r\n]/.test(s)) {
        return '"' + s.replace(/"/g, '""') + '"';
      }
      return s;
    }

    function downloadCsv(meetsList, filename) {
      if (!meetsList || !meetsList.length) return;
      var headers = [
        'code', 'reclub_url', 'window_bucket', 'date', 'day_type', 'time', 'peak_window',
        'hours', 'region', 'sub_area', 'venue', 'club', 'title', 'primary_format',
        'is_coaching_or_drill', 'skill_bucket', 'dupr', 'fee_myr', 'rate_per_hour_myr'
      ];
      var lines = [headers.join(',')];
      for (var i = 0; i < meetsList.length; i++) {
        var m = meetsList[i];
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
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    }

    function exportFilteredCsv() {
      downloadCsv(state.sortedMeets, 'kl_pickleball_market_insights_' + state.filters.window + '.csv');
    }

    function exportDrilldownCsv() {
      if (!state.drilldown) return;
      var slug = String(state.drilldown.value || 'category').toLowerCase().replace(/[^a-z0-9]+/g, '_');
      downloadCsv(getDrilldownMeets(), 'kl_pickleball_' + slug + '.csv');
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

      els.drilldownCloseBtn.addEventListener('click', closeDrilldown);
      els.drilldownBackdrop.addEventListener('click', closeDrilldown);
      els.drilldownExportBtn.addEventListener('click', exportDrilldownCsv);
      var drillSearchTimer = null;
      els.drilldownSearch.addEventListener('input', function () {
        clearTimeout(drillSearchTimer);
        drillSearchTimer = setTimeout(function () {
          if (!state.drilldown) return;
          state.drilldown.search = els.drilldownSearch.value;
          renderDrilldown();
        }, 100);
      });
      els.drilldownSort.addEventListener('change', function () {
        if (!state.drilldown) return;
        state.drilldown.sort = els.drilldownSort.value;
        renderDrilldown();
      });
      document.addEventListener('keydown', function (e) {
        if (e.key === 'Escape' && state.drilldown) {
          closeDrilldown();
        }
      });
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
      filterByDrilldown: filterByDrilldown,
      escapeHtml: escapeHtml
    };
  }
})(typeof window !== 'undefined' ? window : globalThis);
