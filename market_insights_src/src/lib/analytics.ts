export type WindowMode = 'primary' | 'benchmark' | 'all';

export type RegionFilter = 'all' | 'KL City' | 'Selangor / Klang Valley';

export type DurationFilter = 'all' | '<=1.5h' | '2h' | '2.5h' | '3h' | '3.5h' | '4h+';

export type DensityFilter = 'all' | '<=5' | '6' | '7' | '8' | '9+' | 'unspecified';

export type SortKey =
  | 'date_asc'
  | 'date_desc'
  | 'fee_asc'
  | 'fee_desc'
  | 'rate_asc'
  | 'rate_desc'
  | 'eff_rate_asc'
  | 'eff_rate_desc'
  | 'duration_asc'
  | 'duration_desc'
  | 'skill_asc'
  | 'skill_desc';

export type DrilldownType =
  | 'session_band'
  | 'hourly_band'
  | 'duration_band'
  | 'density_band'
  | 'skill'
  | 'region'
  | 'sub_area'
  | 'venue'
  | 'day_type'
  | 'format'
  | 'day_time';

export interface MeetRecord {
  code: string;
  title: string;
  club: string;
  date: string;
  day_type: 'Weekday' | 'Weekend' | string;
  time: string;
  start_hour_24: number | null;
  peak_window: 'Peak' | 'Off-Peak' | 'Unknown' | string;
  hours: number | null;
  is_ended: boolean;
  window_bucket: 'target_4day' | 'benchmark_upcoming' | 'benchmark_recent' | string;
  region: 'KL City' | 'Selangor / Klang Valley' | string;
  sub_area: string;
  venue: string;
  fee_myr: number | null;
  rate_per_hour_myr: number | null;
  dupr: string;
  skill_bucket: string;
  primary_format: string;
  format_tags: string[];
  is_coaching_or_drill: boolean;
  max_players?: number | null;
  court_count?: number | null;
  pax_per_court?: number | null;
  pax_per_court_source?: string | null;
  is_singles?: boolean;
  play_time_ratio?: number | null;
  effective_play_hours?: number | null;
  effective_rate_per_hour_myr?: number | null;
  latitude?: number | null;
  longitude?: number | null;
  coord_source?: string | null;
  num_players?: number | null;
  fill_rate?: number | null;
  lead_days?: number | null;
  initial_fee_myr?: number | null;
  price_delta_myr?: number | null;
}

export interface NumericStats {
  count: number;
  priced_count: number;
  mean: number | null;
  median: number | null;
  p25: number | null;
  p75: number | null;
  min: number | null;
  max: number | null;
}

export interface MarketInsightsMeta {
  schema_version: string;
  generated_at_utc: string;
  generated_at_myt: string;
  source_mode: string;
  primary_window: {
    start_date: string;
    end_date: string;
    days: number;
    label: string;
  };
  coverage_note: string;
  counts: {
    total_meets: number;
    target_4day: number;
    benchmark: number;
    benchmark_upcoming: number;
    benchmark_recent: number;
    undated: number;
    kl_city: number;
    selangor: number;
    priced_meets: number;
  };
}

export interface MarketInsightsDataset {
  meta: MarketInsightsMeta;
  summary?: Record<string, unknown>;
  meets: MeetRecord[];
}

export interface FilterState {
  window: WindowMode;
  region: RegionFilter | string;
  excludeCoaching: boolean;
  format: string;
  skill: string;
  duration: DurationFilter;
  density: DensityFilter;
  search: string;
}

export interface DensityBandDef {
  key: Exclude<DensityFilter, 'all' | 'unspecified'>;
  label: string;
  playNote: string;
  match: (paxPerCourt: number) => boolean;
}

export interface DensityBreakdownRow {
  key: Exclude<DensityFilter, 'all' | 'unspecified'>;
  label: string;
  playNote: string;
  count: number;
  share: number;
  gameCount: number;
  medianNominalRate: number | null;
  medianEffectiveRate: number | null;
  medianEffectiveHours: number | null;
}

