import React, { useCallback, useEffect, useState } from 'react';
import { Image as ImageIcon, Plus, RefreshCw, Search, Trash2 } from 'lucide-react';
import { apiRequest } from '../../lib/api';
import {
  ALLOWED_ASSET_MIME_TYPES,
  STUDIO_ASSET_TYPES,
  validateStrictHttpsUrl,
  type StudioAssetType,
} from '../../lib/zytrocoreStudio';
import { useAuth } from '../../contexts/AuthContext';
import { useToast } from '../common/Toast';

export interface StudioAssetRow {
  id: number;
  assetUid: string;
  name: string;
  assetType: StudioAssetType;
  url: string;
  mimeType: string;
  sizeBytes: number;
  widthPx: number | null;
  heightPx: number | null;
  altText: string;
  clientSupport: string;
  versionTag: string;
  status: string;
  updatedAt: string;
}

const ASSET_LABELS: Record<StudioAssetType, string> = {
  background: 'Game Background',
  logo: 'Logo & Branding',
  candy_skin: 'Candy Skin',
  banner: 'Promo Banner',
  thumbnail: 'Thumbnail',
  event_artwork: 'Event Artwork',
};

interface StudioAssetsPanelProps {
  defaultType?: string;
  heading: string;
  subtitle: string;
  appId?: number | null;
}

