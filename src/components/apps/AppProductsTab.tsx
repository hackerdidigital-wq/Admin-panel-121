import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Check,
  Copy,
  Edit3,
  ExternalLink,
  Eye,
  EyeOff,
  Image as ImageIcon,
  Package,
  Plus,
  RefreshCw,
  Search,
  Tag,
  Trash2,
  Upload,
  Zap,
} from 'lucide-react';
import { ConfirmDialog } from '../common/ConfirmDialog';
import { useToast } from '../common/Toast';
import { apiRequest } from '../../lib/api';

export interface AppProductItem {
  id: number;
  appId: number;
  packageName: string;
  product_id: string;
  productUid: string;
  slug: string;
  item_type: string;
  itemType: string;
  name: string;
  description: string;
  category: string;
  price: number;
  price_cents: number;
  priceCents: number;
  offer_price: number | null;
  offerPrice: number | null;
  offer_price_cents: number | null;
  offerPriceCents: number | null;
  effective_price: number;
  effectivePrice: number;
  discount_percent: number;
  discountPercent: number;
  is_on_sale: boolean;
  isOnSale: boolean;
  offer_label: string;
  offerLabel: string;
  currency: string;
  stock: number | null;
  in_stock: boolean;
  inStock: boolean;
  status: string;
  is_featured: boolean;
  isFeatured: boolean;
  sort_order: number;
  sortOrder: number;
  image_url: string;
  imageUrl: string;
  image_path: string;
  imagePath: string;
  image_file_id: number | null;
  imageFileId: number | null;
  gallery_urls: string[];
  galleryUrls: string[];
  metadata: Record<string, unknown>;
  published_at: string | null;
  created_at: string;
  updated_at: string;
}

interface ProductsApiResponse {
  appId: number;
  package_name: string;
  summary: {
    total: number;
    published: number;
    draft: number;
    unpublished: number;
    deleted: number;
  };
  categories: string[];
  data: AppProductItem[];
}

interface LiveSdkProductsResponse {
  ok?: boolean;
  app_name?: string;
  package_name?: string;
  count?: number;
  categories?: string[];
  synced_at?: string;
  products?: Array<{
    id: number;
    product_id: string;
    slug: string;
    item_type: string;
    name: string;
    description: string;
    category: string;
    price: number;
    offer_price: number | null;
    effective_price: number;
    discount_percent: number;
    is_on_sale: boolean;
    offer_label: string;
    currency: string;
    stock: number | null;
    in_stock: boolean;
    image_url: string;
    metadata: Record<string, unknown>;
  }>;
  error?: string;
}