export interface DensityBreakdownSummary {
  rows: DensityBreakdownRow[];
  taggedCount: number;
  untaggedCount: number;
}

export interface DurationBandDef {
  key: Exclude<DurationFilter, 'all'>;
  label: string;
  match: (v: number) => boolean;
}

export interface DurationBreakdownRow {
  key: Exclude<DurationFilter, 'all'>;
  label: string;
  count: number;
  share: number;
  medianFee: number | null;
  medianRate: number | null;
}

export interface BandDef {
  key: string;
  label: string;
  match: (v: number) => boolean;
}

export interface BandCount {
  key: string;
  label: string;
  count: number;
  share: number;
}

export interface SkillBreakdownRow {
  tier: string;
  shortLabel: string;
  count: number;
  share: number;
  medianFee: number | null;
  medianRate: number | null;
}

export interface GeoTopRow {
  name: string;
  count: number;
  medianFee: number | null;
  medianRate: number | null;
}

export interface DrilldownTarget {
  type: DrilldownType;
  value: string;
  label: string;
}

export type TimeBucketKey = 'morning' | 'afternoon' | 'evening';

export interface TimeBucketDef {
  key: TimeBucketKey;
  label: string;
  shortLabel: string;
  rangeLabel: string;
  match: (hour24: number) => boolean;
}

export interface DayTimeCell {
  cellKey: string;
  rowKey: string;
  rowLabel: string;
  bucketKey: TimeBucketKey;
  bucketLabel: string;
  count: number;
  pricedCount: number;
  medianRate: number | null;
  medianFee: number | null;
  share: number;
}

export interface DayTimeRow {
  rowKey: string;
  rowLabel: string;
  subLabel?: string;
  totalCount: number;
  cells: DayTimeCell[];
}

export interface DayTimeGrid {
  mode: WindowMode;
  columns: TimeBucketDef[];
  rows: DayTimeRow[];
  maxCount: number;
  totalCount: number;
}

export const SKILL_ORDER: readonly string[] = [
  'Open / All Levels / Unspecified',
  'Beginner (<2.5)',
  'Low Intermediate (2.5–2.99)',
  'Intermediate (3.0–3.49)',
  'Advanced (3.5+)',
];

export const SKILL_SHORT: Record<string, string> = {
  'Open / All Levels / Unspecified': 'Open / Unspec.',
  'Beginner (<2.5)': 'Beginner (<2.5)',
  'Low Intermediate (2.5–2.99)': 'Low Int. (2.5–2.99)',
  'Intermediate (3.0–3.49)': 'Interm. (3.0–3.49)',
  'Advanced (3.5+)': 'Advanced (3.5+)',
};

export const FORMAT_ORDER: readonly string[] = [
  'Social',
  'King Court',
  'DUPR-Rated',
  'Drilling',
  'Coaching',
];

export const SESSION_BANDS: readonly BandDef[] = [
  { key: '<20', label: '<20', match: (v) => v < 20 },
  { key: '20-24', label: '20–24', match: (v) => v >= 20 && v < 25 },
  { key: '25-29', label: '25–29', match: (v) => v >= 25 && v < 30 },
  { key: '30-34', label: '30–34', match: (v) => v >= 30 && v < 35 },
  { key: '35-39', label: '35–39', match: (v) => v >= 35 && v < 40 },
  { key: '40+', label: '40+', match: (v) => v >= 40 },
];

export const HOURLY_BANDS: readonly BandDef[] = [
  { key: '<8', label: '<8', match: (v) => v < 8 },
  { key: '8-10', label: '8–10', match: (v) => v >= 8 && v < 10 },
  { key: '10-12', label: '10–12', match: (v) => v >= 10 && v < 12 },
  { key: '12-15', label: '12–15', match: (v) => v >= 12 && v < 15 },
  { key: '15+', label: '15+', match: (v) => v >= 15 },
];

