import React from 'react';
import { MapPin } from 'lucide-react';
import { Card } from '../tremor/Card';
import { Badge } from '../tremor/Badge';
import {
  computeNumericStats,
  formatNum,
  type DrilldownTarget,
  type MeetRecord,
} from '../../lib/analytics';

export interface GeoMapSectionProps {
  meets: MeetRecord[];
  theme: 'light' | 'dark';
  onDrilldown: (target: DrilldownTarget) => void;
}

interface LeafletCircleMarker {
  bindTooltip: (content: string) => LeafletCircleMarker;
  on: (event: string, handler: () => void) => LeafletCircleMarker;
  addTo: (layer: LeafletLayerGroup) => LeafletCircleMarker;
}

interface LeafletLayerGroup {
  clearLayers: () => void;
  addTo: (map: LeafletMap) => LeafletLayerGroup;
}

interface LeafletTileLayer {
  addTo: (map: LeafletMap) => LeafletTileLayer;
  remove: () => void;
}

interface LeafletMap {
  setView: (center: [number, number], zoom: number) => LeafletMap;
  remove: () => void;
}

interface LeafletStatic {
  map: (el: HTMLElement, opts?: Record<string, unknown>) => LeafletMap;
  tileLayer: (url: string, opts?: Record<string, unknown>) => LeafletTileLayer;
  layerGroup: () => LeafletLayerGroup;
  circleMarker: (latlng: [number, number], opts?: Record<string, unknown>) => LeafletCircleMarker;
}

declare global {
  interface Window {
    L?: LeafletStatic;
  }
}

interface VenueCluster {
  venue: string;
  subArea: string;
  region: string;
  lat: number;
  lng: number;
  coordSource: string;
  count: number;
  medianRate: number | null;
  medianFee: number | null;
}

const HEATMAP_COLS = [
  { key: 'Weekday Morning', short: 'Wkday AM', dayType: 'Weekday', slot: 'AM' },
  { key: 'Weekday Afternoon', short: 'Wkday PM', dayType: 'Weekday', slot: 'PM' },
  { key: 'Weekday Evening', short: 'Wkday Eve', dayType: 'Weekday', slot: 'Eve' },
  { key: 'Weekend Morning', short: 'Wkend AM', dayType: 'Weekend', slot: 'AM' },
  { key: 'Weekend Afternoon', short: 'Wkend PM', dayType: 'Weekend', slot: 'PM' },
  { key: 'Weekend Evening', short: 'Wkend Eve', dayType: 'Weekend', slot: 'Eve' },
] as const;

function getTimeSlot(hour24: number | null): 'AM' | 'PM' | 'Eve' | null {
  if (hour24 === null || !Number.isFinite(hour24)) return null;
  if (hour24 < 12) return 'AM';
  if (hour24 < 18) return 'PM';
  return 'Eve';
}

function getRateColor(rate: number | null): string {
  if (rate === null) return '#64748b';
  if (rate < 8) return '#10b981';
  if (rate < 11) return '#f59e0b';
  return '#f43f5e';
}

function getCellTone(rate: number | null): string {
  if (rate === null) {
    return 'bg-gray-50 text-gray-600 dark:bg-gray-800/60 dark:text-gray-300';
  }
  if (rate < 8) {
    return 'bg-emerald-50 text-emerald-800 dark:bg-emerald-500/15 dark:text-emerald-300';
  }
  if (rate < 11) {
    return 'bg-amber-50 text-amber-800 dark:bg-amber-500/15 dark:text-amber-300';
  }
  return 'bg-rose-50 text-rose-800 dark:bg-rose-500/15 dark:text-rose-300';
}

