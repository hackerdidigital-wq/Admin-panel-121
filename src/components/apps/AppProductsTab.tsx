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
  title?: string;
  badge?: string;
  cta_label?: string;
  ctaLabel?: string;
  bonus_moves?: number | null;
  bonusMoves?: number | null;
  bonus_mixers?: number | null;
  bonusMixers?: number | null;
  score_surge?: number | null;
  scoreSurge?: number | null;
  duration_hours?: number | null;
  durationHours?: number | null;
  unclaimed_duration_hours?: number | null;
  offer_type?: string;
  max_claims?: number;
  post_claim_hide?: boolean;
  cooldown_seconds?: number;
  rotation_delay_seconds?: number;
  starts_at_ms?: number | null;
  expires_at?: string | null;
  expiresAt?: string | null;
  expires_at_ms?: number | null;
  expiresAtMs?: number | null;
  claimed_at_ms?: number | null;
  next_offer_at_ms?: number | null;
  is_active?: boolean;
  isActive?: boolean;
  metadata: Record<string, unknown>;
  published_at: string | null;
  created_at: string;
  updated_at: string;
}

interface DailyRewardTierForm {
  day: number;
  label: string;
  coins: number;
  boosters: number;
  mixers: number;
}

interface DailyRewardsConfigResponse {
  daily_bonus_enabled: boolean;
  '2x_ad_multiplier_enabled': boolean;
  reset_timezone: string;
  rollover_hour: number;
  missed_streak_rule: 'reset_to_day_1' | 'pause' | 'grace_1_day';
  tiers: DailyRewardTierForm[];
  updated_at?: string;
}

interface ProductsApiResponse {
  appId: number;
  package_name: string;
  server_time_ms?: number;
  published_count?: number;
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

interface LiveSdkOfferOrProduct {
  id: number;
  product_id: string;
  slug: string;
  item_type: string;
  offer_type?: string;
  max_claims?: number;
  post_claim_hide?: boolean;
  cooldown_seconds?: number;
  unclaimed_duration_hours?: number | null;
  rotation_delay_seconds?: number;
  starts_at_ms?: number | null;
  claimed_at_ms?: number | null;
  next_offer_at_ms?: number | null;
  name: string;
  title?: string;
  description: string;
  category: string;
  price: number;
  offer_price: number | null;
  effective_price: number;
  discount_percent: number;
  is_on_sale: boolean;
  offer_label: string;
  badge?: string;
  cta_label?: string;
  bonus_moves?: number | null;
  bonus_mixers?: number | null;
  score_surge?: number | null;
  duration_hours?: number | null;
  expires_at?: string | null;
  expires_at_ms?: number | null;
  is_active?: boolean;
  is_featured?: boolean;
  currency: string;
  stock: number | null;
  in_stock: boolean;
  image_url: string;
  metadata: Record<string, unknown>;
}

interface LiveSdkProductsResponse {
  ok?: boolean;
  server_time_ms?: number;
  app_name?: string;
  package_name?: string;
  count?: number;
  published_count?: number;
  active_count?: number;
  hidden_claimed_count?: number;
  categories?: string[];
  featured_offer_id?: number | null;
  synced_at?: string;
  products?: LiveSdkOfferOrProduct[];
  offers?: LiveSdkOfferOrProduct[];
  daily_rewards?: DailyRewardsConfigResponse;
  error?: string;
}

const DEFAULT_DAILY_TIERS: DailyRewardTierForm[] = [
  { day: 1, label: 'Day 1', coins: 100, boosters: 0, mixers: 0 },
  { day: 2, label: 'Day 2', coins: 150, boosters: 1, mixers: 0 },
  { day: 3, label: 'Day 3', coins: 200, boosters: 1, mixers: 1 },
  { day: 4, label: 'Day 4', coins: 250, boosters: 2, mixers: 1 },
  { day: 5, label: 'Day 5', coins: 350, boosters: 2, mixers: 1 },
  { day: 6, label: 'Day 6', coins: 500, boosters: 3, mixers: 2 },
  { day: 7, label: 'Day 7 Jackpot', coins: 1000, boosters: 4, mixers: 3 },
];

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
  const [ctaLabel, setCtaLabel] = useState('');
  const [bonusMoves, setBonusMoves] = useState('');
  const [bonusMixers, setBonusMixers] = useState('');
  const [scoreSurge, setScoreSurge] = useState('');
  const [durationHours, setDurationHours] = useState('');
  const [offerType, setOfferType] = useState<
    'standard' | 'timed_offer' | 'flash_offer' | 'daily_offer' | 'one_time_offer' | 'recurring_offer'
  >('standard');
  const [maxClaims, setMaxClaims] = useState('1');
  const [postClaimHide, setPostClaimHide] = useState(true);
  const [cooldownSeconds, setCooldownSeconds] = useState('0');
  const [rotationDelaySeconds, setRotationDelaySeconds] = useState('3600');
  const [startsAtMsInput, setStartsAtMsInput] = useState('');
  const [expiresAtInput, setExpiresAtInput] = useState('');
  const [resetOfferTimer, setResetOfferTimer] = useState(false);
  const [metadataText, setMetadataText] = useState('{}');
  const [formValidationError, setFormValidationError] = useState<string | null>(null);