export const DURATION_BANDS: readonly DurationBandDef[] = [
  { key: '<=1.5h', label: '≤1.5h', match: (h) => h <= 1.5 },
  { key: '2h', label: '2h', match: (h) => h > 1.5 && h <= 2.25 },
  { key: '2.5h', label: '2.5h', match: (h) => h > 2.25 && h <= 2.75 },
  { key: '3h', label: '3h', match: (h) => h > 2.75 && h <= 3.25 },
  { key: '3.5h', label: '3.5h', match: (h) => h > 3.25 && h <= 3.75 },
  { key: '4h+', label: '4h+', match: (h) => h > 3.75 },
];

export const DENSITY_BANDS: readonly DensityBandDef[] = [
  { key: '<=5', label: '≤5/ct', playNote: '80–100% play', match: (p) => p <= 5.4 },
  { key: '6', label: '6/ct', playNote: '67% · Play 2 Sit 1', match: (p) => p > 5.4 && p <= 6.4 },
  { key: '7', label: '7/ct', playNote: '57% · Balanced', match: (p) => p > 6.4 && p <= 7.4 },
  { key: '8', label: '8/ct', playNote: '50% · Play 1 Sit 1', match: (p) => p > 7.4 && p <= 8.4 },
  { key: '9+', label: '9+/ct', playNote: '≤44% · Crowded', match: (p) => p > 8.4 },
];

export function formatPaxPerCourt(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  const rounded = Math.round(val * 10) / 10;
  return `${Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1)}/ct`;
}

export const TIME_BUCKETS: readonly TimeBucketDef[] = [
  {
    key: 'morning',
    label: 'Morning (<12pm)',
    shortLabel: 'Morning',
    rangeLabel: '<12pm',
    match: (h) => h < 12,
  },
  {
    key: 'afternoon',
    label: 'Afternoon (12–6pm)',
    shortLabel: 'Afternoon',
    rangeLabel: '12–6pm',
    match: (h) => h >= 12 && h < 18,
  },
  {
    key: 'evening',
    label: 'Evening (6pm+)',
    shortLabel: 'Evening',
    rangeLabel: '6pm+',
    match: (h) => h >= 18,
  },
];

const PRIMARY_DATES = ['2026-12-17', '2026-12-18', '2026-12-19', '2026-12-20'] as const;
const WEEKDAY_KEYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;
const UTC_DAY_TO_WEEKDAY: Record<number, (typeof WEEKDAY_KEYS)[number]> = {
  0: 'Sun',
  1: 'Mon',
  2: 'Tue',
  3: 'Wed',
  4: 'Thu',
  5: 'Fri',
  6: 'Sat',
};
const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function round2(val: number | null | undefined): number | null {
  if (val === null || val === undefined || !Number.isFinite(val)) return null;
  return Math.round((val + Number.EPSILON) * 100) / 100;
}

export function linearPercentile(sortedVals: number[], q: number): number | null {
  const n = sortedVals.length;
  if (n === 0) return null;
  if (n === 1) return sortedVals[0];
  const pos = q * (n - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sortedVals[lo];
  const frac = pos - lo;
  return sortedVals[lo] * (1 - frac) + sortedVals[hi] * frac;
}

export function computeNumericStats(
  totalCount: number,
  rawValues: Array<number | null | undefined>
): NumericStats {
  const vals: number[] = [];
  for (let i = 0; i < rawValues.length; i++) {
    const v = rawValues[i];
    if (typeof v === 'number' && Number.isFinite(v)) {
      vals.push(v);
    }
  }
  vals.sort((a, b) => a - b);
  const pricedCount = vals.length;
  if (pricedCount === 0) {
    return {
      count: totalCount,
      priced_count: 0,
      mean: null,
      median: null,
      p25: null,
      p75: null,
      min: null,
      max: null,
    };
  }
  let sum = 0;
  for (let j = 0; j < pricedCount; j++) {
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
    max: round2(vals[pricedCount - 1]),
  };
}

export function formatMyr(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  return 'RM ' + val.toFixed(2);
}

export function formatNum(val: number | null | undefined, decimals = 2): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  return val.toFixed(decimals);
}