export const StudioAssetsPanel: React.FC<StudioAssetsPanelProps> = ({
  defaultType = '',
  heading,
  subtitle,
  appId,
}) => {
  const { hasPerm } = useAuth();
  const { pushToast } = useToast();
  const canManage = hasPerm('apps.manage');

  const [assets, setAssets] = useState<StudioAssetRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [typeFilter, setTypeFilter] = useState(defaultType);
  const [search, setSearch] = useState('');
  const [showAdd, setShowAdd] = useState(false);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [brokenIds, setBrokenIds] = useState<Set<number>>(new Set());

  const [form, setForm] = useState({
    name: '',
    assetType: (defaultType || 'banner') as StudioAssetType,
    url: '',
    mimeType: 'image/png',
    sizeBytes: 0,
    versionTag: 'v1',
    altText: '',
  });

  useEffect(() => {
    setTypeFilter(defaultType);
    if (defaultType) setForm((prev) => ({ ...prev, assetType: defaultType as StudioAssetType }));
  }, [defaultType]);

  const loadAssets = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams();
      if (appId) qs.set('appId', String(appId));
      if (typeFilter) qs.set('assetType', typeFilter);
      if (search.trim()) qs.set('search', search.trim());
      const res = await apiRequest<{ data: StudioAssetRow[] }>(`/studio/assets?${qs.toString()}`);
      setAssets(res.data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load asset registry.');
    } finally {
      setLoading(false);
    }
  }, [appId, typeFilter, search]);

  useEffect(() => {
    void loadAssets();
  }, [loadAssets]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    const check = validateStrictHttpsUrl(form.url, { allowEmpty: false, rejectPlaceholders: true });
    if (!check.ok) {
      setFormError(check.error || 'Valid HTTPS URL required.');
      return;
    }

    setSaving(true);
    try {
      await apiRequest('/studio/assets', {
        method: 'POST',
        body: JSON.stringify({
          appId: appId ?? null,
          name: form.name,
          assetType: form.assetType,
          url: form.url.trim(),
          mimeType: form.mimeType,
          sizeBytes: Number(form.sizeBytes) || 0,
          versionTag: form.versionTag,
          altText: form.altText || form.name,
        }),
      });
      pushToast({ type: 'success', title: 'Asset registered in library' });
      setShowAdd(false);
      setForm((prev) => ({ ...prev, name: '', url: '', altText: '', sizeBytes: 0 }));
      await loadAssets();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Failed to register asset.');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (asset: StudioAssetRow) => {
    try {
      await apiRequest(`/studio/assets/${asset.id}`, { method: 'DELETE' });
      pushToast({ type: 'success', title: `Removed "${asset.name}"` });
      await loadAssets();
    } catch (err) {
      pushToast({ type: 'error', title: err instanceof Error ? err.message : 'Delete failed.' });
    }
  };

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
            onClick={() => void loadAssets()}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-200 px-3 text-xs font-medium whitespace-nowrap text-slate-700 hover:bg-slate-50 dark:border-slate-800 dark:text-slate-300 dark:hover:bg-slate-900"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh
          </button>
          {canManage && (
            <button
              type="button"
              onClick={() => {
                setFormError(null);
                setShowAdd((v) => !v);
              }}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 text-xs font-medium whitespace-nowrap text-white hover:bg-blue-700"
            >
              <Plus className="h-3.5 w-3.5" />
              Register HTTPS Asset
            </button>
          )}
        </div>
      </div>

      <p className="rounded-lg border border-amber-500/30 bg-amber-500/5 px-4 py-2.5 text-xs text-amber-800 dark:text-amber-300">
        Security &amp; client limits: Only <span className="font-mono">https://</span> URLs (no{' '}
        <span className="font-mono">javascript:</span>, <span className="font-mono">file:</span>,{' '}
        <span className="font-mono">intent:</span>, or placeholder hosts), max 2 MB for banners/FCM
        and 5 MB for other assets. In-game PNG swapping for backgrounds, logos, and candy skins
        requires a future APK release with remote image loading.
      </p>

      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
          <input
            type="search"
            aria-label="Search assets"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by asset name or version..."
            className="h-9 w-full rounded-lg border border-slate-200 bg-white pl-9 pr-3 text-xs focus:border-blue-500 focus:outline-none dark:border-slate-800 dark:bg-slate-900 dark:text-slate-100"
          />
        </div>
        <select
          aria-label="Filter by asset type"
          value={typeFilter}
          onChange={(e) => setTypeFilter(e.target.value)}
          className="h-9 rounded-lg border border-slate-200 bg-white px-3 text-xs focus:border-blue-500 focus:outline-none dark:border-slate-800 dark:bg-slate-900 dark:text-slate-100"
        >
          <option value="">All Asset Types</option>
          {STUDIO_ASSET_TYPES.map((t) => (
            <option key={t} value={t}>
              {ASSET_LABELS[t]}
            </option>
          ))}
        </select>
      </div>

      {showAdd && canManage && (
        <form
          onSubmit={handleSubmit}
          className="grid gap-3 rounded-xl border border-slate-200 bg-white p-5 sm:grid-cols-2 lg:grid-cols-3 dark:border-slate-800 dark:bg-slate-900"
        >
          <div className="sm:col-span-2 lg:col-span-3">
            <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
              Register Remote Asset
            </h2>
            {formError && (
              <p role="alert" className="mt-2 rounded border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-600 dark:text-red-400">
                {formError}
              </p>
            )}
          </div>

          <div>
            <label htmlFor="ast-name" className="block text-xs font-medium text-slate-600 dark:text-slate-400">
              Asset Name
            </label>
            <input
              id="ast-name"
              required
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              placeholder="e.g., Diwali Home Backdrop"
              className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-3 text-xs focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            />
          </div>

          <div>
            <label htmlFor="ast-type" className="block text-xs font-medium text-slate-600 dark:text-slate-400">
              Type
            </label>
            <select
              id="ast-type"
              value={form.assetType}
              onChange={(e) => setForm({ ...form, assetType: e.target.value as StudioAssetType })}
              className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-3 text-xs focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            >
              {STUDIO_ASSET_TYPES.map((t) => (
                <option key={t} value={t}>
                  {ASSET_LABELS[t]}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="ast-mime" className="block text-xs font-medium text-slate-600 dark:text-slate-400">
              MIME Type
            </label>
            <select
              id="ast-mime"
              value={form.mimeType}
              onChange={(e) => setForm({ ...form, mimeType: e.target.value })}
              className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-3 text-xs focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            >
              {ALLOWED_ASSET_MIME_TYPES.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          </div>

          <div className="sm:col-span-2">
            <label htmlFor="ast-url" className="block text-xs font-medium text-slate-600 dark:text-slate-400">
              HTTPS Image URL
            </label>
            <input
              id="ast-url"
              required
              value={form.url}
              onChange={(e) => setForm({ ...form, url: e.target.value })}
              placeholder="https://cdn.zytrocore.com/assets/diwali-banner.png"
              className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-3 font-mono text-xs focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            />
          </div>

          <div>
            <label htmlFor="ast-ver" className="block text-xs font-medium text-slate-600 dark:text-slate-400">
              Version Tag
            </label>
            <input
              id="ast-ver"
              value={form.versionTag}
              onChange={(e) => setForm({ ...form, versionTag: e.target.value })}
              className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-3 font-mono text-xs focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            />
          </div>

          <div className="flex items-center justify-end gap-2 sm:col-span-2 lg:col-span-3">
            <button
              type="button"
              onClick={() => setShowAdd(false)}
              className="h-9 rounded-lg border border-slate-200 px-3.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="h-9 rounded-lg bg-blue-600 px-4 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
            >
              {saving ? 'Validating...' : 'Validate & Save Asset'}
            </button>
          </div>
        </form>
      )}

      {loading ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {[1, 2, 3].map((n) => (
            <div key={n} className="h-44 animate-pulse rounded-xl bg-slate-100 dark:bg-slate-800" />
          ))}
        </div>
      ) : error ? (
        <div className="rounded-xl border border-slate-200 bg-white p-6 text-center text-xs text-red-500 dark:border-slate-800 dark:bg-slate-900">
          {error}
        </div>
      ) : assets.length === 0 ? (
        <div className="rounded-xl border border-slate-200 bg-white p-8 text-center dark:border-slate-800 dark:bg-slate-900">
          <ImageIcon className="mx-auto h-7 w-7 text-slate-400" />
          <p className="mt-2 text-sm font-medium text-slate-800 dark:text-slate-200">
            No registered assets yet
          </p>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Add validated HTTPS image links for backgrounds, logos, candy skins, banners, or event
            artwork.
          </p>
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {assets.map((ast) => {
            const isBroken = brokenIds.has(ast.id);
            return (
              <div
                key={ast.id}
                className="flex flex-col overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900"
              >
                <div className="relative flex h-36 items-center justify-center bg-slate-100 dark:bg-slate-950">
                  {!isBroken ? (
                    <img
                      src={ast.url}
                      alt={ast.altText || ast.name}
                      referrerPolicy="no-referrer"
                      onError={() => setBrokenIds((prev) => new Set(prev).add(ast.id))}
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <div className="flex flex-col items-center gap-1 px-4 text-center text-xs text-slate-400">
                      <ImageIcon className="h-6 w-6" />
                      <span>Preview unavailable</span>
                    </div>
                  )}
                </div>
                <div className="flex flex-1 flex-col justify-between p-4">
                  <div>
                    <div className="font-medium text-slate-900 dark:text-slate-100">{ast.name}</div>
                    <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                      {ASSET_LABELS[ast.assetType] || ast.assetType}
                      <span className="mx-1.5">·</span>
                      <span className="font-mono">{ast.versionTag}</span>
                      <span className="mx-1.5">·</span>
                      {ast.mimeType}
                    </div>
                    <div className="mt-1.5 truncate font-mono text-[11px] text-slate-500 dark:text-slate-400">
                      {ast.url}
                    </div>
                  </div>
                  <div className="mt-3 flex items-center justify-between border-t border-slate-100 pt-3 text-[11px] dark:border-slate-800">
                    <span className="text-amber-600 dark:text-amber-400">
                      {ast.clientSupport === 'fcm_push_only_v12'
                        ? 'FCM Rich Push ready'
                        : 'Requires future APK'}
                    </span>
                    {canManage && (
                      <button
                        type="button"
                        aria-label={`Delete ${ast.name}`}
                        onClick={() => void handleDelete(ast)}
                        className="inline-flex h-7 w-7 items-center justify-center rounded border border-slate-200 text-slate-500 hover:border-red-500/50 hover:text-red-500 dark:border-slate-700 dark:text-slate-400"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