  // Daily Rewards Remote Control state (separate from offer metadata)
  const [dailyLoading, setDailyLoading] = useState(false);
  const [dailySaving, setDailySaving] = useState(false);
  const [dailyError, setDailyError] = useState<string | null>(null);
  const [dailyConfig, setDailyConfig] = useState<DailyRewardsConfigResponse>({
    daily_bonus_enabled: true,
    '2x_ad_multiplier_enabled': true,
    reset_timezone: 'UTC',
    rollover_hour: 0,
    missed_streak_rule: 'reset_to_day_1',
    tiers: DEFAULT_DAILY_TIERS,
  });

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
  const [sdkStoreStatus, setSdkStoreStatus] = useState<number | null>(null);
  const [sdkStoreResponse, setSdkStoreResponse] = useState<LiveSdkProductsResponse | null>(null);
  const [sdkStoreRawJson, setSdkStoreRawJson] = useState<string>('');
  const [sdkJsonView, setSdkJsonView] = useState<'store' | 'products'>('store');

  const loadProducts = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiRequest<ProductsApiResponse>(`/apps/${appId}/products`);
      const rows = res.data || [];
      const publishedFromRows = rows.filter((p) => p.status === 'published' || p.status === 'active' || p.status === 'live').length;
      setProducts(rows);
      setSummary({
        total: res.summary?.total ?? rows.length,
        published: res.published_count ?? res.summary?.published ?? publishedFromRows,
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

  const loadDailyRewards = useCallback(async () => {
    setDailyLoading(true);
    setDailyError(null);
    try {
      const res = await apiRequest<{ daily_rewards: DailyRewardsConfigResponse }>(
        `/apps/${appId}/daily-rewards`
      );
      if (res.daily_rewards) {
        setDailyConfig(res.daily_rewards);
      }
    } catch (err) {
      setDailyError(err instanceof Error ? err.message : 'Failed to load Daily Rewards config.');
    } finally {
      setDailyLoading(false);
    }
  }, [appId]);

  useEffect(() => {
    void loadProducts();
    void loadDailyRewards();
  }, [loadProducts, loadDailyRewards]);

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
    setCtaLabel('');
    setBonusMoves('');
    setBonusMixers('');
    setScoreSurge('');
    setDurationHours('');
    setOfferType('standard');
    setMaxClaims('1');
    setPostClaimHide(true);
    setCooldownSeconds('0');
    setRotationDelaySeconds('3600');
    setStartsAtMsInput('');
    setExpiresAtInput('');
    setResetOfferTimer(false);
    setMetadataText('{}');
    setFormValidationError(null);
  };

  const openCreateForm = () => {
    resetForm();
    setShowForm(true);
  };

  const apply24hFlashOfferPreset = () => {
    setItemType('offer');
    setOfferType('flash_offer');
    setMaxClaims('1');
    setPostClaimHide(true);
    setCooldownSeconds('21600');
    setRotationDelaySeconds('3600');
    setCategory((prev) => (prev === 'general' || !prev.trim() ? 'offers' : prev));
    setDurationHours('24');
    setOfferLabel((prev) => prev.trim() || '24H FLASH OFFER');
    setCtaLabel((prev) => prev.trim() || 'Claim Offer');
    setBonusMoves((prev) => prev.trim() || '5');
    setBonusMixers((prev) => prev.trim() || '1');
    setScoreSurge((prev) => prev.trim() || '2');
    setPrice((prev) => (prev.trim() === '' ? '0' : prev));
    setStatus('published');
    setIsFeatured(true);
    setResetOfferTimer(true);
    setFormValidationError(null);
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
    setCtaLabel(item.cta_label || item.ctaLabel || '');
    const bm = item.bonus_moves ?? item.bonusMoves;
    setBonusMoves(bm !== null && bm !== undefined ? String(bm) : '');
    const bmix = item.bonus_mixers ?? item.bonusMixers;
    setBonusMixers(bmix !== null && bmix !== undefined ? String(bmix) : '');
    const ss = item.score_surge ?? item.scoreSurge;
    setScoreSurge(ss !== null && ss !== undefined ? String(ss) : '');
    const dh = item.unclaimed_duration_hours ?? item.duration_hours ?? item.durationHours;
    setDurationHours(dh !== null && dh !== undefined ? String(dh) : '');
    setOfferType(
      (item.offer_type as typeof offerType) || (item.item_type === 'offer' ? 'timed_offer' : 'standard')
    );
    setMaxClaims(String(item.max_claims ?? 1));
    setPostClaimHide(item.post_claim_hide ?? true);
    setCooldownSeconds(String(item.cooldown_seconds ?? 0));
    setRotationDelaySeconds(String(item.rotation_delay_seconds ?? 0));
    setStartsAtMsInput(item.starts_at_ms ? String(item.starts_at_ms) : '');
    setExpiresAtInput(item.expires_at || item.expiresAt || '');
    setResetOfferTimer(false);
    setMetadataText(JSON.stringify(item.metadata || {}, null, 2));
    setFormValidationError(null);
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

    setFormValidationError(null);
    let parsedMetadata: Record<string, unknown> = {};
    if (metadataText.trim()) {
      try {
        const parsed = JSON.parse(metadataText) as unknown;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          const msg = 'Custom metadata must be a JSON object.';
          setFormValidationError(msg);
          pushToast({ type: 'error', title: msg });
          return;
        }
        parsedMetadata = parsed as Record<string, unknown>;
      } catch {
        const msg = 'Invalid JSON syntax in Custom Metadata.';
        setFormValidationError(msg);
        pushToast({ type: 'error', title: msg });
        return;
      }
    }

    setSavingProduct(true);
    try {
      const parsedBonusMoves = bonusMoves.trim() === '' ? null : Number(bonusMoves);
      const parsedBonusMixers = bonusMixers.trim() === '' ? null : Number(bonusMixers);
      const parsedScoreSurge = scoreSurge.trim() === '' ? null : Number(scoreSurge);
      const parsedDurationHours = durationHours.trim() === '' ? null : Number(durationHours);
      const parsedMaxClaims = maxClaims.trim() === '' ? 1 : Number(maxClaims);
      const parsedCooldownSeconds = cooldownSeconds.trim() === '' ? 0 : Number(cooldownSeconds);
      const parsedRotationDelaySeconds =
        rotationDelaySeconds.trim() === '' ? 0 : Number(rotationDelaySeconds);
      const parsedStartsAtMs = startsAtMsInput.trim() === '' ? null : Number(startsAtMsInput);

      const payload: Record<string, unknown> = {
        productUid: productUid.trim() || undefined,
        name: name.trim(),
        itemType,
        offer_type: offerType,
        max_claims: parsedMaxClaims,
        post_claim_hide: postClaimHide,
        cooldown_seconds: parsedCooldownSeconds,
        rotation_delay_seconds: parsedRotationDelaySeconds,
        starts_at_ms: parsedStartsAtMs,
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
        cta_label: ctaLabel.trim(),
        bonus_moves: parsedBonusMoves,
        bonus_mixers: parsedBonusMixers,
        score_surge: parsedScoreSurge,
        duration_hours: parsedDurationHours,
        unclaimed_duration_hours: parsedDurationHours,
        reset_offer_timer: resetOfferTimer,
        metadata: parsedMetadata,
      };
      if (!resetOfferTimer) {
        if (expiresAtInput.trim()) {
          payload.expires_at = expiresAtInput.trim();
        } else if (parsedDurationHours === null) {
          payload.expires_at = null;
        }
      }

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
      if (sdkResponse !== null || sdkStoreResponse !== null) {
        await runLiveSdkCheck(true);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Validation failed.';
      setFormValidationError(msg);
      pushToast({
        type: 'error',
        title: 'Could not save product',
        description: msg,
      });
    } finally {
      setSavingProduct(false);
    }
  };

  const handleSaveDailyRewards = async (e: React.FormEvent) => {
    e.preventDefault();
    setDailySaving(true);
    setDailyError(null);
    try {
      const res = await apiRequest<{ daily_rewards: DailyRewardsConfigResponse }>(
        `/apps/${appId}/daily-rewards`,
        {
          method: 'PUT',
          body: JSON.stringify(dailyConfig),
        }
      );
      setDailyConfig(res.daily_rewards);
      pushToast({
        type: 'success',
        title: 'Daily Rewards config saved & synced to /api/v1/sdk/store',
      });
      await onDataChanged?.();
      if (sdkStoreResponse !== null) {
        await runLiveSdkCheck(true);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to save Daily Rewards config.';
      setDailyError(msg);
      pushToast({ type: 'error', title: 'Daily Rewards save rejected', description: msg });
    } finally {
      setDailySaving(false);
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

  const handleRestartOfferTimer = async (item: AppProductItem) => {
    setBusyProductId(item.id);
    try {
      const hours = item.duration_hours && item.duration_hours > 0 ? item.duration_hours : 24;
      await apiRequest(`/apps/${appId}/products/${item.id}/publish`, {
        method: 'POST',
        body: JSON.stringify({
          reset_offer_timer: true,
          duration_hours: hours,
        }),
      });
      pushToast({
        type: 'success',
        title: `Restarted ${hours}h offer timer for "${item.name}"`,
      });
      await loadProducts();
      await onDataChanged?.();
      if (sdkResponse !== null || sdkStoreResponse !== null) {
        await runLiveSdkCheck(true);
      }
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Failed to restart offer timer',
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

  const sdkStoreUrl = useMemo(() => {
    const encoded = encodeURIComponent(packageName);
    return `/api/v1/sdk/store?package_name=${encoded}`;
  }, [packageName]);

  const runLiveSdkCheck = async (silent = false) => {
    setSdkLoading(true);
    try {
      const ts = Date.now();
      const headers = {
        'X-Package-Name': packageName,
        Accept: 'application/json',
      };
      const [productsRes, storeRes] = await Promise.all([
        fetch(`${sdkProductsUrl}&_ts=${ts}`, { method: 'GET', headers, cache: 'no-store' }),
        fetch(`${sdkStoreUrl}&_ts=${ts}`, { method: 'GET', headers, cache: 'no-store' }),
      ]);
      const [productsText, storeText] = await Promise.all([productsRes.text(), storeRes.text()]);
      setSdkHttpStatus(productsRes.status);
      setSdkStoreStatus(storeRes.status);

      try {
        const parsed = JSON.parse(productsText) as LiveSdkProductsResponse;
        setSdkResponse(parsed);
        setSdkRawJson(JSON.stringify(parsed, null, 2));
      } catch {
        setSdkResponse(null);
        setSdkRawJson(productsText);
      }

      try {
        const parsedStore = JSON.parse(storeText) as LiveSdkProductsResponse;
        setSdkStoreResponse(parsedStore);
        setSdkStoreRawJson(JSON.stringify(parsedStore, null, 2));
      } catch {
        setSdkStoreResponse(null);
        setSdkStoreRawJson(storeText);
      }

      if (!silent) {
        pushToast({
          type: productsRes.ok && storeRes.ok ? 'success' : 'error',
          title:
            productsRes.ok && storeRes.ok
              ? `Live App Products & Store synced (HTTP ${storeRes.status})`
              : `SDK returned HTTP ${productsRes.status} / ${storeRes.status}`,
        });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Network error';
      setSdkRawJson(msg);
      setSdkStoreRawJson(msg);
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
              Published items sync immediately to{' '}
              <code className="mx-0.5 rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] text-slate-800 dark:bg-slate-800 dark:text-slate-200">
                {sdkStoreUrl}
              </code>
              . Draft, unpublished, and deleted items stay hidden.
            </p>
            <div className="inline-flex flex-wrap items-center gap-1.5 rounded border border-amber-200 bg-amber-50/70 px-2.5 py-1 text-[11px] text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-300">
              <span className="font-semibold">Android Sync Note:</span>
              <span>
                <code className="font-mono">/api/v1/sdk/products</code> is not currently consumed by{' '}
                <code className="font-mono">AegisClient.kt</code> — Android reads{' '}
                <code className="font-mono">/api/v1/sdk/store</code>.
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-4 pt-1 text-[11px] font-mono">
              <span className="text-emerald-700 dark:text-emerald-400">
                {Math.max(
                  summary.published,
                  products.filter((p) => p.status === 'published').length
                )}{' '}
                published live
              </span>
              {sdkStoreResponse?.published_count !== undefined && (
                <span className="text-blue-700 dark:text-blue-400">
                  /store live: {sdkStoreResponse.published_count}
                </span>
              )}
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

          {/* Explicit Offer Lifecycle, Claim-to-Expire & Cooldown */}
          <div className="space-y-3 rounded-lg border border-blue-200 bg-blue-50/40 p-3.5 dark:border-blue-900/50 dark:bg-blue-950/20">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h4 className="font-semibold text-slate-900 dark:text-slate-100">
                  Offer Lifecycle, Claim-to-Expire &amp; Rewards (<code className="font-mono text-[11px]">/api/v1/sdk/store</code>)
                </h4>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  Explicit backend-enforced lifecycle fields: per-user claims, cooldown after claim, unclaimed expiry duration, and rotation delay.
                </p>
              </div>
              <button
                type="button"
                onClick={apply24hFlashOfferPreset}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-blue-300 bg-white px-3 font-medium text-blue-700 hover:bg-blue-50 dark:border-blue-800 dark:bg-slate-950 dark:text-blue-300"
              >
                <Zap className="h-3.5 w-3.5" />
                24h Flash Offer Preset
              </button>
            </div>

            {formValidationError && (
              <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-[11px] text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
                {formValidationError}
              </div>
            )}

            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div>
                <label htmlFor="prod-offer-type" className="block font-medium text-slate-700 dark:text-slate-300">
                  Offer Type (<code className="font-mono text-[10px]">offer_type</code>)
                </label>
                <select
                  id="prod-offer-type"
                  value={offerType}
                  onChange={(e) => setOfferType(e.target.value as typeof offerType)}
                  className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-3 dark:border-slate-700 dark:bg-slate-950"
                >
                  <option value="standard">standard</option>
                  <option value="timed_offer">timed_offer</option>
                  <option value="flash_offer">flash_offer</option>
                  <option value="daily_offer">daily_offer</option>
                  <option value="one_time_offer">one_time_offer</option>
                  <option value="recurring_offer">recurring_offer</option>
                </select>
              </div>
              <div>
                <label htmlFor="prod-max-claims" className="block font-medium text-slate-700 dark:text-slate-300">
                  Max Claims (<code className="font-mono text-[10px]">max_claims</code>)
                </label>
                <input
                  id="prod-max-claims"
                  type="number"
                  min="1"
                  step="1"
                  value={maxClaims}
                  onChange={(e) => setMaxClaims(e.target.value)}
                  className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-3 font-mono dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <div>
                <label htmlFor="prod-cooldown-seconds" className="block font-medium text-slate-700 dark:text-slate-300">
                  Cooldown After Claim (sec) {Number(cooldownSeconds) > 0 && `= ${(Number(cooldownSeconds) / 3600).toFixed(1)}h`}
                </label>
                <input
                  id="prod-cooldown-seconds"
                  type="number"
                  min="0"
                  step="1"
                  value={cooldownSeconds}
                  onChange={(e) => setCooldownSeconds(e.target.value)}
                  placeholder="21600 (6h)"
                  className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-3 font-mono dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <div>
                <label htmlFor="prod-rotation-delay" className="block font-medium text-slate-700 dark:text-slate-300">
                  Unclaimed Rotation Delay (sec) {Number(rotationDelaySeconds) > 0 && `= ${(Number(rotationDelaySeconds) / 3600).toFixed(1)}h`}
                </label>
                <input
                  id="prod-rotation-delay"
                  type="number"
                  min="0"
                  step="1"
                  value={rotationDelaySeconds}
                  onChange={(e) => setRotationDelaySeconds(e.target.value)}
                  placeholder="3600 (1h)"
                  className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-3 font-mono dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div>
                <label htmlFor="prod-duration-hours" className="block font-medium text-slate-700 dark:text-slate-300">
                  Unclaimed Duration (Hours)
                </label>
                <input
                  id="prod-duration-hours"
                  type="number"
                  min="0.5"
                  step="0.5"
                  max="8760"
                  value={durationHours}
                  onChange={(e) => setDurationHours(e.target.value)}
                  placeholder="24"
                  className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-3 font-mono dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <div>
                <label htmlFor="prod-starts-at-ms" className="block font-medium text-slate-700 dark:text-slate-300">
                  Starts At ms (optional)
                </label>
                <input
                  id="prod-starts-at-ms"
                  value={startsAtMsInput}
                  onChange={(e) => setStartsAtMsInput(e.target.value)}
                  disabled={resetOfferTimer}
                  placeholder="Auto on publish"
                  className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-3 font-mono text-[11px] disabled:opacity-50 dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <div>
                <label htmlFor="prod-expires-at" className="block font-medium text-slate-700 dark:text-slate-300">
                  Expires At ISO / ms (optional)
                </label>
                <input
                  id="prod-expires-at"
                  value={expiresAtInput}
                  onChange={(e) => setExpiresAtInput(e.target.value)}
                  disabled={resetOfferTimer}
                  placeholder="Auto from unclaimed_duration_hours"
                  className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-3 font-mono text-[11px] disabled:opacity-50 dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <div className="flex items-end pb-2">
                <label className="inline-flex items-center gap-2 font-medium text-slate-700 dark:text-slate-300">
                  <input
                    type="checkbox"
                    checked={postClaimHide}
                    onChange={(e) => setPostClaimHide(e.target.checked)}
                  />
                  <span>Hide after claim (<code className="font-mono text-[10px]">post_claim_hide</code>)</span>
                </label>
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div>
                <label htmlFor="prod-cta-label" className="block font-medium text-slate-700 dark:text-slate-300">
                  CTA Button Label
                </label>
                <input
                  id="prod-cta-label"
                  value={ctaLabel}
                  onChange={(e) => setCtaLabel(e.target.value)}
                  placeholder="Claim Offer"
                  className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-3 dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <div>
                <label htmlFor="prod-bonus-moves" className="block font-medium text-slate-700 dark:text-slate-300">
                  Bonus Moves
                </label>
                <input
                  id="prod-bonus-moves"
                  type="number"
                  min="0"
                  value={bonusMoves}
                  onChange={(e) => setBonusMoves(e.target.value)}
                  placeholder="5"
                  className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-3 font-mono dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <div>
                <label htmlFor="prod-bonus-mixers" className="block font-medium text-slate-700 dark:text-slate-300">
                  Candy Mixers (<code className="font-mono">bonus_mixers</code>)
                </label>
                <input
                  id="prod-bonus-mixers"
                  type="number"
                  min="0"
                  value={bonusMixers}
                  onChange={(e) => setBonusMixers(e.target.value)}
                  placeholder="1"
                  className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-3 font-mono dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <div>
                <label htmlFor="prod-score-surge" className="block font-medium text-slate-700 dark:text-slate-300">
                  Score Surge Multiplier
                </label>
                <input
                  id="prod-score-surge"
                  type="number"
                  step="0.1"
                  min="0"
                  value={scoreSurge}
                  onChange={(e) => setScoreSurge(e.target.value)}
                  placeholder="2"
                  className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-3 font-mono dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
            </div>

            <label className="inline-flex items-center gap-2 font-medium text-slate-700 dark:text-slate-300">
              <input
                type="checkbox"
                checked={resetOfferTimer}
                onChange={(e) => setResetOfferTimer(e.target.checked)}
              />
              <span>Start / Restart countdown from now when saved</span>
            </label>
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
                Strict Metadata JSON (canonical keys validated server-side)
              </label>
              <textarea
                id="prod-meta"
                rows={4}
                value={metadataText}
                onChange={(e) => {
                  setMetadataText(e.target.value);
                  setFormValidationError(null);
                }}
                placeholder='{"on_claim":"hide_and_cooldown","on_unclaimed_expiry":"rotate_after_delay","booster_qty":2,"cooldown_hours":6,"unclaimed_duration_hours":24,"next_offer_delay_hours":1,"bonus_coins":250,"color_bomb":1,"crystal_smash":1}'
                className="mt-1 w-full rounded-lg border border-slate-200 p-2.5 font-mono text-[11px] dark:border-slate-700 dark:bg-slate-950"
              />
              <p className="mt-1 font-mono text-[10px] text-slate-500">
                Keys: on_claim, on_unclaimed_expiry, booster_qty, cooldown_hours, unclaimed_duration_hours, next_offer_delay_hours, bonus_coins, color_bomb, crystal_smash
              </p>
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
                        {(item.badge || item.offerLabel) && (
                          <span className="font-mono text-[11px] font-semibold text-amber-700 dark:text-amber-400">
                            {item.badge || item.offerLabel}
                          </span>
                        )}
                        {(item.duration_hours || item.expires_at) && (
                          <span
                            className={`font-mono text-[11px] font-semibold ${
                              item.is_active === false
                                ? 'text-red-600 dark:text-red-400'
                                : 'text-emerald-700 dark:text-emerald-400'
                            }`}
                          >
                            {item.is_active === false
                              ? 'EXPIRED'
                              : item.duration_hours
                                ? `${item.duration_hours}h LIVE TIMER`
                                : 'ACTIVE TIMER'}
                          </span>
                        )}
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
                        {item.bonus_moves ? (
                          <span className="font-mono text-blue-700 dark:text-blue-400">
                            +{item.bonus_moves} Moves
                          </span>
                        ) : null}
                        {item.bonus_mixers ? (
                          <span className="font-mono text-indigo-700 dark:text-indigo-400">
                            +{item.bonus_mixers} Mixers
                          </span>
                        ) : null}
                        {item.score_surge ? (
                          <span className="font-mono text-purple-700 dark:text-purple-400">
                            {item.score_surge}x Score Surge
                          </span>
                        ) : null}
                        {item.cta_label && (
                          <span className="font-mono text-slate-500">
                            CTA: &ldquo;{item.cta_label}&rdquo;
                          </span>
                        )}
                        {item.expires_at && (
                          <span className="font-mono text-slate-500">
                            Expires {new Date(item.expires_at).toLocaleString()}
                          </span>
                        )}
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
                      {(item.item_type === 'offer' || (item.duration_hours ?? 0) > 0 || Boolean(item.expires_at)) && (
                        <button
                          type="button"
                          disabled={isBusy}
                          aria-label={`Restart 24h timer for ${item.name}`}
                          onClick={() => void handleRestartOfferTimer(item)}
                          className="inline-flex h-8 items-center gap-1 rounded border border-blue-200 px-2.5 text-blue-700 hover:bg-blue-50 disabled:opacity-50 dark:border-blue-800 dark:text-blue-300 dark:hover:bg-blue-950/30"
                        >
                          <RefreshCw className="h-3 w-3" />
                          Restart {item.duration_hours && item.duration_hours > 0 ? `${item.duration_hours}h` : '24h'}
                        </button>
                      )}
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

      {/* Dedicated Daily Rewards Remote Control (separate from offer metadata) */}
      <section className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 text-xs dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3 dark:border-slate-800">
          <div>
            <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
              Daily Rewards Remote Control
            </h3>
            <p className="text-slate-500">
              Dedicated 7-day reward config synced to <code className="font-mono text-[11px]">/api/v1/sdk/store</code> &amp; <code className="font-mono text-[11px]">/api/v1/sdk/remote-config</code> (separate from offer metadata).
            </p>
          </div>
          {dailyLoading && <span className="font-mono text-[11px] text-slate-500">Loading...</span>}
        </div>

        {dailyError && (
          <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-[11px] text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
            {dailyError}
          </div>
        )}

        <form onSubmit={handleSaveDailyRewards} className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
            <label className="flex items-center gap-2 rounded-lg border border-slate-200 px-3 py-2 dark:border-slate-700">
              <input
                type="checkbox"
                disabled={!canManage}
                checked={dailyConfig.daily_bonus_enabled}
                onChange={(e) =>
                  setDailyConfig((prev) => ({ ...prev, daily_bonus_enabled: e.target.checked }))
                }
              />
              <span className="font-mono text-[11px]">daily_bonus_enabled</span>
            </label>
            <label className="flex items-center gap-2 rounded-lg border border-slate-200 px-3 py-2 dark:border-slate-700">
              <input
                type="checkbox"
                disabled={!canManage}
                checked={dailyConfig['2x_ad_multiplier_enabled']}
                onChange={(e) =>
                  setDailyConfig((prev) => ({
                    ...prev,
                    '2x_ad_multiplier_enabled': e.target.checked,
                  }))
                }
              />
              <span className="font-mono text-[11px]">2x_ad_multiplier_enabled</span>
            </label>
            <div>
              <label htmlFor="daily-tz" className="block font-medium text-slate-700 dark:text-slate-300">
                Reset Timezone (IANA)
              </label>
              <input
                id="daily-tz"
                disabled={!canManage}
                value={dailyConfig.reset_timezone}
                onChange={(e) =>
                  setDailyConfig((prev) => ({ ...prev, reset_timezone: e.target.value }))
                }
                placeholder="UTC"
                className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-3 font-mono dark:border-slate-700 dark:bg-slate-950"
              />
            </div>
            <div>
              <label htmlFor="daily-rollover" className="block font-medium text-slate-700 dark:text-slate-300">
                Rollover Hour (0–23)
              </label>
              <input
                id="daily-rollover"
                type="number"
                min="0"
                max="23"
                disabled={!canManage}
                value={dailyConfig.rollover_hour}
                onChange={(e) =>
                  setDailyConfig((prev) => ({
                    ...prev,
                    rollover_hour: Number(e.target.value) || 0,
                  }))
                }
                className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-3 font-mono dark:border-slate-700 dark:bg-slate-950"
              />
            </div>
            <div>
              <label htmlFor="daily-streak-rule" className="block font-medium text-slate-700 dark:text-slate-300">
                Missed-Streak Rule
              </label>
              <select
                id="daily-streak-rule"
                disabled={!canManage}
                value={dailyConfig.missed_streak_rule}
                onChange={(e) =>
                  setDailyConfig((prev) => ({
                    ...prev,
                    missed_streak_rule: e.target.value as DailyRewardsConfigResponse['missed_streak_rule'],
                  }))
                }
                className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-3 font-mono dark:border-slate-700 dark:bg-slate-950"
              >
                <option value="reset_to_day_1">reset_to_day_1</option>
                <option value="pause">pause</option>
                <option value="grace_1_day">grace_1_day</option>
              </select>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left font-mono text-[11px]">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500 dark:border-slate-700">
                  <th className="py-1.5 pr-3">Day</th>
                  <th className="py-1.5 pr-3">Label</th>
                  <th className="py-1.5 pr-3">Coins</th>
                  <th className="py-1.5 pr-3">Boosters</th>
                  <th className="py-1.5 pr-3">Mixers</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {dailyConfig.tiers.map((tier, idx) => (
                  <tr key={`day-${tier.day}`}>
                    <td className="py-1.5 pr-3 font-semibold">Day {tier.day}</td>
                    <td className="py-1.5 pr-3">
                      <input
                        disabled={!canManage}
                        value={tier.label}
                        onChange={(e) =>
                          setDailyConfig((prev) => ({
                            ...prev,
                            tiers: prev.tiers.map((t, i) =>
                              i === idx ? { ...t, label: e.target.value } : t
                            ),
                          }))
                        }
                        className="h-8 w-full min-w-[120px] rounded border border-slate-200 px-2 font-sans dark:border-slate-700 dark:bg-slate-950"
                      />
                    </td>
                    <td className="py-1.5 pr-3">
                      <input
                        type="number"
                        min="0"
                        disabled={!canManage}
                        value={tier.coins}
                        onChange={(e) =>
                          setDailyConfig((prev) => ({
                            ...prev,
                            tiers: prev.tiers.map((t, i) =>
                              i === idx ? { ...t, coins: Math.max(0, Math.floor(Number(e.target.value) || 0)) } : t
                            ),
                          }))
                        }
                        className="h-8 w-24 rounded border border-slate-200 px-2 dark:border-slate-700 dark:bg-slate-950"
                      />
                    </td>
                    <td className="py-1.5 pr-3">
                      <input
                        type="number"
                        min="0"
                        disabled={!canManage}
                        value={tier.boosters}
                        onChange={(e) =>
                          setDailyConfig((prev) => ({
                            ...prev,
                            tiers: prev.tiers.map((t, i) =>
                              i === idx ? { ...t, boosters: Math.max(0, Math.floor(Number(e.target.value) || 0)) } : t
                            ),
                          }))
                        }
                        className="h-8 w-24 rounded border border-slate-200 px-2 dark:border-slate-700 dark:bg-slate-950"
                      />
                    </td>
                    <td className="py-1.5 pr-3">
                      <input
                        type="number"
                        min="0"
                        disabled={!canManage}
                        value={tier.mixers}
                        onChange={(e) =>
                          setDailyConfig((prev) => ({
                            ...prev,
                            tiers: prev.tiers.map((t, i) =>
                              i === idx ? { ...t, mixers: Math.max(0, Math.floor(Number(e.target.value) || 0)) } : t
                            ),
                          }))
                        }
                        className="h-8 w-24 rounded border border-slate-200 px-2 dark:border-slate-700 dark:bg-slate-950"
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {canManage && (
            <div className="flex justify-end">
              <button
                type="submit"
                disabled={dailySaving}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-blue-600 px-4 font-medium text-white hover:bg-blue-700 disabled:opacity-50"
              >
                {dailySaving ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
                {dailySaving ? 'Saving Daily Rewards...' : 'Save Daily Rewards Config'}
              </button>
            </div>
          )}
        </form>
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
                const full = `${window.location.origin}${sdkStoreUrl}`;
                await navigator.clipboard.writeText(full).catch(() => {});
                setCopiedEndpoint(true);
                pushToast({ type: 'success', title: 'Copied live SDK Store URL' });
                setTimeout(() => setCopiedEndpoint(false), 1800);
              }}
              className="inline-flex h-8 items-center gap-1.5 rounded border border-slate-200 px-2.5 font-mono text-[11px] hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800"
            >
              {copiedEndpoint ? <Check className="h-3 w-3 text-emerald-600" /> : <Copy className="h-3 w-3" />}
              Copy Store URL
            </button>
            <a
              href={sdkStoreUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex h-8 items-center gap-1 rounded border border-slate-200 px-2.5 text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              <ExternalLink className="h-3 w-3" />
              Open /store JSON
            </a>
          </div>
        </div>

        <div className="space-y-1.5 rounded-lg bg-slate-50 p-2.5 font-mono text-[11px] text-slate-700 dark:bg-slate-950 dark:text-slate-300">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>GET {sdkStoreUrl}</span>
            <span className="text-emerald-700 dark:text-emerald-400">Active (Android AegisClient.kt)</span>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 text-slate-500">
            <span>GET {sdkProductsUrl}</span>
            <span className="text-amber-700 dark:text-amber-400">Not consumed by AegisClient.kt</span>
          </div>
        </div>

        {(sdkResponse || sdkStoreResponse) && (
          <div className="space-y-3 pt-1">
            <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px]">
              <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                /store HTTP {sdkStoreStatus} ({sdkStoreResponse?.published_count ?? sdkStoreResponse?.count ?? 0} published,{' '}
                {sdkStoreResponse?.offers?.length ?? 0} offers, featured_offer_id:{' '}
                {sdkStoreResponse?.featured_offer_id ?? 'null'}, server_time_ms:{' '}
                {sdkStoreResponse?.server_time_ms ?? 'n/a'}) · /products HTTP {sdkHttpStatus} ({sdkResponse?.count ?? 0})
              </span>
              {(sdkStoreResponse?.synced_at || sdkResponse?.synced_at) && (
                <span className="text-slate-500">
                  Synced{' '}
                  {new Date(
                    sdkStoreResponse?.synced_at || sdkResponse?.synced_at || ''
                  ).toLocaleTimeString()}
                </span>
              )}
            </div>

            {Array.isArray(sdkStoreResponse?.offers) && sdkStoreResponse.offers.length > 0 && (
              <div className="space-y-2">
                <p className="font-semibold text-slate-700 dark:text-slate-300">
                  Live Store Offers (<code className="font-mono">/api/v1/sdk/store</code>)
                </p>
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {sdkStoreResponse.offers.map((offer) => (
                    <div
                      key={`offer-${offer.id}`}
                      className="space-y-1 rounded-lg border border-blue-200 bg-blue-50/30 p-3 dark:border-blue-900/50 dark:bg-blue-950/10"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <p className="truncate font-semibold text-slate-900 dark:text-slate-100">
                          {offer.title || offer.name}
                        </p>
                        <span
                          className={`font-mono text-[10px] font-semibold ${
                            offer.is_active ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-500'
                          }`}
                        >
                          {offer.is_active ? 'ACTIVE' : 'EXPIRED'}
                        </span>
                      </div>
                      <p className="font-mono text-[10px] text-slate-500">
                        id: {offer.id} · type: {offer.offer_type ?? 'timed_offer'} · max_claims: {offer.max_claims ?? 1} · hide: {String(offer.post_claim_hide ?? true)}
                      </p>
                      <p className="font-mono text-[10px] text-slate-500">
                        cooldown_s: {offer.cooldown_seconds ?? 0} · dur_h: {offer.unclaimed_duration_hours ?? offer.duration_hours ?? 24} · rot_s: {offer.rotation_delay_seconds ?? 0}
                      </p>
                      <p className="font-mono text-[11px] text-slate-700 dark:text-slate-300">
                        +{offer.bonus_moves ?? 0} moves · +{offer.bonus_mixers ?? 0} mixers · {offer.score_surge ?? 1}x surge
                      </p>
                      {offer.expires_at_ms && (
                        <p className="truncate font-mono text-[10px] text-slate-500">
                          expires_at_ms: {offer.expires_at_ms} · next_offer_at_ms: {offer.next_offer_at_ms ?? 'null'}
                        </p>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="flex items-center gap-2 font-mono text-[11px]">
              <button
                type="button"
                onClick={() => setSdkJsonView('store')}
                className={`rounded border px-2.5 py-1 ${
                  sdkJsonView === 'store'
                    ? 'border-blue-600 bg-blue-600 text-white'
                    : 'border-slate-200 text-slate-600 dark:border-slate-700 dark:text-slate-300'
                }`}
              >
                /api/v1/sdk/store JSON
              </button>
              <button
                type="button"
                onClick={() => setSdkJsonView('products')}
                className={`rounded border px-2.5 py-1 ${
                  sdkJsonView === 'products'
                    ? 'border-blue-600 bg-blue-600 text-white'
                    : 'border-slate-200 text-slate-600 dark:border-slate-700 dark:text-slate-300'
                }`}
              >
                /api/v1/sdk/products JSON (not read by Android)
              </button>
            </div>

            <pre className="max-h-56 overflow-auto rounded-lg border border-slate-200 bg-slate-50 p-3 font-mono text-[11px] dark:border-slate-800 dark:bg-slate-950">
              {sdkJsonView === 'store' ? sdkStoreRawJson || sdkRawJson : sdkRawJson}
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