export function matchesWindow(meet: MeetRecord, winKey: WindowMode | string): boolean {
  if (winKey === 'primary') return meet.window_bucket === 'target_4day';
  if (winKey === 'benchmark') {
    return meet.window_bucket === 'benchmark_upcoming' || meet.window_bucket === 'benchmark_recent';
  }
  return true;
}

export function filterMeets(meets: MeetRecord[], filters: Partial<FilterState>): MeetRecord[] {
  const win = filters.window || 'primary';
  const region = filters.region || 'all';
  const excludeCoaching = Boolean(filters.excludeCoaching);
  const format = filters.format || 'all';
  const skill = filters.skill || 'all';
  const duration = filters.duration || 'all';
  const durationBand =
    duration !== 'all' ? DURATION_BANDS.find((b) => b.key === duration) ?? null : null;
  const density = filters.density || 'all';
  const densityBand =
    density !== 'all' && density !== 'unspecified'
      ? DENSITY_BANDS.find((b) => b.key === density) ?? null
      : null;
  const search = (filters.search || '').trim().toLowerCase();

  return meets.filter((m) => {
    if (!matchesWindow(m, win)) return false;
    if (region !== 'all' && m.region !== region) return false;
    if (excludeCoaching && m.is_coaching_or_drill) return false;
    if (format !== 'all' && m.primary_format !== format) return false;
    if (skill !== 'all' && m.skill_bucket !== skill) return false;
    if (durationBand) {
      if (typeof m.hours !== 'number' || !Number.isFinite(m.hours) || !durationBand.match(m.hours)) {
        return false;
      }
    }
    if (density === 'unspecified') {
      if (typeof m.pax_per_court === 'number' && Number.isFinite(m.pax_per_court)) {
        return false;
      }
    } else if (densityBand) {
      if (
        typeof m.pax_per_court !== 'number' ||
        !Number.isFinite(m.pax_per_court) ||
        !densityBand.match(m.pax_per_court)
      ) {
        return false;
      }
    }
    if (search) {
      const hay = [
        m.title || '',
        m.venue || '',
        m.club || '',
        m.sub_area || '',
        m.dupr || '',
        m.code || '',
      ]
        .join(' ')
        .toLowerCase();
      if (hay.indexOf(search) === -1) return false;
    }
    return true;
  });
}

function skillRank(bucket: string): number {
  const idx = SKILL_ORDER.indexOf(bucket);
  return idx === -1 ? 99 : idx;
}

function compareNullableNumbers(
  a: number | null | undefined,
  b: number | null | undefined,
  asc: boolean
): number {
  const aNull = a === null || a === undefined || !Number.isFinite(a);
  const bNull = b === null || b === undefined || !Number.isFinite(b);
  if (aNull && bNull) return 0;
  if (aNull) return 1;
  if (bNull) return -1;
  return asc ? (a as number) - (b as number) : (b as number) - (a as number);
}

