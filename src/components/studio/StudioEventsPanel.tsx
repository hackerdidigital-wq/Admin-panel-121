import React, { useCallback, useEffect, useState } from 'react';
import { Calendar, CheckCircle2, Plus, RefreshCw, Search, Trash2 } from 'lucide-react';
import { apiRequest } from '../../lib/api';
import {
  STUDIO_EVENT_CATEGORIES,
  STUDIO_EVENT_STATUSES,
  type StudioEventCategory,
  type StudioEventStatus,
} from '../../lib/zytrocoreStudio';
import { useAuth } from '../../contexts/AuthContext';
import { useToast } from '../common/Toast';

export interface StudioEventRow {
  id: number;
  eventUid: string;
  title: string;
  description: string;
  category: StudioEventCategory;
  status: StudioEventStatus;
  effectiveStatus: StudioEventStatus;
  schedulingMode: string;
  manualOverride: boolean;
  startsAt: string | null;
  endsAt: string | null;
  priority: number;
  themeKey: string;
  primaryColor: string;
  accentColor: string;
  badgeText: string;
  bannerTitle: string;
  bannerMessage: string;
  regionTag: string;
  rewardJson: Record<string, unknown>;
}

const CATEGORY_LABELS: Record<StudioEventCategory, string> = {
  indian_festival: 'Indian Festival',
  national_day: 'National Day',
  international_day: 'International Day',
  regional_event: 'Regional Event',
  seasonal_weather: 'Weather & Season',
  custom_event: 'Custom Event',
};

interface StudioEventsPanelProps {
  defaultCategory?: string;
  heading: string;
  subtitle: string;
  appId?: number | null;
}