export const GeoMapSection: React.FC<GeoMapSectionProps> = ({
  meets,
  theme,
  onDrilldown,
}) => {
  const mapContainerRef = React.useRef<HTMLDivElement | null>(null);
  const mapInstanceRef = React.useRef<LeafletMap | null>(null);
  const tileLayerRef = React.useRef<LeafletTileLayer | null>(null);
  const markerLayerRef = React.useRef<LeafletLayerGroup | null>(null);
  const onDrilldownRef = React.useRef(onDrilldown);
  onDrilldownRef.current = onDrilldown;

  const [leafletMissing, setLeafletMissing] = React.useState(false);

  const venueClusters = React.useMemo<VenueCluster[]>(() => {
    const byVenue = new Map<string, MeetRecord[]>();
    for (const m of meets) {
      if (m.latitude == null || m.longitude == null) continue;
      const key = `${m.venue}__${m.sub_area}`;
      const list = byVenue.get(key);
      if (list) list.push(m);
      else byVenue.set(key, [m]);
    }

    const clusters: VenueCluster[] = [];
    for (const items of byVenue.values()) {
      const first = items[0];
      if (first.latitude == null || first.longitude == null) continue;
      const rateStats = computeNumericStats(
        items.length,
        items.map((x) => x.rate_per_hour_myr)
      );
      const feeStats = computeNumericStats(
        items.length,
        items.map((x) => x.fee_myr)
      );
      clusters.push({
        venue: first.venue,
        subArea: first.sub_area,
        region: first.region,
        lat: first.latitude,
        lng: first.longitude,
        coordSource: first.coord_source || 'centroid',
        count: items.length,
        medianRate: rateStats.median,
        medianFee: feeStats.median,
      });
    }
    clusters.sort((a, b) => b.count - a.count || a.venue.localeCompare(b.venue));
    return clusters;
  }, [meets]);

  const heatmapRows = React.useMemo(() => {
    const byArea = new Map<string, MeetRecord[]>();
    for (const m of meets) {
      const area = m.sub_area || 'Unspecified';
      const list = byArea.get(area);
      if (list) list.push(m);
      else byArea.set(area, [m]);
    }

    return Array.from(byArea.entries())
      .sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))
      .slice(0, 14)
      .map(([subArea, items]) => {
        const overallRate = computeNumericStats(
          items.length,
          items.map((x) => x.rate_per_hour_myr)
        );
        const cells = HEATMAP_COLS.map((col) => {
          const cellItems = items.filter(
            (x) => x.day_type === col.dayType && getTimeSlot(x.start_hour_24) === col.slot
          );
          const cellRate = computeNumericStats(
            cellItems.length,
            cellItems.map((x) => x.rate_per_hour_myr)
          );
          return {
            colKey: col.key,
            count: cellItems.length,
            medianRate: cellRate.median,
          };
        });
        return {
          subArea,
          region: items[0]?.region === 'KL City' ? 'KL' : 'Selangor',
          total: items.length,
          medianRate: overallRate.median,
          cells,
        };
      });
  }, [meets]);

  // Initialize Leaflet map once
  React.useEffect(() => {
    const el = mapContainerRef.current;
    if (!el) return;
    if (typeof window === 'undefined' || !window.L) {
      setLeafletMissing(true);
      return;
    }
    setLeafletMissing(false);
    if (!mapInstanceRef.current) {
      const L = window.L;
      const map = L.map(el, { preferCanvas: true }).setView([3.115, 101.645], 11);
      mapInstanceRef.current = map;
      markerLayerRef.current = L.layerGroup().addTo(map);
    }

    return () => {
      if (mapInstanceRef.current) {
        mapInstanceRef.current.remove();
        mapInstanceRef.current = null;
        tileLayerRef.current = null;
        markerLayerRef.current = null;
      }
    };
  }, []);

  // Update basemap tile layer on theme change
  React.useEffect(() => {
    const map = mapInstanceRef.current;
    if (!map || !window.L) return;
    if (tileLayerRef.current) {
      tileLayerRef.current.remove();
      tileLayerRef.current = null;
    }
    const tileUrl =
      theme === 'dark'
        ? 'https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png'
        : 'https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png';

    tileLayerRef.current = window.L.tileLayer(tileUrl, {
      attribution: '&copy; OpenStreetMap &copy; CARTO',
      maxZoom: 18,
    }).addTo(map);
  }, [theme]);

  // Sync venue bubble markers
  React.useEffect(() => {
    const layer = markerLayerRef.current;
    if (!layer || !window.L) return;
    const L = window.L;
    layer.clearLayers();

    for (const v of venueClusters) {
      const color = getRateColor(v.medianRate);
      const radius = Math.min(20, 5.5 + Math.sqrt(v.count) * 2.8);
      const rateText = v.medianRate !== null ? `RM ${formatNum(v.medianRate, 2)}/hr` : 'Unpriced';
      const feeText = v.medianFee !== null ? `RM ${formatNum(v.medianFee, 0)}/sess` : 'N/A';

      const marker = L.circleMarker([v.lat, v.lng], {
        radius,
        color,
        fillColor: color,
        fillOpacity: 0.55,
        weight: v.coordSource === 'venue_gps' ? 2 : 1,
      });
      marker.bindTooltip(
        `${v.venue} (${v.subArea}) · ${v.count} game${v.count === 1 ? '' : 's'} · ${rateText} · ${feeText}`
      );
      marker.on('click', () => {
        onDrilldownRef.current({
          type: 'venue',
          value: v.venue,
          label: v.venue,
        });
      });
      marker.addTo(layer);
    }
  }, [venueClusters]);

  return (
    <section
      aria-label="Geographic supply map and sub-area pricing heatmap"
      className="grid grid-cols-1 gap-4 lg:grid-cols-12"
    >
      <Card className="lg:col-span-6">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <MapPin className="h-4 w-4 text-blue-600 dark:text-blue-400" aria-hidden="true" />
            <div>
              <h2 className="text-sm font-semibold text-gray-900 dark:text-gray-50">
                Greater KL Venue Supply &amp; Price Map
              </h2>
              <p className="text-xs text-gray-500 dark:text-gray-400">
                Bubble size = games · Click any venue pin to inspect sessions
              </p>
            </div>
          </div>
          <Badge variant="neutral">{venueClusters.length} mapped venues</Badge>
        </div>

        {leafletMissing ? (
          <div className="flex h-[380px] items-center justify-center rounded-lg border border-dashed border-gray-300 bg-gray-50 p-4 text-center text-xs text-gray-500 dark:border-gray-700 dark:bg-gray-950 dark:text-gray-400">
            Interactive map tiles unavailable (Leaflet script blocked or offline). Use the Sub-Area heatmap alongside to drill down.
          </div>
        ) : (
          <div
            ref={mapContainerRef}
            className="h-[380px] w-full overflow-hidden rounded-lg border border-gray-200 dark:border-gray-800"
          />
        )}

        <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-gray-500 dark:text-gray-400">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-full bg-emerald-500" />
            &lt; RM 8/hr
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-full bg-amber-500" />
            RM 8–11/hr
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-full bg-rose-500" />
            RM 11+/hr
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-full bg-slate-500" />
            Unpriced
          </span>
        </div>
      </Card>

      <Card className="lg:col-span-6">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-gray-900 dark:text-gray-50">
              Sub-Area × Time-Slot Heatmap
            </h2>
            <p className="text-xs text-gray-500 dark:text-gray-400">
              Top sub-areas by volume with median RM/hr · Click area to drill down
            </p>
          </div>
          <Badge variant="neutral">Top {heatmapRows.length} areas</Badge>
        </div>

        <div className="max-h-[412px] overflow-x-auto overflow-y-auto">
          <table className="w-full border-collapse text-left text-xs">
            <thead className="sticky top-0 z-10 bg-white dark:bg-gray-900">
              <tr className="border-b border-gray-200 text-[11px] uppercase tracking-wider text-gray-500 dark:border-gray-800 dark:text-gray-400">
                <th className="py-2 pr-2 font-medium">Sub-Area</th>
                <th className="px-1.5 py-2 text-right font-medium">Tot</th>
                {HEATMAP_COLS.map((c) => (
                  <th key={c.key} className="px-1 py-2 text-center font-medium">
                    {c.short}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100 dark:divide-gray-800/70">
              {heatmapRows.length === 0 ? (
                <tr>
                  <td
                    colSpan={8}
                    className="py-8 text-center text-xs text-gray-500 dark:text-gray-400"
                  >
                    No sessions match current filters.
                  </td>
                </tr>
              ) : (
                heatmapRows.map((row) => (
                  <tr
                    key={row.subArea}
                    onClick={() =>
                      onDrilldown({
                        type: 'sub_area',
                        value: row.subArea,
                        label: row.subArea,
                      })
                    }
                    className="cursor-pointer transition-colors hover:bg-gray-50 dark:hover:bg-gray-800/50"
                  >
                    <td className="py-1.5 pr-2">
                      <div className="font-medium text-gray-900 dark:text-gray-100">
                        {row.subArea}
                      </div>
                      <div className="text-[10px] text-gray-500 dark:text-gray-400">
                        {row.region}
                        {row.medianRate !== null ? ` · RM ${formatNum(row.medianRate, 2)}/hr` : ''}
                      </div>
                    </td>
                    <td className="px-1.5 py-1.5 text-right font-mono font-semibold tabular-nums text-gray-900 dark:text-gray-100">
                      {row.total}
                    </td>
                    {row.cells.map((cell) => (
                      <td key={cell.colKey} className="p-0.5 text-center">
                        {cell.count === 0 ? (
                          <span className="block py-1.5 text-[11px] text-gray-300 dark:text-gray-700">
                            —
                          </span>
                        ) : (
                          <div
                            className={`rounded px-1 py-1 font-mono tabular-nums ${getCellTone(
                              cell.medianRate
                            )}`}
                          >
                            <div className="text-[11px] font-semibold leading-tight">
                              {cell.count}
                            </div>
                            <div className="text-[10px] leading-tight opacity-85">
                              {cell.medianRate !== null ? `RM${formatNum(cell.medianRate, 1)}` : '—'}
                            </div>
                          </div>
                        )}
                      </td>
                    ))}
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </Card>
    </section>
  );
};