export function sortMeets(meets: MeetRecord[], sortKey: SortKey | string): MeetRecord[] {
  const copy = meets.slice();
  copy.sort((a, b) => {
    if (sortKey === 'date_asc' || sortKey === 'date_desc') {
      const da =
        (a.date || '9999-99-99') +
        ' ' +
        String(a.start_hour_24 !== null && a.start_hour_24 !== undefined ? a.start_hour_24 : 99).padStart(5, '0');
      const db =
        (b.date || '9999-99-99') +
        ' ' +
        String(b.start_hour_24 !== null && b.start_hour_24 !== undefined ? b.start_hour_24 : 99).padStart(5, '0');
      const cmp = da < db ? -1 : da > db ? 1 : 0;
      if (cmp !== 0) return sortKey === 'date_asc' ? cmp : -cmp;
      return (a.code || '').localeCompare(b.code || '');
    }
    if (sortKey === 'fee_asc') {
      const f1 = compareNullableNumbers(a.fee_myr, b.fee_myr, true);
      if (f1 !== 0) return f1;
    } else if (sortKey === 'fee_desc') {
      const f2 = compareNullableNumbers(a.fee_myr, b.fee_myr, false);
      if (f2 !== 0) return f2;
    } else if (sortKey === 'rate_asc') {
      const r1 = compareNullableNumbers(a.rate_per_hour_myr, b.rate_per_hour_myr, true);
      if (r1 !== 0) return r1;
    } else if (sortKey === 'rate_desc') {
      const r2 = compareNullableNumbers(a.rate_per_hour_myr, b.rate_per_hour_myr, false);
      if (r2 !== 0) return r2;
    } else if (sortKey === 'eff_rate_asc') {
      const e1 = compareNullableNumbers(
        a.effective_rate_per_hour_myr,
        b.effective_rate_per_hour_myr,
        true
      );
      if (e1 !== 0) return e1;
    } else if (sortKey === 'eff_rate_desc') {
      const e2 = compareNullableNumbers(
        a.effective_rate_per_hour_myr,
        b.effective_rate_per_hour_myr,
        false
      );
      if (e2 !== 0) return e2;
    } else if (sortKey === 'duration_asc') {
      const h1 = compareNullableNumbers(a.hours, b.hours, true);
      if (h1 !== 0) return h1;
    } else if (sortKey === 'duration_desc') {
      const h2 = compareNullableNumbers(a.hours, b.hours, false);
      if (h2 !== 0) return h2;
    } else if (sortKey === 'skill_asc' || sortKey === 'skill_desc') {
      const sCmp = skillRank(a.skill_bucket) - skillRank(b.skill_bucket);
      if (sCmp !== 0) return sortKey === 'skill_asc' ? sCmp : -sCmp;
    }
    return (a.date || '').localeCompare(b.date || '') || (a.code || '').localeCompare(b.code || '');
  });
  return copy;
}

function buildBands(
  meets: MeetRecord[],
  valueField: 'fee_myr' | 'rate_per_hour_myr',
  bands: readonly BandDef[]
): BandCount[] {
  const counts = bands.map(() => 0);
  let totalPriced = 0;
  for (let i = 0; i < meets.length; i++) {
    const val = meets[i][valueField];
    if (typeof val !== 'number' || !Number.isFinite(val)) continue;
    totalPriced += 1;
    for (let b = 0; b < bands.length; b++) {
      if (bands[b].match(val)) {
        counts[b] += 1;
        break;
      }
    }
  }
  return bands.map((band, idx) => ({
    key: band.key,
    label: band.label,
    count: counts[idx],
    share: totalPriced > 0 ? (round2((counts[idx] / totalPriced) * 100) ?? 0) : 0,
  }));
}

export function buildSessionBands(meets: MeetRecord[]): BandCount[] {
  return buildBands(meets, 'fee_myr', SESSION_BANDS);
}

export function buildHourlyBands(meets: MeetRecord[]): BandCount[] {
  return buildBands(meets, 'rate_per_hour_myr', HOURLY_BANDS);
}

export function buildDurationBreakdown(meets: MeetRecord[]): DurationBreakdownRow[] {
  const withHours = meets.filter(
    (m) => typeof m.hours === 'number' && Number.isFinite(m.hours)
  );
  const totalWithHours = withHours.length;
  return DURATION_BANDS.map((band) => {
    const subset = withHours.filter((m) => band.match(m.hours as number));
    const feeStats = computeNumericStats(
      subset.length,
      subset.map((m) => m.fee_myr)
    );
    const rateStats = computeNumericStats(
      subset.length,
      subset.map((m) => m.rate_per_hour_myr)
    );
    return {
      key: band.key,
      label: band.label,
      count: subset.length,
      share: totalWithHours > 0 ? (round2((subset.length / totalWithHours) * 100) ?? 0) : 0,
      medianFee: feeStats.median,
      medianRate: rateStats.median,
    };
  });
}