export const AppProductsTab: React.FC<{
  appId: number;
  appName: string;
  appUid: string;
  packageName: string;
  canManage: boolean;
  canUploadFiles: boolean;
  initialProducts?: AppProductItem[];
  onDataChanged?: () => Promise<void> | void;
}> = ({
  appId,
  appName,
  packageName,
  canManage,
  canUploadFiles,
  initialProducts,
  onDataChanged,
}) => {
  const { pushToast } = useToast();

  const [products, setProducts] = useState<AppProductItem[]>(initialProducts || []);
  const [summary, setSummary] = useState({
    total: initialProducts?.length ?? 0,
    published: initialProducts?.filter((p) => p.status === 'published').length ?? 0,
    draft: initialProducts?.filter((p) => p.status === 'draft').length ?? 0,
    unpublished: initialProducts?.filter((p) => p.status === 'unpublished').length ?? 0,
  });
  const [categories, setCategories] = useState<string[]>([]);
  const [loading, setLoading] = useState(!initialProducts);

  const [statusFilter, setStatusFilter] = useState<'all' | 'published' | 'draft' | 'unpublished'>('all');
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [searchQuery, setSearchQuery] = useState('');

  // Form state
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [productUid, setProductUid] = useState('');
  const [name, setName] = useState('');
  const [itemType, setItemType] = useState<'product' | 'item' | 'offer' | 'package' | 'digital'>('product');
  const [category, setCategory] = useState('general');
  const [price, setPrice] = useState('');
  const [offerPrice, setOfferPrice] = useState('');
  const [offerLabel, setOfferLabel] = useState('');
  const [currency, setCurrency] = useState('USD');
  const [stock, setStock] = useState('');
  const [status, setStatus] = useState<'draft' | 'published' | 'unpublished'>('draft');
  const [isFeatured, setIsFeatured] = useState(false);
  const [sortOrder, setSortOrder] = useState('0');
  const [imageUrl, setImageUrl] = useState('');
  const [imageFileId, setImageFileId] = useState<number | null>(null);
  const [galleryUrlsText, setGalleryUrlsText] = useState('');
  const [description, setDescription] = useState('');
  const [metadataText, setMetadataText] = useState('{}');

  const [uploadingImage, setUploadingImage] = useState(false);
  const [savingProduct, setSavingProduct] = useState(false);
  const [busyProductId, setBusyProductId] = useState<number | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<AppProductItem | null>(null);
  const [copiedEndpoint, setCopiedEndpoint] = useState(false);

  // Live Connected App SDK Verifier state
  const [sdkLoading, setSdkLoading] = useState(false);
  const [sdkHttpStatus, setSdkHttpStatus] = useState<number | null>(null);
  const [sdkResponse, setSdkResponse] = useState<LiveSdkProductsResponse | null>(null);
  const [sdkRawJson, setSdkRawJson] = useState<string>('');

  const loadProducts = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiRequest<ProductsApiResponse>(`/apps/${appId}/products`);
      setProducts(res.data || []);
      setSummary({
        total: res.summary?.total ?? res.data.length,
        published: res.summary?.published ?? 0,
        draft: res.summary?.draft ?? 0,
        unpublished: res.summary?.unpublished ?? 0,
      });
      setCategories(res.categories || []);
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Failed to load products',
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setLoading(false);
    }
  }, [appId, pushToast]);

  useEffect(() => {
    void loadProducts();
  }, [loadProducts]);

  const resetForm = () => {
    setEditingId(null);
    setProductUid('');
    setName('');
    setItemType('product');
    setCategory('general');
    setPrice('');
    setOfferPrice('');
    setOfferLabel('');
    setCurrency('USD');
    setStock('');
    setStatus('draft');
    setIsFeatured(false);
    setSortOrder('0');
    setImageUrl('');
    setImageFileId(null);
    setGalleryUrlsText('');
    setDescription('');
    setMetadataText('{}');
  };

  const openCreateForm = () => {
    resetForm();
    setShowForm(true);
  };

  const openEditForm = (item: AppProductItem) => {
    setEditingId(item.id);
    setProductUid(item.product_id || item.productUid || '');
    setName(item.name);
    setItemType((item.item_type as typeof itemType) || 'product');
    setCategory(item.category || 'general');
    setPrice(String(item.price));
    setOfferPrice(item.offer_price !== null && item.offer_price !== undefined ? String(item.offer_price) : '');
    const customOfferLabel =
      item.offerLabel !== undefined
        ? item.offerLabel
        : /^\d+%\s*OFF$/i.test(item.offer_label || '')
          ? ''
          : item.offer_label || '';
    setOfferLabel(customOfferLabel);
    setCurrency(item.currency || 'USD');
    setStock(item.stock !== null && item.stock !== undefined ? String(item.stock) : '');
    setStatus(
      item.status === 'published' || item.status === 'unpublished' ? item.status : 'draft'
    );
    setIsFeatured(Boolean(item.is_featured));
    setSortOrder(String(item.sort_order ?? 0));
    setImageUrl(item.image_path || item.image_url || '');
    setImageFileId(item.image_file_id ?? null);
    setGalleryUrlsText((item.gallery_urls || []).join(', '));
    setDescription(item.description || '');
    setMetadataText(JSON.stringify(item.metadata || {}, null, 2));
    setShowForm(true);
  };

  const handleImageFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      pushToast({ type: 'error', title: 'Select a valid PNG, JPEG, WEBP, or SVG image.' });
      e.target.value = '';
      return;
    }
    if (file.size > 750 * 1024) {
      pushToast({ type: 'error', title: 'Image exceeds 750 KB D1 inline limit.' });
      e.target.value = '';
      return;
    }

    setUploadingImage(true);
    try {
      const base64Data = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Could not read selected image.'));
        reader.readAsDataURL(file);
      });

      const uploaded = await apiRequest<{
        file: {
          id: number;
          url: string;
          sdkMediaUrl: string;
          absoluteUrl: string;
        };
      }>('/files/upload', {
        method: 'POST',
        body: JSON.stringify({
          appId,
          filename: file.name,
          mimeType: file.type,
          base64Data,
          isPublic: true,
        }),
      });

      setImageFileId(uploaded.file.id);
      setImageUrl(uploaded.file.sdkMediaUrl || uploaded.file.url);
      pushToast({
        type: 'success',
        title: `Image uploaded for ${appName}`,
      });
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Image upload failed',
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setUploadingImage(false);
      e.target.value = '';
    }
  };

  const handleSaveProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      pushToast({ type: 'error', title: 'Product name is required.' });
      return;
    }

    let parsedMetadata: Record<string, unknown> = {};
    if (metadataText.trim()) {
      try {
        const parsed = JSON.parse(metadataText) as unknown;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          pushToast({ type: 'error', title: 'Custom metadata must be a JSON object.' });
          return;
        }
        parsedMetadata = parsed as Record<string, unknown>;
      } catch {
        pushToast({ type: 'error', title: 'Invalid JSON syntax in Custom Metadata.' });
        return;
      }
    }

    setSavingProduct(true);
    try {
      const payload = {
        productUid: productUid.trim() || undefined,
        name: name.trim(),
        itemType,
        category: category.trim() || 'general',
        price: price.trim() === '' ? 0 : Number(price),
        offerPrice: offerPrice.trim() === '' ? null : Number(offerPrice),
        offerLabel: offerLabel.trim(),
        currency: currency.trim().toUpperCase() || 'USD',
        stock: stock.trim() === '' ? null : Number(stock),
        status,
        isFeatured,
        sortOrder: Number(sortOrder) || 0,
        imageUrl: imageUrl.trim(),
        imageFileId,
        galleryUrls: galleryUrlsText
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
        description: description.trim(),
        metadata: parsedMetadata,
      };

      if (editingId !== null) {
        await apiRequest(`/apps/${appId}/products/${editingId}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
        pushToast({
          type: 'success',
          title:
            status === 'published'
              ? `Updated & published "${name.trim()}" to Connected App`
              : `Updated "${name.trim()}"`,
        });
      } else {
        await apiRequest(`/apps/${appId}/products`, {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        pushToast({
          type: 'success',
          title:
            status === 'published'
              ? `Published "${name.trim()}" to Connected App SDK`
              : `Saved draft "${name.trim()}"`,
        });
      }

      setShowForm(false);
      resetForm();
      await loadProducts();
      await onDataChanged?.();
      if (sdkResponse !== null) {
        await runLiveSdkCheck(true);
      }
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Could not save product',
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setSavingProduct(false);
    }
  };

  const handlePublishToggle = async (item: AppProductItem) => {
    const nextAction = item.status === 'published' ? 'unpublish' : 'publish';
    setBusyProductId(item.id);
    try {
      await apiRequest(`/apps/${appId}/products/${item.id}/${nextAction}`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      pushToast({
        type: 'success',
        title:
          nextAction === 'publish'
            ? `"${item.name}" is now LIVE in ${packageName}`
            : `"${item.name}" unpublished from Connected App`,
      });
      await loadProducts();
      await onDataChanged?.();
      if (sdkResponse !== null) {
        await runLiveSdkCheck(true);
      }
    } catch (err) {
      pushToast({
        type: 'error',
        title: `Failed to ${nextAction}`,
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setBusyProductId(null);
    }
  };

  const handleDeleteProduct = async () => {
    if (!deleteTarget) return;
    const target = deleteTarget;
    setDeleteTarget(null);
    setBusyProductId(target.id);
    try {
      await apiRequest(`/apps/${appId}/products/${target.id}`, {
        method: 'DELETE',
      });
      pushToast({ type: 'success', title: `Deleted "${target.name}"` });
      await loadProducts();
      await onDataChanged?.();
      if (sdkResponse !== null) {
        await runLiveSdkCheck(true);
      }
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Delete failed',
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setBusyProductId(null);
    }
  };

  const sdkProductsUrl = useMemo(() => {
    const encoded = encodeURIComponent(packageName);
    return `/api/v1/sdk/products?package_name=${encoded}`;
  }, [packageName]);

  const runLiveSdkCheck = async (silent = false) => {
    setSdkLoading(true);
    try {
      const bustUrl = `${sdkProductsUrl}&_ts=${Date.now()}`;
      const res = await fetch(bustUrl, {
        method: 'GET',
        headers: {
          'X-Package-Name': packageName,
          Accept: 'application/json',
        },
        cache: 'no-store',
      });
      const text = await res.text();
      setSdkHttpStatus(res.status);
      try {
        const parsed = JSON.parse(text) as LiveSdkProductsResponse;
        setSdkResponse(parsed);
        setSdkRawJson(JSON.stringify(parsed, null, 2));
      } catch {
        setSdkResponse(null);
        setSdkRawJson(text);
      }
      if (!silent) {
        pushToast({
          type: res.ok ? 'success' : 'error',
          title: res.ok ? `Live App Feed synced (HTTP ${res.status})` : `SDK returned HTTP ${res.status}`,
        });
      }
    } catch (err) {
      setSdkRawJson(err instanceof Error ? err.message : 'Network error');
    } finally {
      setSdkLoading(false);
    }
  };

  const filteredProducts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return products.filter((p) => {
      if (statusFilter !== 'all' && p.status !== statusFilter) return false;
      if (categoryFilter !== 'all' && p.category.toLowerCase() !== categoryFilter.toLowerCase()) {
        return false;
      }
      if (q) {
        const hay = `${p.name} ${p.product_id} ${p.category} ${p.description} ${p.item_type}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [products, statusFilter, categoryFilter, searchQuery]);

  const previewDiscount = useMemo(() => {
    const p = Number(price);
    const o = Number(offerPrice);
    if (!Number.isFinite(p) || !Number.isFinite(o) || p <= 0 || o < 0 || o >= p || offerPrice.trim() === '') {
      return 0;
    }
    return Math.round(((p - o) / p) * 100);
  }, [price, offerPrice]);

  return (
    <div className="space-y-6">
      {/* Storefront Summary + Actions */}
      <section className="rounded-xl border border-slate-200 bg-white p-5 text-xs dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1">
            <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
              Products, Offers &amp; Storefront Catalog ({packageName})
            </h2>
            <p className="text-slate-500 dark:text-slate-400">
              Only <strong>Published</strong> items sync immediately to{' '}
              <code className="mx-0.5 rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] text-slate-800 dark:bg-slate-800 dark:text-slate-200">
                {sdkProductsUrl}
              </code>
              . Draft, unpublished, and deleted items stay hidden.
            </p>
            <div className="flex flex-wrap items-center gap-4 pt-1 text-[11px] font-mono">
              <span className="text-emerald-700 dark:text-emerald-400">
                {summary.published} published live
              </span>
              <span className="text-slate-600 dark:text-slate-400">{summary.draft} drafts</span>
              <span className="text-amber-700 dark:text-amber-400">
                {summary.unpublished} unpublished
              </span>
              <span className="text-slate-500">{summary.total} total</span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void runLiveSdkCheck(false)}
              disabled={sdkLoading}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              <Zap className="h-3.5 w-3.5 text-blue-600" />
              {sdkLoading ? 'Syncing Feed...' : 'Test Live App Feed'}
            </button>
            {canManage && (
              <button
                type="button"
                onClick={showForm ? () => { setShowForm(false); resetForm(); } : openCreateForm}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 font-medium text-white hover:bg-blue-700"
              >
                <Plus className="h-3.5 w-3.5" />
                {showForm ? 'Close Form' : 'Add Product / Offer'}
              </button>
            )}
          </div>
        </div>
      </section>

      {/* Add / Edit Product Form */}
      {showForm && canManage && (
        <form
          onSubmit={handleSaveProduct}
          className="space-y-4 rounded-xl border border-blue-200 bg-white p-5 text-xs shadow-xs dark:border-blue-900/50 dark:bg-slate-900"
        >
          <div className="flex items-center justify-between border-b border-slate-100 pb-3 dark:border-slate-800">
            <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
              {editingId !== null ? `Edit Product #${editingId}` : `New Product / Offer for ${appName}`}
            </h3>
            <button
              type="button"
              onClick={() => {
                setShowForm(false);
                resetForm();
              }}
              className="text-slate-500 hover:text-slate-900 dark:hover:text-slate-100"
            >
              Cancel
            </button>
          </div>

          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="sm:col-span-2">
              <label htmlFor="prod-name" className="block font-medium text-slate-700 dark:text-slate-300">
                Product / Offer Name *
              </label>
              <input
                id="prod-name"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Starter Gems Bundle"
                className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-3 dark:border-slate-700 dark:bg-slate-950"
              />
            </div>
            <div>
              <label htmlFor="prod-uid" className="block font-medium text-slate-700 dark:text-slate-300">
                Product ID / SKU (optional)
              </label>
              <input
                id="prod-uid"
                value={productUid}
                onChange={(e) => setProductUid(e.target.value)}
                placeholder="Auto-generated if empty"
                className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-3 font-mono dark:border-slate-700 dark:bg-slate-950"
              />
            </div>
            <div>
              <label htmlFor="prod-type" className="block font-medium text-slate-700 dark:text-slate-300">
                Item Type
              </label>
              <select
                id="prod-type"
                value={itemType}
                onChange={(e) => setItemType(e.target.value as typeof itemType)}
                className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-3 dark:border-slate-700 dark:bg-slate-950"
              >
                <option value="product">Product</option>
                <option value="item">Item</option>
                <option value="offer">Offer / Deal</option>
                <option value="package">Package / Bundle</option>
                <option value="digital">Digital Content</option>
              </select>
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
            <div>
              <label htmlFor="prod-price" className="block font-medium text-slate-700 dark:text-slate-300">
                Regular Price *
              </label>
              <input
                id="prod-price"
                type="number"
                step="0.01"
                min="0"
                required
                value={price}
                onChange={(e) => setPrice(e.target.value)}
                placeholder="99.00"
                className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-3 font-mono dark:border-slate-700 dark:bg-slate-950"
              />
            </div>
            <div>
              <label htmlFor="prod-offer-price" className="block font-medium text-slate-700 dark:text-slate-300">
                Offer / Discount Price {previewDiscount > 0 && `(-${previewDiscount}%)`}
              </label>
              <input
                id="prod-offer-price"
                type="number"
                step="0.01"
                min="0"
                value={offerPrice}
                onChange={(e) => setOfferPrice(e.target.value)}
                placeholder="Optional sale price"
                className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-3 font-mono dark:border-slate-700 dark:bg-slate-950"
              />
            </div>
            <div>
              <label htmlFor="prod-currency" className="block font-medium text-slate-700 dark:text-slate-300">
                Currency
              </label>
              <select
                id="prod-currency"
                value={currency}
                onChange={(e) => setCurrency(e.target.value)}
                className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-3 font-mono dark:border-slate-700 dark:bg-slate-950"
              >
                <option value="USD">USD ($)</option>
                <option value="INR">INR (₹)</option>
                <option value="EUR">EUR (€)</option>
                <option value="GBP">GBP (£)</option>
                <option value="AED">AED</option>
              </select>
            </div>
            <div>
              <label htmlFor="prod-stock" className="block font-medium text-slate-700 dark:text-slate-300">
                Stock (blank = Unlimited)
              </label>
              <input
                id="prod-stock"
                type="number"
                min="0"
                value={stock}
                onChange={(e) => setStock(e.target.value)}
                placeholder="Unlimited"
                className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-3 font-mono dark:border-slate-700 dark:bg-slate-950"
              />
            </div>
            <div>
              <label htmlFor="prod-category" className="block font-medium text-slate-700 dark:text-slate-300">
                Category
              </label>
              <input
                id="prod-category"
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                placeholder="general"
                className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-3 dark:border-slate-700 dark:bg-slate-950"
              />
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div>
              <label htmlFor="prod-offer-label" className="block font-medium text-slate-700 dark:text-slate-300">
                Offer Badge Label (optional)
              </label>
              <input
                id="prod-offer-label"
                value={offerLabel}
                onChange={(e) => setOfferLabel(e.target.value)}
                placeholder="e.g. DIWALI OFFER"
                className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-3 dark:border-slate-700 dark:bg-slate-950"
              />
            </div>
            <div>
              <label htmlFor="prod-status" className="block font-medium text-slate-700 dark:text-slate-300">
                Sync Status
              </label>
              <select
                id="prod-status"
                value={status}
                onChange={(e) => setStatus(e.target.value as typeof status)}
                className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-3 dark:border-slate-700 dark:bg-slate-950"
              >
                <option value="draft">Draft (Hidden from App)</option>
                <option value="published">Published (Live in Connected App)</option>
                <option value="unpublished">Unpublished (Hidden)</option>
              </select>
            </div>
            <div>
              <label htmlFor="prod-sort" className="block font-medium text-slate-700 dark:text-slate-300">
                Sort Order
              </label>
              <input
                id="prod-sort"
                type="number"
                value={sortOrder}
                onChange={(e) => setSortOrder(e.target.value)}
                className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-3 font-mono dark:border-slate-700 dark:bg-slate-950"
              />
            </div>
            <div className="flex items-end pb-2">
              <label className="inline-flex items-center gap-2 font-medium text-slate-700 dark:text-slate-300">
                <input
                  type="checkbox"
                  checked={isFeatured}
                  onChange={(e) => setIsFeatured(e.target.checked)}
                />
                <span>Featured in Storefront</span>
              </label>
            </div>
          </div>

          {/* Image Upload & URL with Live Thumbnail */}
          <div className="grid gap-4 rounded-lg border border-slate-200 bg-slate-50/70 p-3 sm:grid-cols-12 dark:border-slate-800 dark:bg-slate-950/60">
            <div className="space-y-2 sm:col-span-9">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label htmlFor="prod-image-url" className="font-medium text-slate-700 dark:text-slate-300">
                  Product Image (Upload directly or paste HTTPS URL)
                </label>
                {canUploadFiles && (
                  <label className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 font-medium text-slate-800 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200">
                    <Upload className="h-3.5 w-3.5 text-blue-600" />
                    <span>{uploadingImage ? 'Uploading Image...' : 'Upload Image File'}</span>
                    <input
                      type="file"
                      accept="image/png,image/jpeg,image/webp,image/svg+xml"
                      className="hidden"
                      onChange={(e) => void handleImageFileChange(e)}
                      disabled={uploadingImage}
                    />
                  </label>
                )}
              </div>
              <input
                id="prod-image-url"
                value={imageUrl}
                onChange={(e) => {
                  setImageUrl(e.target.value);
                  if (!e.target.value.startsWith('/api/v1/sdk/media/')) {
                    setImageFileId(null);
                  }
                }}
                placeholder="https://... or upload an image to auto-fill /api/v1/sdk/media/..."
                className="h-9 w-full rounded-lg border border-slate-200 bg-white px-3 font-mono dark:border-slate-700 dark:bg-slate-900"
              />
              <input
                aria-label="Gallery Image URLs"
                value={galleryUrlsText}
                onChange={(e) => setGalleryUrlsText(e.target.value)}
                placeholder="Optional gallery URLs (comma-separated)"
                className="h-8 w-full rounded-lg border border-slate-200 bg-white px-3 font-mono text-[11px] dark:border-slate-700 dark:bg-slate-900"
              />
            </div>

            <div className="flex items-center justify-center sm:col-span-3">
              <div className="flex h-24 w-24 items-center justify-center overflow-hidden rounded-lg border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
                {imageUrl ? (
                  <img
                    src={imageUrl}
                    alt={name || 'Product image preview'}
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <ImageIcon className="h-6 w-6 text-slate-400" />
                )}
              </div>
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="prod-desc" className="block font-medium text-slate-700 dark:text-slate-300">
                Description
              </label>
              <textarea
                id="prod-desc"
                rows={3}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Product details, reward contents, validity..."
                className="mt-1 w-full rounded-lg border border-slate-200 p-2.5 dark:border-slate-700 dark:bg-slate-950"
              />
            </div>
            <div>
              <label htmlFor="prod-meta" className="block font-medium text-slate-700 dark:text-slate-300">
                Custom Metadata JSON
              </label>
              <textarea
                id="prod-meta"
                rows={3}
                value={metadataText}
                onChange={(e) => setMetadataText(e.target.value)}
                placeholder='{"coins": 500, "badge": "popular"}'
                className="mt-1 w-full rounded-lg border border-slate-200 p-2.5 font-mono text-[11px] dark:border-slate-700 dark:bg-slate-950"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2">
            <button
              type="submit"
              disabled={savingProduct}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-blue-600 px-4 font-medium text-white hover:bg-blue-700 disabled:opacity-50"
            >
              {savingProduct ? (
                <RefreshCw className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Check className="h-3.5 w-3.5" />
              )}
              {savingProduct
                ? 'Saving...'
                : editingId !== null
                  ? 'Save Changes'
                  : status === 'published'
                    ? 'Create & Publish Now'
                    : 'Save Product'}
            </button>
          </div>
        </form>
      )}

      {/* Search & Filter Controls + Catalog List */}
      <section className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 text-xs dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="relative min-w-[220px] flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              aria-label="Search products"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search product name, SKU, category..."
              className="h-9 w-full rounded-lg border border-slate-200 pr-3 pl-8 dark:border-slate-700 dark:bg-slate-950"
            />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Filter by product status"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as typeof statusFilter)}
              className="h-9 rounded-lg border border-slate-200 px-3 dark:border-slate-700 dark:bg-slate-950"
            >
              <option value="all">All Statuses</option>
              <option value="published">Published</option>
              <option value="draft">Draft</option>
              <option value="unpublished">Unpublished</option>
            </select>
            <select
              aria-label="Filter by product category"
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
              className="h-9 rounded-lg border border-slate-200 px-3 dark:border-slate-700 dark:bg-slate-950"
            >
              <option value="all">All Categories</option>
              {categories.map((cat) => (
                <option key={cat} value={cat}>
                  {cat}
                </option>
              ))}
            </select>
          </div>
        </div>

        {loading ? (
          <div className="py-10 text-center text-slate-500">Loading storefront products...</div>
        ) : filteredProducts.length === 0 ? (
          <div className="rounded-lg border border-dashed border-slate-200 py-10 text-center dark:border-slate-800">
            <Package className="mx-auto h-7 w-7 text-slate-400" />
            <p className="mt-2 font-medium text-slate-700 dark:text-slate-300">
              No products or offers found for {appName}.
            </p>
            <p className="mt-0.5 text-slate-500">
              Click &ldquo;Add Product / Offer&rdquo; to publish items to your Connected App.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {filteredProducts.map((item) => {
              const isPublished = item.status === 'published';
              const isBusy = busyProductId === item.id;
              return (
                <div
                  key={item.id}
                  className="flex flex-wrap items-center justify-between gap-4 py-3.5"
                >
                  <div className="flex min-w-0 items-center gap-3.5">
                    <div className="flex h-14 w-14 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-slate-200 bg-slate-50 dark:border-slate-700 dark:bg-slate-950">
                      {item.image_url ? (
                        <img
                          src={item.image_url}
                          alt={item.name}
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <ImageIcon className="h-5 w-5 text-slate-400" />
                      )}
                    </div>
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-slate-900 dark:text-slate-100">
                          {item.name}
                        </span>
                        <span
                          className={`font-mono text-[11px] font-semibold uppercase ${
                            isPublished
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : item.status === 'unpublished'
                                ? 'text-amber-700 dark:text-amber-400'
                                : 'text-slate-500'
                          }`}
                        >
                          {item.status}
                        </span>
                        {item.is_featured && (
                          <span className="font-mono text-[11px] font-semibold text-blue-600 dark:text-blue-400">
                            FEATURED
                          </span>
                        )}
                        <span className="font-mono text-[11px] text-slate-400">
                          [{item.item_type}] · {item.product_id}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-600 dark:text-slate-400">
                        <span className="inline-flex items-center gap-1 font-mono">
                          <Tag className="h-3 w-3 text-slate-400" />
                          {item.category}
                        </span>
                        <span className="font-mono font-semibold text-slate-900 dark:text-slate-100">
                          {item.currency} {item.effective_price.toFixed(2)}
                          {item.is_on_sale && (
                            <span className="ml-1.5 font-normal text-slate-400 line-through">
                              {item.currency} {item.price.toFixed(2)}
                            </span>
                          )}
                          {item.discount_percent > 0 && (
                            <span className="ml-1.5 text-emerald-600 dark:text-emerald-400">
                              (-{item.discount_percent}%{item.offerLabel ? ` · ${item.offerLabel}` : ''})
                            </span>
                          )}
                        </span>
                        <span className="font-mono">
                          {item.stock === null ? 'Stock: Unlimited' : `Stock: ${item.stock}`}
                        </span>
                      </div>
                      {item.description && (
                        <p className="max-w-2xl truncate text-[11px] text-slate-500">
                          {item.description}
                        </p>
                      )}
                    </div>
                  </div>

                  {canManage && (
                    <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        disabled={isBusy}
                        aria-label={isPublished ? `Unpublish ${item.name}` : `Publish ${item.name}`}
                        onClick={() => void handlePublishToggle(item)}
                        className={`inline-flex h-8 items-center gap-1 rounded border px-2.5 font-medium disabled:opacity-50 ${
                          isPublished
                            ? 'border-amber-200 text-amber-700 hover:bg-amber-50 dark:border-amber-800 dark:text-amber-300 dark:hover:bg-amber-950/30'
                            : 'border-emerald-300 bg-emerald-50 text-emerald-800 hover:bg-emerald-100 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300'
                        }`}
                      >
                        {isPublished ? (
                          <>
                            <EyeOff className="h-3 w-3" />
                            Unpublish
                          </>
                        ) : (
                          <>
                            <Eye className="h-3 w-3" />
                            Publish
                          </>
                        )}
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        aria-label={`Edit ${item.name}`}
                        onClick={() => openEditForm(item)}
                        className="inline-flex h-8 items-center gap-1 rounded border border-slate-200 px-2.5 text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                      >
                        <Edit3 className="h-3 w-3" />
                        Edit
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        aria-label={`Delete ${item.name}`}
                        onClick={() => setDeleteTarget(item)}
                        className="inline-flex h-8 items-center gap-1 rounded border border-red-200 px-2.5 text-red-600 hover:bg-red-50 dark:border-red-900 dark:text-red-400 dark:hover:bg-red-950/30"
                      >
                        <Trash2 className="h-3 w-3" />
                        Delete
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Live Connected App API Sync Preview */}
      <section className="space-y-3 rounded-xl border border-slate-200 bg-white p-5 text-xs dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
              Connected App Live Storefront Sync Endpoint
            </h3>
            <p className="text-slate-500">
              Verified public CORS JSON feed your Android, Web, Unity, or iOS app fetches in real time.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={async () => {
                const full = `${window.location.origin}${sdkProductsUrl}`;
                await navigator.clipboard.writeText(full).catch(() => {});
                setCopiedEndpoint(true);
                pushToast({ type: 'success', title: 'Copied live SDK Products URL' });
                setTimeout(() => setCopiedEndpoint(false), 1800);
              }}
              className="inline-flex h-8 items-center gap-1.5 rounded border border-slate-200 px-2.5 font-mono text-[11px] hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800"
            >
              {copiedEndpoint ? <Check className="h-3 w-3 text-emerald-600" /> : <Copy className="h-3 w-3" />}
              Copy API URL
            </button>
            <a
              href={sdkProductsUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex h-8 items-center gap-1 rounded border border-slate-200 px-2.5 text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              <ExternalLink className="h-3 w-3" />
              Open JSON
            </a>
          </div>
        </div>

        <div className="rounded-lg bg-slate-50 p-2.5 font-mono text-[11px] text-slate-700 dark:bg-slate-950 dark:text-slate-300">
          GET {sdkProductsUrl}
        </div>

        {sdkResponse && (
          <div className="space-y-3 pt-1">
            <div className="flex items-center justify-between font-mono text-[11px]">
              <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                HTTP {sdkHttpStatus} · {sdkResponse.count ?? 0} published item(s) returned to Connected App
              </span>
              {sdkResponse.synced_at && (
                <span className="text-slate-500">Synced {new Date(sdkResponse.synced_at).toLocaleTimeString()}</span>
              )}
            </div>

            {Array.isArray(sdkResponse.products) && sdkResponse.products.length > 0 && (
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {sdkResponse.products.map((sp) => (
                  <div
                    key={sp.product_id}
                    className="flex items-center gap-3 rounded-lg border border-slate-200 p-3 dark:border-slate-800"
                  >
                    <div className="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded border border-slate-200 bg-slate-50 dark:border-slate-700 dark:bg-slate-950">
                      {sp.image_url ? (
                        <img src={sp.image_url} alt={sp.name} className="h-full w-full object-cover" />
                      ) : (
                        <Package className="h-4 w-4 text-slate-400" />
                      )}
                    </div>
                    <div className="min-w-0">
                      <p className="truncate font-semibold text-slate-900 dark:text-slate-100">{sp.name}</p>
                      <p className="font-mono text-[11px] text-slate-600 dark:text-slate-400">
                        {sp.currency} {sp.effective_price.toFixed(2)}
                        {sp.is_on_sale ? ` (${sp.discount_percent}% OFF)` : ''}
                      </p>
                      <p className="truncate font-mono text-[10px] text-slate-400">{sp.product_id}</p>
                    </div>
                  </div>
                ))}
              </div>
            )}

            <pre className="max-h-56 overflow-auto rounded-lg border border-slate-200 bg-slate-50 p-3 font-mono text-[11px] dark:border-slate-800 dark:bg-slate-950">
              {sdkRawJson}
            </pre>
          </div>
        )}
      </section>

      <ConfirmDialog
        open={deleteTarget !== null}
        title="Delete Product"
        description={
          deleteTarget
            ? `Delete "${deleteTarget.name}" (${deleteTarget.product_id})? It will immediately disappear from the Connected App storefront.`
            : ''
        }
        confirmLabel="Delete Product"
        destructive
        onConfirm={() => void handleDeleteProduct()}
        onCancel={() => setDeleteTarget(null)}
      />
    </div>
  );
};