export const StudioEventsPanel: React.FC<StudioEventsPanelProps> = ({
  defaultCategory = '',
  heading,
  subtitle,
  appId,
}) => {
  const { hasPerm } = useAuth();
  const { pushToast } = useToast();
  const canManage = hasPerm('apps.manage');

  const [events, setEvents] = useState<StudioEventRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [categoryFilter, setCategoryFilter] = useState<string>(defaultCategory);
  const [statusFilter, setStatusFilter] = useState<string>('');
  const [search, setSearch] = useState('');
  const [showCreate, setShowCreate] = useState(false);
  const [saving, setSaving] = useState(false);

  const [form, setForm] = useState({
    title: '',
    description: '',
    category: (defaultCategory || 'indian_festival') as StudioEventCategory,
    status: 'scheduled' as StudioEventStatus,
    schedulingMode: 'auto',
    manualOverride: false,
    startsAt: '',
    endsAt: '',
    primaryColor: '#FF4081',
    accentColor: '#FFD54F',
    badgeText: 'FESTIVAL',
    bannerTitle: '',
    bannerMessage: '',
    regionTag: 'india',
    rewardCoins: 100,
    rewardMixers: 1,
  });

  useEffect(() => {
    setCategoryFilter(defaultCategory);
    if (defaultCategory) {
      setForm((prev) => ({ ...prev, category: defaultCategory as StudioEventCategory }));
    }
  }, [defaultCategory]);

  const loadEvents = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams();
      if (appId) qs.set('appId', String(appId));
      if (categoryFilter) qs.set('category', categoryFilter);
      if (statusFilter) qs.set('status', statusFilter);
      if (search.trim()) qs.set('search', search.trim());
      const res = await apiRequest<{ data: StudioEventRow[] }>(`/studio/events?${qs.toString()}`);
      setEvents(res.data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load events.');
    } finally {
      setLoading(false);
    }
  }, [appId, categoryFilter, statusFilter, search]);

  useEffect(() => {
    void loadEvents();
  }, [loadEvents]);

  const handleLoadPresets = async () => {
    setSaving(true);
    try {
      const res = await apiRequest<{ inserted: number }>('/studio/events/seed-presets', {
        method: 'POST',
        body: JSON.stringify({ appId: appId ?? null }),
      });
      pushToast({
        type: 'success',
        title: res.inserted > 0 ? `Loaded ${res.inserted} preset events` : 'All presets already loaded',
        description:
          'Presets start in draft status across National, Festival, Regional, and Seasonal categories. Switch the category filter to view all.',
      });
      await loadEvents();
    } catch (err) {
      pushToast({ type: 'error', title: err instanceof Error ? err.message : 'Failed to load presets.' });
    } finally {
      setSaving(false);
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await apiRequest('/studio/events', {
        method: 'POST',
        body: JSON.stringify({
          appId: appId ?? null,
          title: form.title,
          description: form.description,
          category: form.category,
          status: form.status,
          schedulingMode: form.schedulingMode,
          manualOverride: form.manualOverride,
          startsAt: form.startsAt || null,
          endsAt: form.endsAt || null,
          primaryColor: form.primaryColor,
          accentColor: form.accentColor,
          badgeText: form.badgeText,
          bannerTitle: form.bannerTitle || form.title,
          bannerMessage: form.bannerMessage,
          regionTag: form.regionTag,
          rewardJson: {
            bonus_coins: Number(form.rewardCoins) || 0,
            bonus_mixers: Number(form.rewardMixers) || 0,
          },
        }),
      });
      pushToast({ type: 'success', title: 'Event saved to D1 calendar' });
      setShowCreate(false);
      setForm((prev) => ({
        ...prev,
        title: '',
        description: '',
        bannerTitle: '',
        bannerMessage: '',
        startsAt: '',
        endsAt: '',
      }));
      await loadEvents();
    } catch (err) {
      pushToast({ type: 'error', title: err instanceof Error ? err.message : 'Failed to save event.' });
    } finally {
      setSaving(false);
    }
  };

  const handleToggleOverride = async (ev: StudioEventRow, nextStatus: StudioEventStatus) => {
    try {
      await apiRequest(`/studio/events/${ev.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: nextStatus, manualOverride: true, schedulingMode: 'manual' }),
      });
      pushToast({ type: 'success', title: `Event set to ${nextStatus}` });
      await loadEvents();
    } catch (err) {
      pushToast({ type: 'error', title: err instanceof Error ? err.message : 'Update failed.' });
    }
  };

  const handleDelete = async (ev: StudioEventRow) => {
    try {
      await apiRequest(`/studio/events/${ev.id}`, { method: 'DELETE' });
      pushToast({ type: 'success', title: `Deleted "${ev.title}"` });
      await loadEvents();
    } catch (err) {
      pushToast({ type: 'error', title: err instanceof Error ? err.message : 'Delete failed.' });
    }
  };

  const formatDate = (iso: string | null) =>
    iso ? new Date(iso).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : 'Unscheduled';

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="font-display text-xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
            {heading}
          </h1>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">{subtitle}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void loadEvents()}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-200 px-3 text-xs font-medium whitespace-nowrap text-slate-700 hover:bg-slate-50 dark:border-slate-800 dark:text-slate-300 dark:hover:bg-slate-900"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh
          </button>
          {canManage && (
            <>
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleLoadPresets()}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-200 px-3 text-xs font-medium whitespace-nowrap text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-800 dark:text-slate-300 dark:hover:bg-slate-900"
              >
                <Calendar className="h-3.5 w-3.5" />
                Load India &amp; Season Presets
              </button>
              <button
                type="button"
                onClick={() => setShowCreate((v) => !v)}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 text-xs font-medium whitespace-nowrap text-white hover:bg-blue-700"
              >
                <Plus className="h-3.5 w-3.5" />
                New Event
              </button>
            </>
          )}
        </div>
      </div>

      <p className="rounded-lg border border-amber-500/30 bg-amber-500/5 px-4 py-2.5 text-xs text-amber-800 dark:text-amber-300">
        Honest client note: Event calendar records persist in D1 and serve at{' '}
        <span className="font-mono">/api/v1/sdk/studio-events</span>. Candy Mind Match v1.2.0 does
        not auto-poll themed artwork/calendars yet — use announcements and text banners for live
        in-game visibility today.
      </p>

      {/* Filters */}
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
          <input
            type="search"
            aria-label="Search events"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search events by title, region, or theme..."
            className="h-9 w-full rounded-lg border border-slate-200 bg-white pl-9 pr-3 text-xs focus:border-blue-500 focus:outline-none dark:border-slate-800 dark:bg-slate-900 dark:text-slate-100"
          />
        </div>
        <select
          aria-label="Filter by category"
          value={categoryFilter}
          onChange={(e) => setCategoryFilter(e.target.value)}
          className="h-9 rounded-lg border border-slate-200 bg-white px-3 text-xs focus:border-blue-500 focus:outline-none dark:border-slate-800 dark:bg-slate-900 dark:text-slate-100"
        >
          <option value="">All Categories</option>
          {STUDIO_EVENT_CATEGORIES.map((cat) => (
            <option key={cat} value={cat}>
              {CATEGORY_LABELS[cat]}
            </option>
          ))}
        </select>
        <select
          aria-label="Filter by status"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="h-9 rounded-lg border border-slate-200 bg-white px-3 text-xs focus:border-blue-500 focus:outline-none dark:border-slate-800 dark:bg-slate-900 dark:text-slate-100"
        >
          <option value="">All Statuses</option>
          {STUDIO_EVENT_STATUSES.map((st) => (
            <option key={st} value={st}>
              {st}
            </option>
          ))}
        </select>
      </div>

      {/* Create Form */}
      {showCreate && canManage && (
        <form
          onSubmit={handleCreate}
          className="grid gap-3 rounded-xl border border-slate-200 bg-white p-5 sm:grid-cols-2 lg:grid-cols-3 dark:border-slate-800 dark:bg-slate-900"
        >
          <div className="sm:col-span-2 lg:col-span-3">
            <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
              Create Scheduled Event
            </h2>
          </div>

          <div>
            <label htmlFor="ev-title" className="block text-xs font-medium text-slate-600 dark:text-slate-400">
              Event Title
            </label>
            <input
              id="ev-title"
              required
              value={form.title}
              onChange={(e) => setForm({ ...form, title: e.target.value })}
              placeholder="e.g., Diwali Sweet Lights"
              className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-3 text-xs focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            />
          </div>

          <div>
            <label htmlFor="ev-cat" className="block text-xs font-medium text-slate-600 dark:text-slate-400">
              Category
            </label>
            <select
              id="ev-cat"
              value={form.category}
              onChange={(e) => setForm({ ...form, category: e.target.value as StudioEventCategory })}
              className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-3 text-xs focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            >
              {STUDIO_EVENT_CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {CATEGORY_LABELS[c]}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="ev-region" className="block text-xs font-medium text-slate-600 dark:text-slate-400">
              Region / Audience
            </label>
            <input
              id="ev-region"
              value={form.regionTag}
              onChange={(e) => setForm({ ...form, regionTag: e.target.value })}
              placeholder="india / global / maharashtra"
              className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-3 text-xs focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            />
          </div>

          <div>
            <label htmlFor="ev-start" className="block text-xs font-medium text-slate-600 dark:text-slate-400">
              Start Date
            </label>
            <input
              id="ev-start"
              type="date"
              value={form.startsAt}
              onChange={(e) => setForm({ ...form, startsAt: e.target.value })}
              className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-3 text-xs focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            />
          </div>

          <div>
            <label htmlFor="ev-end" className="block text-xs font-medium text-slate-600 dark:text-slate-400">
              End Date
            </label>
            <input
              id="ev-end"
              type="date"
              value={form.endsAt}
              onChange={(e) => setForm({ ...form, endsAt: e.target.value })}
              className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-3 text-xs focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            />
          </div>

          <div>
            <label htmlFor="ev-badge" className="block text-xs font-medium text-slate-600 dark:text-slate-400">
              Banner Label
            </label>
            <input
              id="ev-badge"
              value={form.badgeText}
              onChange={(e) => setForm({ ...form, badgeText: e.target.value })}
              className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-3 text-xs focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            />
          </div>

          <div>
            <label htmlFor="ev-primary" className="block text-xs font-medium text-slate-600 dark:text-slate-400">
              Primary Color (Hex)
            </label>
            <input
              id="ev-primary"
              value={form.primaryColor}
              onChange={(e) => setForm({ ...form, primaryColor: e.target.value })}
              className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-3 font-mono text-xs focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            />
          </div>

          <div>
            <label htmlFor="ev-accent" className="block text-xs font-medium text-slate-600 dark:text-slate-400">
              Accent Color (Hex)
            </label>
            <input
              id="ev-accent"
              value={form.accentColor}
              onChange={(e) => setForm({ ...form, accentColor: e.target.value })}
              className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-3 font-mono text-xs focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            />
          </div>

          <div className="flex items-end gap-2">
            <label className="flex h-9 items-center gap-2 text-xs text-slate-700 dark:text-slate-300">
              <input
                type="checkbox"
                checked={form.manualOverride}
                onChange={(e) => setForm({ ...form, manualOverride: e.target.checked })}
              />
              Manual Override
            </label>
          </div>

          <div className="sm:col-span-2 lg:col-span-3">
            <label htmlFor="ev-desc" className="block text-xs font-medium text-slate-600 dark:text-slate-400">
              Banner Message / Description
            </label>
            <textarea
              id="ev-desc"
              rows={2}
              value={form.bannerMessage}
              onChange={(e) => setForm({ ...form, bannerMessage: e.target.value })}
              placeholder="Short player-facing celebration message..."
              className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            />
          </div>

          <div className="flex items-center justify-end gap-2 sm:col-span-2 lg:col-span-3">
            <button
              type="button"
              onClick={() => setShowCreate(false)}
              className="h-9 rounded-lg border border-slate-200 px-3.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="h-9 rounded-lg bg-blue-600 px-4 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
            >
              {saving ? 'Saving...' : 'Save Event'}
            </button>
          </div>
        </form>
      )}

      {/* Table */}
      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
        {loading ? (
          <div className="space-y-3 p-5">
            {[1, 2, 3].map((i) => (
              <div key={i} className="h-10 animate-pulse rounded bg-slate-100 dark:bg-slate-800" />
            ))}
          </div>
        ) : error ? (
          <div className="p-6 text-center text-xs text-red-600 dark:text-red-400">{error}</div>
        ) : events.length === 0 ? (
          <div className="p-8 text-center">
            <Calendar className="mx-auto h-7 w-7 text-slate-400" />
            <p className="mt-2 text-sm font-medium text-slate-800 dark:text-slate-200">
              No events in this view yet
            </p>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              Create a custom event or load the Republic Day, Holi, Independence Day, Diwali,
              Monsoon, and Winter preset calendar.
            </p>
          </div>
        ) : (
          <table className="w-full min-w-[720px] border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-slate-500 dark:border-slate-800 dark:text-slate-400">
                <th className="px-4 py-3 font-medium">Event</th>
                <th className="px-4 py-3 font-medium">Category &amp; Region</th>
                <th className="px-4 py-3 font-medium">Schedule</th>
                <th className="px-4 py-3 font-medium">Palette</th>
                <th className="px-4 py-3 font-medium">Status</th>
                {canManage && <th className="px-4 py-3 text-right font-medium">Actions</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {events.map((ev) => (
                <tr key={ev.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                  <td className="px-4 py-3">
                    <div className="font-medium text-slate-900 dark:text-slate-100">{ev.title}</div>
                    <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                      {ev.bannerMessage || ev.description || ev.badgeText}
                    </div>
                  </td>
                  <td className="px-4 py-3 text-slate-600 dark:text-slate-300">
                    {CATEGORY_LABELS[ev.category] || ev.category}
                    <span className="mx-1.5 text-slate-400">·</span>
                    <span className="text-slate-500 dark:text-slate-400">{ev.regionTag}</span>
                  </td>
                  <td className="px-4 py-3 font-mono text-[11px] tabular-nums text-slate-600 dark:text-slate-300">
                    {formatDate(ev.startsAt)} — {formatDate(ev.endsAt)}
                  </td>
                  <td className="px-4 py-3 font-mono text-[11px] text-slate-600 dark:text-slate-300">
                    <span
                      className="mr-1.5 inline-block h-2.5 w-2.5 rounded-sm border border-white/20 align-middle"
                      style={{ backgroundColor: ev.primaryColor }}
                    />
                    {ev.primaryColor}
                    <span className="mx-1.5 text-slate-400">/</span>
                    <span
                      className="mr-1.5 inline-block h-2.5 w-2.5 rounded-sm border border-white/20 align-middle"
                      style={{ backgroundColor: ev.accentColor }}
                    />
                    {ev.accentColor}
                  </td>
                  <td className="px-4 py-3 text-slate-700 dark:text-slate-200">
                    {ev.effectiveStatus}
                    {ev.manualOverride && (
                      <span className="ml-1.5 text-[11px] text-amber-600 dark:text-amber-400">
                        · override
                      </span>
                    )}
                  </td>
                  {canManage && (
                    <td className="px-4 py-3 text-right">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          aria-label={`Activate ${ev.title}`}
                          onClick={() =>
                            void handleToggleOverride(
                              ev,
                              ev.effectiveStatus === 'active' ? 'paused' : 'active'
                            )
                          }
                          className="inline-flex h-7 items-center gap-1 rounded border border-slate-200 px-2 text-[11px] font-medium whitespace-nowrap text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                        >
                          <CheckCircle2 className="h-3 w-3" />
                          {ev.effectiveStatus === 'active' ? 'Pause' : 'Activate'}
                        </button>
                        <button
                          type="button"
                          aria-label={`Delete ${ev.title}`}
                          onClick={() => void handleDelete(ev)}
                          className="inline-flex h-7 w-7 items-center justify-center rounded border border-slate-200 text-slate-500 hover:border-red-500/50 hover:text-red-500 dark:border-slate-700 dark:text-slate-400"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
};