export function buildDensityBreakdown(meets: MeetRecord[]): DensityBreakdownSummary {
  const tagged = meets.filter(
    (m) => typeof m.pax_per_court === 'number' && Number.isFinite(m.pax_per_court)
  );
  const taggedCount = tagged.length;
  const untaggedCount = meets.length - taggedCount;

  const rows: DensityBreakdownRow[] = DENSITY_BANDS.map((band) => {
    const subset = tagged.filter((m) => band.match(m.pax_per_court as number));
    const gameSubset = subset.filter(
      (m) =>
        m.primary_format === 'Social' ||
        m.primary_format === 'King Court' ||
        m.primary_format === 'DUPR-Rated'
    );
    const nomStats = computeNumericStats(
      gameSubset.length,
      gameSubset.map((m) => m.rate_per_hour_myr)
    );
    const effStats = computeNumericStats(
      gameSubset.length,
      gameSubset.map((m) => m.effective_rate_per_hour_myr)
    );
    const effHrsStats = computeNumericStats(
      gameSubset.length,
      gameSubset.map((m) => m.effective_play_hours)
    );

    return {
      key: band.key,
      label: band.label,
      playNote: band.playNote,
      count: subset.length,
      share: taggedCount > 0 ? (round2((subset.length / taggedCount) * 100) ?? 0) : 0,
      gameCount: gameSubset.length,
      medianNominalRate: nomStats.median,
      medianEffectiveRate: effStats.median,
      medianEffectiveHours: effHrsStats.median,
    };
  });

  return { rows, taggedCount, untaggedCount };
}

export function buildSkillBreakdown(meets: MeetRecord[]): SkillBreakdownRow[] {
  const total = meets.length;
  return SKILL_ORDER.map((tier) => {
    const subset = meets.filter((m) => m.skill_bucket === tier);
    const feeStats = computeNumericStats(
      subset.length,
      subset.map((m) => m.fee_myr)
    );
    const rateStats = computeNumericStats(
      subset.length,
      subset.map((m) => m.rate_per_hour_myr)
    );
    return {
      tier,
      shortLabel: SKILL_SHORT[tier] || tier,
      count: subset.length,
      share: total > 0 ? (round2((subset.length / total) * 100) ?? 0) : 0,
      medianFee: feeStats.median,
      medianRate: rateStats.median,
    };
  });
}

export function buildGeoTop(
  meets: MeetRecord[],
  field: 'sub_area' | 'venue',
  limit = 10
): GeoTopRow[] {
  const groups: Record<string, MeetRecord[]> = {};
  for (let i = 0; i < meets.length; i++) {
    let rawName = (meets[i][field] || '').trim();
    if (!rawName) rawName = 'Unspecified';
    if (!groups[rawName]) groups[rawName] = [];
    groups[rawName].push(meets[i]);
  }
  const list: GeoTopRow[] = Object.keys(groups).map((name) => {
    const subset = groups[name];
    const rateStats = computeNumericStats(
      subset.length,
      subset.map((m) => m.rate_per_hour_myr)
    );
    const feeStats = computeNumericStats(
      subset.length,
      subset.map((m) => m.fee_myr)
    );
    return {
      name,
      count: subset.length,
      medianFee: feeStats.median,
      medianRate: rateStats.median,
    };
  });
  list.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  return list.slice(0, limit);
}

export function getTimeBucketKey(hour24: number | null | undefined): TimeBucketKey | null {
  if (typeof hour24 !== 'number' || !Number.isFinite(hour24)) return null;
  for (let i = 0; i < TIME_BUCKETS.length; i++) {
    if (TIME_BUCKETS[i].match(hour24)) return TIME_BUCKETS[i].key;
  }
  return null;
}

export function getWeekdayKey(dateStr: string | null | undefined): (typeof WEEKDAY_KEYS)[number] | null {
  if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return null;
  const d = new Date(dateStr + 'T00:00:00Z');
  if (Number.isNaN(d.getTime())) return null;
  return UTC_DAY_TO_WEEKDAY[d.getUTCDay()] || null;
}

