import React, { useCallback, useEffect, useState } from 'react';
import { ArrowRight, ExternalLink, Package, Search } from 'lucide-react';
import { AppProductsTab, type AppProductItem } from '../components/apps/AppProductsTab';
import { useToast } from '../components/common/Toast';
import { useAppScope } from '../contexts/AppScopeContext';
import { useAuth } from '../contexts/AuthContext';
import { apiRequest } from '../lib/api';

interface PortfolioProductRow extends AppProductItem {
  appName: string;
  appUid: string;
  platform: string;
}

export const ProductsStorePage: React.FC<{
  onOpenAppWorkspace: (appId: number) => void;
}> = ({ onOpenAppWorkspace }) => {
  const { hasPerm } = useAuth();
  const { selectedApp, apps } = useAppScope();
  const { pushToast } = useToast();

  const [rows, setRows] = useState<PortfolioProductRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');

  const loadPortfolioProducts = useCallback(async () => {
    if (selectedApp) return;
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (statusFilter !== 'all') qs.set('status', statusFilter);
      if (search.trim()) qs.set('search', search.trim());
      const res = await apiRequest<{ data: PortfolioProductRow[] }>(`/products?${qs.toString()}`);
      setRows(res.data || []);
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Failed to load products catalog',
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setLoading(false);
    }
  }, [selectedApp, statusFilter, search, pushToast]);

  useEffect(() => {
    void loadPortfolioProducts();
  }, [loadPortfolioProducts]);

  if (selectedApp) {
    return (
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="font-display text-xl font-semibold text-slate-900 dark:text-slate-100">
              Products &amp; Store — {selectedApp.name}
            </h1>
            <p className="text-xs text-slate-500">
              Managing storefront items synced to <code className="font-mono">{selectedApp.packageName || selectedApp.packageOrDomain}</code>
            </p>
          </div>
          <button
            type="button"
            onClick={() => onOpenAppWorkspace(selectedApp.id)}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
          >
            Open Full App Workspace
            <ArrowRight className="h-3.5 w-3.5" />
          </button>
        </div>

        <AppProductsTab
          appId={selectedApp.id}
          appName={selectedApp.name}
          appUid={selectedApp.appUid}
          packageName={selectedApp.packageName || selectedApp.packageOrDomain || selectedApp.appUid}
          canManage={hasPerm('apps.manage')}
          canUploadFiles={hasPerm('files.write')}
        />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-xl font-semibold text-slate-900 dark:text-slate-100">
            Multi-App Products &amp; Store Catalog
          </h1>
          <p className="mt-0.5 text-xs text-slate-500">
            Select a specific app in the top scope selector to add/upload products, or jump straight into any app&apos;s Storefront below.
          </p>
        </div>
      </div>

      <section className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 text-xs dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="relative min-w-[220px] flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              aria-label="Search portfolio products"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search products across all connected apps..."
              className="h-9 w-full rounded-lg border border-slate-200 pr-3 pl-8 dark:border-slate-700 dark:bg-slate-950"
            />
          </div>
          <select
            aria-label="Filter portfolio product status"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="h-9 rounded-lg border border-slate-200 px-3 dark:border-slate-700 dark:bg-slate-950"
          >
            <option value="all">All Statuses</option>
            <option value="published">Published Live</option>
            <option value="draft">Draft</option>
            <option value="unpublished">Unpublished</option>
          </select>
        </div>

        {loading ? (
          <div className="py-10 text-center text-slate-500">Loading products across {apps.length} app(s)...</div>
        ) : rows.length === 0 ? (
          <div className="rounded-lg border border-dashed border-slate-200 py-10 text-center dark:border-slate-800">
            <Package className="mx-auto h-7 w-7 text-slate-400" />
            <p className="mt-2 font-medium text-slate-700 dark:text-slate-300">
              No products created yet.
            </p>
            {apps.length > 0 && (
              <div className="mt-3 flex flex-wrap justify-center gap-2">
                {apps.slice(0, 4).map((a) => (
                  <button
                    key={a.id}
                    type="button"
                    onClick={() => onOpenAppWorkspace(a.id)}
                    className="inline-flex h-8 items-center gap-1 rounded-lg bg-blue-600 px-3 font-medium text-white hover:bg-blue-700"
                  >
                    Manage Store in {a.name}
                    <ArrowRight className="h-3 w-3" />
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : (
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {rows.map((item) => (
              <div key={item.id} className="flex flex-wrap items-center justify-between gap-4 py-3">
                <div className="flex min-w-0 items-center gap-3">
                  <div className="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-slate-200 bg-slate-50 dark:border-slate-700 dark:bg-slate-950">
                    {item.image_url ? (
                      <img src={item.image_url} alt={item.name} className="h-full w-full object-cover" />
                    ) : (
                      <Package className="h-4 w-4 text-slate-400" />
                    )}
                  </div>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-slate-900 dark:text-slate-100">{item.name}</span>
                      <span
                        className={`font-mono text-[11px] font-semibold uppercase ${
                          item.status === 'published'
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : 'text-slate-500'
                        }`}
                      >
                        {item.status}
                      </span>
                      <span className="font-mono text-[11px] text-slate-500">
                        {item.appName} ({item.packageName})
                      </span>
                    </div>
                    <p className="font-mono text-[11px] text-slate-600 dark:text-slate-400">
                      {item.currency} {item.effective_price.toFixed(2)} · {item.category} · {item.product_id}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => onOpenAppWorkspace(item.appId)}
                  className="inline-flex h-8 shrink-0 items-center gap-1 rounded border border-slate-200 px-3 font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  Open App Store
                  <ExternalLink className="h-3 w-3" />
                </button>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
};