function formatDateRowLabel(dateStr: string): { label: string; subLabel: string } {
  const d = new Date(dateStr + 'T00:00:00Z');
  if (Number.isNaN(d.getTime())) return { label: dateStr, subLabel: '' };
  const dow = UTC_DAY_TO_WEEKDAY[d.getUTCDay()] || '';
  const month = MONTH_SHORT[d.getUTCMonth()] || '';
  const day = d.getUTCDate();
  return {
    label: `${dow} ${month} ${day}`,
    subLabel: dateStr,
  };
}

export function buildDayTimeGrid(meets: MeetRecord[], windowMode: WindowMode): DayTimeGrid {
  const isPrimary = windowMode === 'primary';
  let rowSpecs: Array<{ rowKey: string; rowLabel: string; subLabel?: string }>;

  if (isPrimary) {
    const extraDates = Array.from(
      new Set(
        meets
          .map((m) => m.date)
          .filter((d): d is string => Boolean(d) && !(PRIMARY_DATES as readonly string[]).includes(d))
      )
    ).sort();
    const dates = [...PRIMARY_DATES, ...extraDates];
    rowSpecs = dates.map((d) => {
      const formatted = formatDateRowLabel(d);
      return {
        rowKey: d,
        rowLabel: formatted.label,
        subLabel: formatted.subLabel,
      };
    });
  } else {
    rowSpecs = WEEKDAY_KEYS.map((dow) => ({
      rowKey: dow,
      rowLabel: dow,
      subLabel: dow === 'Sat' || dow === 'Sun' ? 'Weekend' : 'Weekday',
    }));
  }

  const bucketsByCell: Record<string, MeetRecord[]> = {};
  let totalInGrid = 0;

  for (let i = 0; i < meets.length; i++) {
    const m = meets[i];
    const bucketKey = getTimeBucketKey(m.start_hour_24);
    if (!bucketKey) continue;
    const rowKey = isPrimary ? m.date : getWeekdayKey(m.date);
    if (!rowKey) continue;
    const cellKey = `${isPrimary ? 'date' : 'dow'}:${rowKey}|${bucketKey}`;
    if (!bucketsByCell[cellKey]) bucketsByCell[cellKey] = [];
    bucketsByCell[cellKey].push(m);
    totalInGrid += 1;
  }

  let maxCount = 0;
  const rows: DayTimeRow[] = rowSpecs.map((spec) => {
    let rowTotal = 0;
    const cells: DayTimeCell[] = TIME_BUCKETS.map((bucket) => {
      const cellKey = `${isPrimary ? 'date' : 'dow'}:${spec.rowKey}|${bucket.key}`;
      const subset = bucketsByCell[cellKey] || [];
      const count = subset.length;
      rowTotal += count;
      if (count > maxCount) maxCount = count;

      const feeStats = computeNumericStats(
        count,
        subset.map((m) => m.fee_myr)
      );
      const rateStats = computeNumericStats(
        count,
        subset.map((m) => m.rate_per_hour_myr)
      );

      return {
        cellKey,
        rowKey: spec.rowKey,
        rowLabel: spec.rowLabel,
        bucketKey: bucket.key,
        bucketLabel: bucket.label,
        count,
        pricedCount: rateStats.priced_count,
        medianRate: rateStats.median,
        medianFee: feeStats.median,
        share: totalInGrid > 0 ? (round2((count / totalInGrid) * 100) ?? 0) : 0,
      };
    });

    return {
      rowKey: spec.rowKey,
      rowLabel: spec.rowLabel,
      subLabel: spec.subLabel,
      totalCount: rowTotal,
      cells,
    };
  });

  return {
    mode: windowMode,
    columns: [...TIME_BUCKETS],
    rows,
    maxCount,
    totalCount: totalInGrid,
  };
}

function findBandByKey(bands: readonly BandDef[], key: string): BandDef | null {
  for (let i = 0; i < bands.length; i++) {
    if (bands[i].key === key) return bands[i];
  }
  return null;
}

export function filterByDrilldown(
  meets: MeetRecord[],
  drilldown: DrilldownTarget | null | undefined
): MeetRecord[] {
  if (!drilldown || !drilldown.type) return meets.slice();
  const { type, value } = drilldown;

  if (type === 'session_band') {
    const sBand = findBandByKey(SESSION_BANDS, value);
    if (!sBand) return [];
    return meets.filter(
      (m) => typeof m.fee_myr === 'number' && Number.isFinite(m.fee_myr) && sBand.match(m.fee_myr)
    );
  }
  if (type === 'hourly_band') {
    const hBand = findBandByKey(HOURLY_BANDS, value);
    if (!hBand) return [];
    return meets.filter(
      (m) =>
        typeof m.rate_per_hour_myr === 'number' &&
        Number.isFinite(m.rate_per_hour_myr) &&
        hBand.match(m.rate_per_hour_myr)
    );
  }
  if (type === 'duration_band') {
    const dBand = DURATION_BANDS.find((b) => b.key === value);
    if (!dBand) return [];
    return meets.filter(
      (m) => typeof m.hours === 'number' && Number.isFinite(m.hours) && dBand.match(m.hours)
    );
  }
  if (type === 'density_band') {
    if (value === 'unspecified') {
      return meets.filter(
        (m) => typeof m.pax_per_court !== 'number' || !Number.isFinite(m.pax_per_court)
      );
    }
    const pBand = DENSITY_BANDS.find((b) => b.key === value);
    if (!pBand) return [];
    return meets.filter(
      (m) =>
        typeof m.pax_per_court === 'number' &&
        Number.isFinite(m.pax_per_court) &&
        pBand.match(m.pax_per_court)
    );
  }
  if (type === 'skill') {
    return meets.filter((m) => m.skill_bucket === value);
  }
  if (type === 'region') {
    return meets.filter((m) => m.region === value);
  }
  if (type === 'sub_area') {
    return meets.filter((m) => ((m.sub_area || '').trim() || 'Unspecified') === value);
  }
  if (type === 'venue') {
    return meets.filter((m) => ((m.venue || '').trim() || 'Unspecified') === value);
  }
  if (type === 'day_type') {
    return meets.filter((m) => m.day_type === value);
  }
  if (type === 'format') {
    return meets.filter((m) => m.primary_format === value);
  }
  if (type === 'day_time') {
    const parts = value.split('|');
    if (parts.length !== 2) return [];
    const [rowPart, bucketPart] = parts;
    const colonIdx = rowPart.indexOf(':');
    if (colonIdx === -1) return [];
    const kind = rowPart.slice(0, colonIdx);
    const targetRow = rowPart.slice(colonIdx + 1);
    return meets.filter((m) => {
      const bucket = getTimeBucketKey(m.start_hour_24);
      if (bucket !== bucketPart) return false;
      if (kind === 'date') return m.date === targetRow;
      if (kind === 'dow') return getWeekdayKey(m.date) === targetRow;
      return false;
    });
  }
  return meets.slice();
}

function csvCell(val: unknown): string {
  const s = val === null || val === undefined ? '' : String(val);
  if (/[",\r\n]/.test(s)) {
    return '"' + s.replace(/"/g, '""') + '"';
  }
  return s;
}

export function buildCsvContent(meetsList: MeetRecord[]): string {
  const headers = [
    'code',
    'reclub_url',
    'window_bucket',
    'date',
    'day_type',
    'time',
    'peak_window',
    'hours',
    'region',
    'sub_area',
    'venue',
    'club',
    'title',
    'primary_format',
    'is_coaching_or_drill',
    'skill_bucket',
    'dupr',
    'fee_myr',
    'rate_per_hour_myr',
  ];
  const lines = [headers.join(',')];
  for (let i = 0; i < meetsList.length; i++) {
    const m = meetsList[i];
    const row = [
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
      m.rate_per_hour_myr,
    ].map(csvCell);
    lines.push(row.join(','));
  }
  return '\uFEFF' + lines.join('\r\n');
}

export function downloadCsv(meetsList: MeetRecord[], filename: string): void {
  if (!meetsList || !meetsList.length) return;
  const content = buildCsvContent(meetsList);
  const blob = new Blob([content], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
