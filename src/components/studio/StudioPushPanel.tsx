import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  CalendarClock,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Eye,
  Inbox,
  RefreshCw,
  Send,
  ShieldAlert,
  Smartphone,
  Trash2,
  X,
} from 'lucide-react';
import { CopyButton } from '../common/CopyButton';
import { useToast } from '../common/Toast';
import { useAuth } from '../../contexts/AuthContext';
import { apiRequest } from '../../lib/api';

interface PushSummaryResponse {
  app: {
    id: number;
    name: string;
    packageName: string;
    currentVersion: string;
  };
  credentials: {
    configured: boolean;
    projectId: string;
    firebaseProjectId: string;
    clientEmailMasked: string;
    defaultTopic: string;
    updatedAt: string | null;
  };
  firebaseConflictWarning: {
    field: string;
    sourceA: string;
    sourceB: string;
    status: string;
    note: string;
  } | null;
  eligibility: {
    totalRegistered: number;
    eligibleCount: number;
    adminTestCount: number;
    permissionDeniedCount: number;
    optedOutCount: number;
    invalidOrExpiredCount: number;
    unregisteredCount: number;
    segmentExcludedCount: number;
  };
  campaigns: {
    total: number;
    draft: number;
    scheduled: number;
    completed: number;
    partial: number;
    failed: number;
    cancelled: number;
  };
  inbox: {
    total: number;
    active: number;
  };
  availableEvents: Array<{
    id: number;
    title: string;
    category: string;
    status: string;
    startsAt: string | null;
    notificationTitle: string;
    notificationBody: string;
  }>;
  security?: {
    encryptionConfigured: boolean;
    sdkAuthMode: 'api_key_enforced' | 'legacy_compatible_token_bound';
    subrequestBudgetDefault: number;
    maxDevicesPerInvocation: number;
  };
  checklist: Array<{
    id: string;
    area: string;
    requirement: string;
    backendStatus: 'ready' | 'config_required';
    androidStatus: 'verify_in_apk' | 'requires_aab_update';
    notes: string;
  }>;
}

interface PushCampaignRow {
  id: number;
  campaignUid: string;
  eventId: number | null;
  title: string;
  body: string;
  imageUrl: string;
  deepLink: string;
  screen: string;
  level: string;
  externalUrl: string;
  channelId: string;
  category: string;
  sendPush: boolean;
  sendInApp: boolean;
  targetMode: string;
  targetTopic: string;
  status: string;
  scheduledAt: string | null;
  autoEventEnabled: boolean;
  eventTriggerType: string;
  eligibleCount: number;
  acceptedCount: number;
  failedCount: number;
  invalidTokenCount: number;
  permissionDeniedCount: number;
  optedOutCount: number;
  cursorDeviceId?: number;
  errorSummary: string;
  createdAt: string;
  completedAt: string | null;
}

interface PushDeliveryLogRow {
  id: number;
  deviceId: number | null;
  tokenPreview: string;
  status: string;
  httpStatus: number;
  fcmMessageId: string;
  errorCode: string;
  errorMessage: string;
  attemptCount: number;
  createdAt: string;
}

interface MaskedDeviceRow {
  id: number;
  deviceUid: string;
  tokenPreview: string;
  tokenHashPrefix: string;
  externalUserId: string;
  platform: string;
  appVersion: string;
  versionCode: number;
  deviceModel: string;
  locale: string;
  topics: string[];
  notificationsGranted: boolean | null;
  optInSystem: boolean;
  optInEvents: boolean;
  optInPromotions: boolean;
  isAdminTestDevice: boolean;
  status: string;
  lastErrorCode: string;
  lastSeenAt: string;
}

interface InboxItemRow {
  id: number;
  notificationUid: string;
  title: string;
  body: string;
  imageUrl: string;
  category: string;
  deepLink: string;
  screen: string;
  level: string;
  externalUrl: string;
  active: boolean;
  priority: number;
  publishedAt: string;
}

interface StudioPushPanelProps {
  appId: number | null;
  onNavigate?: (viewId: string) => void;
}

type PushTab = 'compose' | 'campaigns' | 'devices' | 'inbox' | 'checklist';

function statusColorClass(status: string): string {
  switch (status) {
    case 'completed':
    case 'active':
    case 'accepted':
    case 'ready':
      return 'text-emerald-600 dark:text-emerald-400';
    case 'partial':
    case 'scheduled':
    case 'processing':
    case 'config_required':
    case 'verify_in_apk':
      return 'text-amber-600 dark:text-amber-400';
    case 'failed':
    case 'invalid':
    case 'invalid_token':
    case 'expired':
      return 'text-rose-600 dark:text-rose-400';
    case 'cancelled':
    case 'unregistered':
      return 'text-slate-500 dark:text-slate-400';
    default:
      return 'text-slate-600 dark:text-slate-300';
  }
}

export const StudioPushPanel: React.FC<StudioPushPanelProps> = ({ appId, onNavigate }) => {
  const { hasPerm } = useAuth();
  const { pushToast } = useToast();
  const canManage = hasPerm('apps.manage');
  const canSend = hasPerm('notifications.send');

  const [tab, setTab] = useState<PushTab>('compose');
  const [summary, setSummary] = useState<PushSummaryResponse | null>(null);
  const [campaigns, setCampaigns] = useState<PushCampaignRow[]>([]);
  const [devices, setDevices] = useState<MaskedDeviceRow[]>([]);
  const [devicesTotal, setDevicesTotal] = useState(0);
  const [inboxItems, setInboxItems] = useState<InboxItemRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Expanded delivery logs
  const [expandedCampaignId, setExpandedCampaignId] = useState<number | null>(null);
  const [campaignLogs, setCampaignLogs] = useState<PushDeliveryLogRow[]>([]);
  const [logsLoading, setLogsLoading] = useState(false);

  // Broadcast confirmation modal
  const [confirmBroadcastOpen, setConfirmBroadcastOpen] = useState(false);

  // Compose Form State
  const [form, setForm] = useState({
    title: '',
    body: '',
    imageUrl: '',
    category: 'announcement' as 'system' | 'event' | 'promotion' | 'announcement',
    channelId: 'candy_mind_match_alerts',
    screen: 'home',
    level: '',
    deepLink: '',
    externalUrl: '',
    eventId: '',
    eventTriggerType: '',
    autoEventEnabled: false,
    sendPush: true,
    sendInApp: true,
    targetMode: 'admin_test' as 'all_eligible' | 'admin_test' | 'topic' | 'segment',
    targetTopic: 'all_users',
    segmentLocale: '',
    segmentMinVersionCode: '',
    scheduledAt: '',
    idempotencyKey: `camp_${Date.now()}`,
  });

  const qs = useMemo(() => (appId ? `?appId=${appId}` : ''), [appId]);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const catParam = appId ? `?appId=${appId}&category=${form.category}` : `?category=${form.category}`;
      const [sumRes, campRes, devRes, inboxRes] = await Promise.all([
        apiRequest<PushSummaryResponse>(`/studio/push/summary${catParam}`),
        apiRequest<{ campaigns: PushCampaignRow[] }>(`/studio/push/campaigns${qs}`),
        apiRequest<{ devices: MaskedDeviceRow[]; total: number }>(`/studio/push/devices${qs}`),
        apiRequest<{ items: InboxItemRow[] }>(`/studio/push/inbox${qs}`),
      ]);
      setSummary(sumRes);
      setCampaigns(campRes.campaigns || []);
      setDevices(devRes.devices || []);
      setDevicesTotal(devRes.total || 0);
      setInboxItems(inboxRes.items || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load Push & Inbox Center.');
    } finally {
      setLoading(false);
    }
  }, [appId, form.category, qs]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleEventSelect = (eventIdStr: string) => {
    const matched = summary?.availableEvents.find((e) => String(e.id) === eventIdStr);
    setForm((prev) => ({
      ...prev,
      eventId: eventIdStr,
      eventTriggerType: eventIdStr ? prev.eventTriggerType || 'event_live' : '',
      autoEventEnabled: false,
      title: matched && !prev.title ? matched.notificationTitle || `${matched.title} is live` : prev.title,
      body:
        matched && !prev.body
          ? matched.notificationBody || `Celebrate ${matched.title} inside Candy Mind Match.`
          : prev.body,
      category: matched ? 'event' : prev.category,
    }));
  };

  const buildPayload = (action: 'draft' | 'schedule' | 'send_now', overrideMode?: 'admin_test') => ({
    appId: summary?.app.id ?? appId ?? undefined,
    action,
    title: form.title.trim(),
    body: form.body.trim(),
    imageUrl: form.imageUrl.trim(),
    category: form.category,
    channelId: form.channelId,
    screen: form.screen === 'none' ? '' : form.screen,
    level: form.level.trim(),
    deepLink: form.deepLink.trim(),
    externalUrl: form.externalUrl.trim(),
    eventId: form.eventId ? Number(form.eventId) : null,
    eventTriggerType: form.eventId ? form.eventTriggerType.trim() : '',
    autoEventEnabled: form.eventId ? form.autoEventEnabled : false,
    sendPush: form.sendPush,
    sendInApp: form.sendInApp,
    targetMode: overrideMode || form.targetMode,
    targetTopic: form.targetTopic.trim() || 'all_users',
    segmentFilter:
      form.targetMode === 'segment'
        ? {
            locale: form.segmentLocale.trim() || undefined,
            minVersionCode: form.segmentMinVersionCode ? Number(form.segmentMinVersionCode) : undefined,
          }
        : {},
    scheduledAt:
      action === 'schedule' && form.scheduledAt
        ? new Date(form.scheduledAt).toISOString()
        : null,
    idempotencyKey: action === 'send_now' ? form.idempotencyKey : '',
  });

  const submitCampaign = async (
    action: 'draft' | 'schedule' | 'send_now',
    overrideMode?: 'admin_test'
  ) => {
    if (!form.title.trim() || !form.body.trim()) {
      pushToast({
        title: 'Missing fields',
        description: 'Enter both a notification title and message body.',
        type: 'error',
      });
      return;
    }
    if (!form.sendPush && !form.sendInApp) {
      pushToast({
        title: 'Select a channel',
        description: 'Enable External Android Push, In-Game Notification Inbox, or both.',
        type: 'error',
      });
      return;
    }
    if (action === 'schedule' && !form.scheduledAt) {
      pushToast({
        title: 'Pick a schedule time',
        description: 'Choose a future date and time before scheduling.',
        type: 'error',
      });
      return;
    }

    setSubmitting(true);
    try {
      const res = await apiRequest<{
        ok: boolean;
        deduplicated?: boolean;
        campaign: PushCampaignRow;
        warnings?: string[];
      }>('/studio/push/campaigns', {
        method: 'POST',
        body: JSON.stringify(buildPayload(action, overrideMode)),
      });

      setConfirmBroadcastOpen(false);
      pushToast({
        title:
          action === 'draft'
            ? 'Draft saved'
            : action === 'schedule'
              ? 'Campaign scheduled'
              : res.campaign.status === 'completed'
                ? 'Campaign processed'
                : `Campaign status: ${res.campaign.status}`,
        description:
          res.warnings && res.warnings.length > 0
            ? res.warnings[0]
            : res.campaign.errorSummary ||
              `Eligible: ${res.campaign.eligibleCount} · Accepted: ${res.campaign.acceptedCount} · Failed: ${res.campaign.failedCount}`,
        type:
          res.campaign.status === 'failed'
            ? 'error'
            : res.campaign.status === 'partial' || (res.warnings?.length ?? 0) > 0
              ? 'warning'
              : 'success',
      });

      setForm((prev) => ({
        ...prev,
        idempotencyKey: `camp_${Date.now()}`,
      }));
      if (action !== 'draft') setTab('campaigns');
      await loadAll();
    } catch (err) {
      pushToast({
        title: 'Campaign action failed',
        description: err instanceof Error ? err.message : 'Unable to save or send campaign.',
        type: 'error',
      });
    } finally {
      setSubmitting(false);
    }
  };

  const toggleLogs = async (campaignId: number) => {
    if (expandedCampaignId === campaignId) {
      setExpandedCampaignId(null);
      return;
    }
    setExpandedCampaignId(campaignId);
    setLogsLoading(true);
    try {
      const res = await apiRequest<{ logs: PushDeliveryLogRow[] }>(
        `/studio/push/campaigns/${campaignId}?limit=100`
      );
      setCampaignLogs(res.logs || []);
    } catch {
      setCampaignLogs([]);
    } finally {
      setLogsLoading(false);
    }
  };

  const handleCampaignAction = async (
    campaignId: number,
    action: 'send-now' | 'cancel' | 'delete'
  ) => {
    try {
      if (action === 'delete') {
        await apiRequest(`/studio/push/campaigns/${campaignId}`, { method: 'DELETE' });
        pushToast({ title: 'Campaign deleted', type: 'success' });
      } else {
        await apiRequest(`/studio/push/campaigns/${campaignId}/${action}`, { method: 'POST' });
        pushToast({
          title: action === 'cancel' ? 'Campaign cancelled' : 'Campaign dispatched',
          type: 'success',
        });
      }
      await loadAll();
    } catch (err) {
      pushToast({
        title: 'Action failed',
        description: err instanceof Error ? err.message : 'Could not update campaign.',
        type: 'error',
      });
    }
  };

  const handleToggleAdminTest = async (device: MaskedDeviceRow) => {
    try {
      await apiRequest(`/studio/push/devices/${device.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ isAdminTestDevice: !device.isAdminTestDevice }),
      });
      pushToast({
        title: !device.isAdminTestDevice ? 'Marked as Admin Test Device' : 'Removed Admin Test flag',
        description: device.tokenPreview,
        type: 'success',
      });
      await loadAll();
    } catch (err) {
      pushToast({
        title: 'Update failed',
        description: err instanceof Error ? err.message : 'Could not update device.',
        type: 'error',
      });
    }
  };

  const handleDeleteDevice = async (device: MaskedDeviceRow) => {
    try {
      await apiRequest(`/studio/push/devices/${device.id}`, { method: 'DELETE' });
      pushToast({ title: 'Device removed', description: device.tokenPreview, type: 'success' });
      await loadAll();
    } catch (err) {
      pushToast({
        title: 'Delete failed',
        description: err instanceof Error ? err.message : 'Could not remove device.',
        type: 'error',
      });
    }
  };

  const handleDeleteInboxItem = async (itemId: number) => {
    try {
      await apiRequest(`/studio/push/inbox/${itemId}`, { method: 'DELETE' });
      pushToast({ title: 'Inbox item removed', type: 'success' });
      await loadAll();
    } catch (err) {
      pushToast({
        title: 'Delete failed',
        description: err instanceof Error ? err.message : 'Could not remove inbox notification.',
        type: 'error',
      });
    }
  };

  const levelExceedsV1Cap = Number(form.level) > 30;
  const elig = summary?.eligibility;

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="font-display text-xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
            Push &amp; Inbox Broadcast Center
          </h1>
          <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
            External Android FCM HTTP v1 notifications and synced in-game inbox ·{' '}
            {summary?.app.packageName || 'com.cyberking.candymindmatch'}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {onNavigate && (
            <button
              type="button"
              onClick={() => onNavigate('apps-connect')}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-200 px-3 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              FCM Credentials
            </button>
          )}
          <button
            type="button"
            onClick={() => void loadAll()}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-200 px-3 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-300"
        >
          {error}
        </div>
      )}

      {/* Credential & Firebase Project Conflict Notice */}
      {summary && (!summary.credentials.configured || summary.firebaseConflictWarning) && (
        <div className="rounded-xl border border-amber-200/80 bg-amber-50/70 p-4 text-xs dark:border-amber-900/50 dark:bg-amber-950/25">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
            <div className="space-y-1 text-amber-900 dark:text-amber-200">
              {!summary.credentials.configured && (
                <p>
                  <strong className="font-semibold">Firebase Service Account JSON not configured:</strong>{' '}
                  External Android push sends require uploading the Service Account JSON matching the released APK.
                  In-game inbox publishing and draft/schedule management remain available.
                </p>
              )}
              {summary.firebaseConflictWarning && (
                <p className="text-amber-800/90 dark:text-amber-300/90">
                  <strong className="font-semibold">Unverified Firebase Project Conflict:</strong>{' '}
                  <code className="font-mono">{summary.firebaseConflictWarning.sourceA}</code> vs{' '}
                  <code className="font-mono">{summary.firebaseConflictWarning.sourceB}</code>. Confirm which project matches the live APK{' '}
                  <code className="font-mono">google-services.json</code> before broadcasting to all players.
                </p>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Safe Copy & Centralized Vault Bar */}
      {summary && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-xs dark:border-slate-800 dark:bg-slate-900">
          <div className="flex flex-wrap items-center gap-3 text-slate-600 dark:text-slate-300">
            <span className="flex items-center gap-1">
              <span className="text-slate-500">Package:</span>
              <code className="font-mono font-medium">{summary.app.packageName}</code>
              <CopyButton value={summary.app.packageName} label="Package Name" variant="icon" />
            </span>
            {summary.credentials.projectId && (
              <span className="flex items-center gap-1">
                <span className="text-slate-500">Project:</span>
                <code className="font-mono font-medium">{summary.credentials.projectId}</code>
                <CopyButton value={summary.credentials.projectId} label="Project ID" variant="icon" />
              </span>
            )}
          </div>
          {onNavigate && (
            <button
              type="button"
              onClick={() => onNavigate('settings-vault')}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-200 px-3 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              Manage in Security Vault
            </button>
          )}
        </div>
      )}

      {/* Honest Eligibility Strip */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <div className="rounded-xl border border-slate-200 bg-white p-3.5 dark:border-slate-800 dark:bg-slate-900">
          <div className="text-[11px] text-slate-500 dark:text-slate-400">Eligible ({form.category})</div>
          <div className="mt-1 font-mono text-xl font-semibold tabular-nums text-emerald-600 dark:text-emerald-400">
            {elig?.eligibleCount ?? 0}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-3.5 dark:border-slate-800 dark:bg-slate-900">
          <div className="text-[11px] text-slate-500 dark:text-slate-400">Admin Test Devices</div>
          <div className="mt-1 font-mono text-xl font-semibold tabular-nums text-blue-600 dark:text-blue-400">
            {elig?.adminTestCount ?? 0}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-3.5 dark:border-slate-800 dark:bg-slate-900">
          <div className="text-[11px] text-slate-500 dark:text-slate-400">Permission Denied</div>
          <div className="mt-1 font-mono text-xl font-semibold tabular-nums text-amber-600 dark:text-amber-400">
            {elig?.permissionDeniedCount ?? 0}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-3.5 dark:border-slate-800 dark:bg-slate-900">
          <div className="text-[11px] text-slate-500 dark:text-slate-400">Opted Out</div>
          <div className="mt-1 font-mono text-xl font-semibold tabular-nums text-slate-700 dark:text-slate-200">
            {elig?.optedOutCount ?? 0}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-3.5 dark:border-slate-800 dark:bg-slate-900">
          <div className="text-[11px] text-slate-500 dark:text-slate-400">Invalid / Expired</div>
          <div className="mt-1 font-mono text-xl font-semibold tabular-nums text-rose-600 dark:text-rose-400">
            {elig?.invalidOrExpiredCount ?? 0}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-3.5 dark:border-slate-800 dark:bg-slate-900">
          <div className="text-[11px] text-slate-500 dark:text-slate-400">FCM Credentials</div>
          <div
            className={`mt-1.5 text-sm font-semibold ${
              summary?.credentials.configured
                ? 'text-emerald-600 dark:text-emerald-400'
                : 'text-amber-600 dark:text-amber-400'
            }`}
          >
            {summary?.credentials.configured ? 'Configured' : 'Missing'}
          </div>
        </div>
      </div>

      {/* Honest Security & Delivery Guardrails Summary */}
      {summary?.security && (
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 rounded-xl border border-slate-200 bg-slate-50/70 px-4 py-2.5 text-[11px] text-slate-600 dark:border-slate-800 dark:bg-slate-900/60 dark:text-slate-300">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <span>
              <strong className="font-semibold text-slate-800 dark:text-slate-100">Storage Protection:</strong>{' '}
              <span
                className={
                  summary.security.encryptionConfigured
                    ? 'font-medium text-emerald-700 dark:text-emerald-400'
                    : 'font-medium text-amber-700 dark:text-amber-400'
                }
              >
                {summary.security.encryptionConfigured
                  ? 'Encrypted (AES-256-GCM)'
                  : 'PUSH_ENCRYPTION_KEY not set'}
              </span>
            </span>
            <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">|</span>
            <span>
              <strong className="font-semibold text-slate-800 dark:text-slate-100">SDK Auth Mode:</strong>{' '}
              {summary.security.sdkAuthMode === 'api_key_enforced'
                ? 'API key enforced'
                : 'Legacy compatible · Token-bound inbox'}
            </span>
            <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">|</span>
            <span className="font-mono tabular-nums">
              Batch cap: {summary.security.maxDevicesPerInvocation} devices / {summary.security.subrequestBudgetDefault} subreq
            </span>
          </div>
        </div>
      )}

      {/* Sub-Tabs */}
      <div className="flex items-center gap-1 overflow-x-auto border-b border-slate-200 dark:border-slate-800">
        {(
          [
            { id: 'compose', label: 'Compose & Send', icon: Send },
            { id: 'campaigns', label: `Campaigns (${campaigns.length})`, icon: CalendarClock },
            { id: 'devices', label: `Devices (${devicesTotal})`, icon: Smartphone },
            { id: 'inbox', label: `In-App Inbox (${inboxItems.length})`, icon: Inbox },
            { id: 'checklist', label: 'Android AAB Checklist', icon: ShieldAlert },
          ] as Array<{ id: PushTab; label: string; icon: React.FC<{ className?: string }> }>
        ).map((t) => {
          const Icon = t.icon;
          const active = tab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={`inline-flex shrink-0 items-center gap-1.5 border-b-2 px-3 py-2.5 text-xs font-medium whitespace-nowrap transition-colors ${
                active
                  ? 'border-blue-600 text-blue-600 dark:border-blue-400 dark:text-blue-400'
                  : 'border-transparent text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              {t.label}
            </button>
          );
        })}
      </div>

      {/* Tab 1: Compose & Live Preview */}
      {tab === 'compose' && (
        <div className="grid gap-5 lg:grid-cols-12 lg:items-start">
          <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 lg:col-span-7 dark:border-slate-800 dark:bg-slate-900">
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="sm:col-span-2">
                <div className="flex items-center justify-between">
                  <label htmlFor="push-title" className="text-xs font-medium text-slate-700 dark:text-slate-300">
                    Notification Title
                  </label>
                  <span className="font-mono text-[11px] tabular-nums text-slate-400">
                    {form.title.length}/100
                  </span>
                </div>
                <input
                  id="push-title"
                  type="text"
                  maxLength={100}
                  value={form.title}
                  onChange={(e) => setForm((p) => ({ ...p, title: e.target.value }))}
                  placeholder="Diwali Bonus Event is Live!"
                  className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950"
                />
              </div>

              <div className="sm:col-span-2">
                <div className="flex items-center justify-between">
                  <label htmlFor="push-body" className="text-xs font-medium text-slate-700 dark:text-slate-300">
                    Message Body
                  </label>
                  <span className="font-mono text-[11px] tabular-nums text-slate-400">
                    {form.body.length}/500
                  </span>
                </div>
                <textarea
                  id="push-body"
                  rows={3}
                  maxLength={500}
                  value={form.body}
                  onChange={(e) => setForm((p) => ({ ...p, body: e.target.value }))}
                  placeholder="Open Candy Mind Match now to play the special event and claim today's reward."
                  className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950"
                />
              </div>

              <div className="sm:col-span-2">
                <label htmlFor="push-image" className="text-xs font-medium text-slate-700 dark:text-slate-300">
                  Optional HTTPS Image / Banner URL (≤2 MB recommended)
                </label>
                <input
                  id="push-image"
                  type="url"
                  value={form.imageUrl}
                  onChange={(e) => setForm((p) => ({ ...p, imageUrl: e.target.value }))}
                  placeholder="https://cdn.example.com/banner.png"
                  className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-3 text-xs font-mono focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950"
                />
              </div>

              <div>
                <label htmlFor="push-category" className="text-xs font-medium text-slate-700 dark:text-slate-300">
                  Category (Opt-in Group)
                </label>
                <select
                  id="push-category"
                  value={form.category}
                  onChange={(e) =>
                    setForm((p) => ({
                      ...p,
                      category: e.target.value as 'system' | 'event' | 'promotion' | 'announcement',
                    }))
                  }
                  className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950"
                >
                  <option value="announcement">Announcement (promotional opt-in)</option>
                  <option value="promotion">Promotion (promotional opt-in)</option>
                  <option value="event">Festival / Event (event opt-in)</option>
                  <option value="system">System Alert (system opt-in)</option>
                </select>
              </div>

              <div>
                <label htmlFor="push-channel" className="text-xs font-medium text-slate-700 dark:text-slate-300">
                  Android Notification Channel
                </label>
                <select
                  id="push-channel"
                  value={form.channelId}
                  onChange={(e) => setForm((p) => ({ ...p, channelId: e.target.value }))}
                  className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-mono focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950"
                >
                  <option value="candy_mind_match_alerts">candy_mind_match_alerts</option>
                  <option value="candy_mind_match_general">candy_mind_match_general</option>
                </select>
              </div>

              <div>
                <label htmlFor="push-screen" className="text-xs font-medium text-slate-700 dark:text-slate-300">
                  Open Screen on Tap
                </label>
                <select
                  id="push-screen"
                  value={form.screen}
                  onChange={(e) => setForm((p) => ({ ...p, screen: e.target.value }))}
                  className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950"
                >
                  <option value="home">Home</option>
                  <option value="notifications">Notification Inbox</option>
                  <option value="daily_rewards">Daily Rewards</option>
                  <option value="events">Events &amp; Festivals</option>
                  <option value="levels">Level Map</option>
                  <option value="play">Play Specific Level</option>
                  <option value="settings">Settings</option>
                </select>
              </div>

              <div>
                <label htmlFor="push-level" className="text-xs font-medium text-slate-700 dark:text-slate-300">
                  Target Level (optional, 1–200)
                </label>
                <input
                  id="push-level"
                  type="number"
                  min={1}
                  max={200}
                  value={form.level}
                  onChange={(e) => setForm((p) => ({ ...p, level: e.target.value }))}
                  placeholder="e.g. 10"
                  className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-3 text-xs tabular-nums focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950"
                />
                {levelExceedsV1Cap && (
                  <p className="mt-1 text-[11px] text-amber-600 dark:text-amber-400">
                    Exceeds v1.2.0 APK level cap (30). Confirm live APK supports 200 levels.
                  </p>
                )}
              </div>

              <div>
                <label htmlFor="push-deeplink" className="text-xs font-medium text-slate-700 dark:text-slate-300">
                  Deep Link (optional)
                </label>
                <input
                  id="push-deeplink"
                  type="text"
                  value={form.deepLink}
                  onChange={(e) => setForm((p) => ({ ...p, deepLink: e.target.value }))}
                  placeholder="candymindmatch://daily_rewards"
                  className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-3 text-xs font-mono focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950"
                />
              </div>

              <div>
                <label htmlFor="push-event" className="text-xs font-medium text-slate-700 dark:text-slate-300">
                  Link to Festival / Event (optional)
                </label>
                <select
                  id="push-event"
                  value={form.eventId}
                  onChange={(e) => handleEventSelect(e.target.value)}
                  className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950"
                >
                  <option value="">None</option>
                  {(summary?.availableEvents || []).map((ev) => (
                    <option key={ev.id} value={ev.id}>
                      {ev.title} ({ev.status})
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {form.eventId && (
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs dark:border-slate-800 dark:bg-slate-950/60">
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <label htmlFor="push-event-trigger" className="text-[11px] font-medium text-slate-600 dark:text-slate-300">
                      Event Trigger Key (prevents duplicate sends)
                    </label>
                    <select
                      id="push-event-trigger"
                      value={form.eventTriggerType}
                      onChange={(e) => setForm((p) => ({ ...p, eventTriggerType: e.target.value }))}
                      className="mt-1 h-8 w-full rounded border border-slate-200 bg-white px-2 text-xs dark:border-slate-700 dark:bg-slate-900"
                    >
                      <option value="event_live">Event Live</option>
                      <option value="reminder_1h">1 Hour Reminder</option>
                      <option value="last_day">Final Day Notice</option>
                    </select>
                  </div>
                  <label className="flex items-center gap-2 pt-4 text-xs text-slate-700 dark:text-slate-300">
                    <input
                      type="checkbox"
                      checked={form.autoEventEnabled}
                      onChange={(e) => setForm((p) => ({ ...p, autoEventEnabled: e.target.checked }))}
                      className="h-4 w-4 rounded border-slate-300"
                    />
                    <span>Enable auto-event trigger (off by default)</span>
                  </label>
                </div>
              </div>
            )}

            {/* Independent Channels */}
            <div className="border-t border-slate-100 pt-4 dark:border-slate-800">
              <div className="text-xs font-medium text-slate-700 dark:text-slate-300">Delivery Channels</div>
              <div className="mt-2 flex flex-wrap gap-5 text-xs">
                <label className="inline-flex items-center gap-2 text-slate-700 dark:text-slate-200">
                  <input
                    type="checkbox"
                    checked={form.sendPush}
                    onChange={(e) => setForm((p) => ({ ...p, sendPush: e.target.checked }))}
                    className="h-4 w-4 rounded border-slate-300"
                  />
                  <span>External Android Push (FCM HTTP v1)</span>
                </label>
                <label className="inline-flex items-center gap-2 text-slate-700 dark:text-slate-200">
                  <input
                    type="checkbox"
                    checked={form.sendInApp}
                    onChange={(e) => setForm((p) => ({ ...p, sendInApp: e.target.checked }))}
                    className="h-4 w-4 rounded border-slate-300"
                  />
                  <span>In-Game Notification Inbox (synced)</span>
                </label>
              </div>
            </div>

            {/* Audience Targeting & Schedule */}
            <div className="grid gap-4 border-t border-slate-100 pt-4 sm:grid-cols-2 dark:border-slate-800">
              <div>
                <label htmlFor="push-audience" className="text-xs font-medium text-slate-700 dark:text-slate-300">
                  Target Audience
                </label>
                <select
                  id="push-audience"
                  value={form.targetMode}
                  onChange={(e) =>
                    setForm((p) => ({
                      ...p,
                      targetMode: e.target.value as 'all_eligible' | 'admin_test' | 'topic' | 'segment',
                    }))
                  }
                  className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950"
                >
                  <option value="admin_test">Admin Test Devices ({elig?.adminTestCount ?? 0})</option>
                  <option value="all_eligible">
                    SEND TO ALL ELIGIBLE PLAYERS ({elig?.eligibleCount ?? 0})
                  </option>
                  <option value="topic">FCM Topic Broadcast</option>
                  <option value="segment">Filtered Segment</option>
                </select>
              </div>

              <div>
                <label htmlFor="push-schedule" className="text-xs font-medium text-slate-700 dark:text-slate-300">
                  Schedule Time (optional, Cron every 1 min)
                </label>
                <input
                  id="push-schedule"
                  type="datetime-local"
                  value={form.scheduledAt}
                  onChange={(e) => setForm((p) => ({ ...p, scheduledAt: e.target.value }))}
                  className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-3 text-xs focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950"
                />
              </div>

              {form.targetMode === 'topic' && (
                <div className="sm:col-span-2">
                  <label htmlFor="push-topic" className="text-xs font-medium text-slate-700 dark:text-slate-300">
                    FCM Topic Name
                  </label>
                  <input
                    id="push-topic"
                    type="text"
                    value={form.targetTopic}
                    onChange={(e) => setForm((p) => ({ ...p, targetTopic: e.target.value }))}
                    placeholder="all_users"
                    className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-3 text-xs font-mono focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>
              )}

              {form.targetMode === 'segment' && (
                <>
                  <div>
                    <label htmlFor="seg-locale" className="text-xs font-medium text-slate-700 dark:text-slate-300">
                      Locale Prefix (e.g. en, hi)
                    </label>
                    <input
                      id="seg-locale"
                      type="text"
                      value={form.segmentLocale}
                      onChange={(e) => setForm((p) => ({ ...p, segmentLocale: e.target.value }))}
                      placeholder="en"
                      className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-3 text-xs dark:border-slate-700 dark:bg-slate-950"
                    />
                  </div>
                  <div>
                    <label htmlFor="seg-vc" className="text-xs font-medium text-slate-700 dark:text-slate-300">
                      Min Version Code
                    </label>
                    <input
                      id="seg-vc"
                      type="number"
                      min={1}
                      value={form.segmentMinVersionCode}
                      onChange={(e) =>
                        setForm((p) => ({ ...p, segmentMinVersionCode: e.target.value }))
                      }
                      placeholder="11"
                      className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-3 text-xs tabular-nums dark:border-slate-700 dark:bg-slate-950"
                    />
                  </div>
                </>
              )}
            </div>

            {/* Action Bar */}
            <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 pt-4 dark:border-slate-800">
              <button
                type="button"
                disabled={submitting || !canManage}
                onClick={() => void submitCampaign('draft')}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-200 px-3.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                Save Draft
              </button>
              <button
                type="button"
                disabled={submitting || !canManage}
                onClick={() => void submitCampaign('schedule')}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 px-3.5 text-xs font-medium text-blue-700 hover:bg-blue-100 disabled:opacity-50 dark:border-blue-800 dark:bg-blue-950/50 dark:text-blue-300"
              >
                <CalendarClock className="h-3.5 w-3.5" />
                Schedule
              </button>
              <button
                type="button"
                disabled={submitting || !canSend}
                onClick={() => void submitCampaign('send_now', 'admin_test')}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-200 px-3.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                Test Send
              </button>
              <button
                type="button"
                disabled={submitting || !canSend}
                onClick={() => {
                  if (form.targetMode === 'all_eligible') {
                    setConfirmBroadcastOpen(true);
                  } else {
                    void submitCampaign('send_now');
                  }
                }}
                className="ml-auto inline-flex h-9 items-center gap-1.5 rounded-lg bg-blue-600 px-4 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
              >
                <Send className="h-3.5 w-3.5" />
                {form.targetMode === 'all_eligible' ? 'SEND TO ALL ELIGIBLE PLAYERS' : 'Send Now'}
              </button>
            </div>
          </div>

          {/* Right: Live Android Shade + In-Game Inbox Previews */}
          <div className="space-y-4 lg:col-span-5">
            <div className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
              <div className="flex items-center gap-2 text-xs font-semibold text-slate-900 dark:text-slate-100">
                <Eye className="h-4 w-4 text-blue-500" />
                Android Lock-Screen Preview
              </div>
              <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                Channel: <code className="font-mono">{form.channelId}</code> · Priority: HIGH
              </p>

              <div className="mt-4 rounded-2xl border border-slate-700/80 bg-slate-950 p-4 text-slate-100 shadow-sm">
                <div className="flex items-center justify-between text-[11px] text-slate-400">
                  <div className="flex items-center gap-2">
                    <span className="inline-flex h-5 w-5 items-center justify-center rounded-md bg-pink-600 text-[10px] font-bold text-white">
                      C
                    </span>
                    <span className="font-medium text-slate-200">Candy Mind Match</span>
                    <span aria-hidden="true">·</span>
                    <span>now</span>
                  </div>
                  <Bell className="h-3.5 w-3.5 text-slate-500" />
                </div>
                <div className="mt-2.5 text-sm font-semibold text-white">
                  {form.title.trim() || 'Notification title appears here'}
                </div>
                <p className="mt-1 text-xs leading-relaxed text-slate-300">
                  {form.body.trim() || 'Your external Android push message preview updates live as you type.'}
                </p>
                {form.imageUrl.trim().startsWith('https://') && (
                  <img
                    src={form.imageUrl.trim()}
                    alt="Notification banner preview"
                    className="mt-3 max-h-36 w-full rounded-xl object-cover"
                    onError={(e) => {
                      e.currentTarget.style.display = 'none';
                    }}
                  />
                )}
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
              <div className="flex items-center gap-2 text-xs font-semibold text-slate-900 dark:text-slate-100">
                <Inbox className="h-4 w-4 text-emerald-500" />
                In-Game Notification Center Row
              </div>
              <div className="mt-3 rounded-lg border border-slate-200 bg-slate-50 p-3.5 dark:border-slate-800 dark:bg-slate-950">
                <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
                  <span className="font-medium capitalize text-blue-600 dark:text-blue-400">
                    {form.category}
                  </span>
                  <span>Unread</span>
                </div>
                <div className="mt-1 text-xs font-semibold text-slate-900 dark:text-slate-100">
                  {form.title.trim() || 'In-game inbox title'}
                </div>
                <div className="mt-0.5 text-xs text-slate-600 dark:text-slate-400">
                  {form.body.trim() || 'Synced via GET /api/v1/sdk/inbox even if Android notifications are muted.'}
                </div>
              </div>
              <p className="mt-2.5 text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
                Honesty note: &ldquo;Accepted by FCM&rdquo; confirms Firebase accepted the request — it does not prove a closed device displayed the banner.
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Tab 2: Campaigns & Delivery Logs */}
      {tab === 'campaigns' && (
        <div className="space-y-3">
          {campaigns.length === 0 ? (
            <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-xs text-slate-500 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400">
              No notification campaigns yet. Compose a draft, schedule a festival alert, or send a test push from the Compose tab.
            </div>
          ) : (
            campaigns.map((c) => {
              const expanded = expandedCampaignId === c.id;
              return (
                <div
                  key={c.id}
                  className="rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3 p-4">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <span className={`font-semibold capitalize ${statusColorClass(c.status)}`}>
                          {c.status}
                        </span>
                        <span aria-hidden="true" className="text-slate-400">·</span>
                        <span className="capitalize text-slate-600 dark:text-slate-300">{c.category}</span>
                        <span aria-hidden="true" className="text-slate-400">·</span>
                        <span className="text-slate-500 dark:text-slate-400">
                          {c.sendPush && c.sendInApp
                            ? 'Push + In-App'
                            : c.sendPush
                              ? 'Push Only'
                              : 'In-App Only'}
                        </span>
                        <span aria-hidden="true" className="text-slate-400">·</span>
                        <span className="font-mono text-[11px] text-slate-500">{c.targetMode}</span>
                        {c.status === 'scheduled' && (c.cursorDeviceId ?? 0) > 0 && (
                          <>
                            <span aria-hidden="true" className="text-slate-400">·</span>
                            <span className="font-mono text-[11px] text-blue-600 dark:text-blue-400">
                              resumes after #{c.cursorDeviceId}
                            </span>
                          </>
                        )}
                      </div>
                      <div className="mt-1 text-sm font-semibold text-slate-900 dark:text-slate-100">
                        {c.title}
                      </div>
                      <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-400">{c.body}</p>
                      <div className="mt-2 flex flex-wrap items-center gap-3 font-mono text-[11px] tabular-nums text-slate-500 dark:text-slate-400">
                        <span>Eligible: {c.eligibleCount}</span>
                        <span className="text-emerald-600 dark:text-emerald-400">
                          Accepted: {c.acceptedCount}
                        </span>
                        <span className={c.failedCount > 0 ? 'text-rose-600 dark:text-rose-400' : ''}>
                          Failed: {c.failedCount}
                        </span>
                        <span>Invalid: {c.invalidTokenCount}</span>
                        <span>Perm denied: {c.permissionDeniedCount}</span>
                        <span>Opted out: {c.optedOutCount}</span>
                      </div>
                      {c.scheduledAt && (
                        <div className="mt-1 text-[11px] text-amber-600 dark:text-amber-400">
                          Scheduled: {new Date(c.scheduledAt).toLocaleString()}
                        </div>
                      )}
                      {c.errorSummary && (
                        <div className="mt-1 text-[11px] text-rose-600 dark:text-rose-400">
                          {c.errorSummary}
                        </div>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      {(c.status === 'draft' || c.status === 'scheduled') && canSend && (
                        <button
                          type="button"
                          onClick={() => void handleCampaignAction(c.id, 'send-now')}
                          className="h-7 rounded-md bg-blue-600 px-2.5 text-[11px] font-medium text-white hover:bg-blue-700"
                        >
                          Send Now
                        </button>
                      )}
                      {(c.status === 'draft' || c.status === 'scheduled') && canManage && (
                        <button
                          type="button"
                          onClick={() => void handleCampaignAction(c.id, 'cancel')}
                          className="h-7 rounded-md border border-slate-200 px-2.5 text-[11px] text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                        >
                          Cancel
                        </button>
                      )}
                      {(c.status === 'draft' || c.status === 'cancelled') && canManage && (
                        <button
                          type="button"
                          onClick={() => void handleCampaignAction(c.id, 'delete')}
                          className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-slate-200 text-rose-500 hover:bg-rose-50 dark:border-slate-700 dark:hover:bg-rose-950/30"
                          aria-label="Delete campaign"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => void toggleLogs(c.id)}
                        className="inline-flex h-7 items-center gap-1 rounded-md border border-slate-200 px-2.5 text-[11px] text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                      >
                        Logs
                        {expanded ? (
                          <ChevronUp className="h-3 w-3" />
                        ) : (
                          <ChevronDown className="h-3 w-3" />
                        )}
                      </button>
                    </div>
                  </div>

                  {expanded && (
                    <div className="border-t border-slate-100 bg-slate-50/70 p-4 dark:border-slate-800 dark:bg-slate-950/50">
                      {logsLoading ? (
                        <div className="text-xs text-slate-500">Loading delivery logs...</div>
                      ) : campaignLogs.length === 0 ? (
                        <div className="text-xs text-slate-500">
                          No FCM delivery log entries recorded for this campaign.
                        </div>
                      ) : (
                        <div className="overflow-x-auto">
                          <table className="w-full min-w-[580px] text-left text-[11px]">
                            <thead>
                              <tr className="border-b border-slate-200 text-slate-500 dark:border-slate-800">
                                <th className="py-1.5 pr-3 font-medium">Token Preview</th>
                                <th className="py-1.5 pr-3 font-medium">Status</th>
                                <th className="py-1.5 pr-3 font-medium">HTTP</th>
                                <th className="py-1.5 pr-3 font-medium">Attempts</th>
                                <th className="py-1.5 pr-3 font-medium">Message ID / Error</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-200/70 dark:divide-slate-800">
                              {campaignLogs.map((l) => (
                                <tr key={l.id}>
                                  <td className="py-1.5 pr-3 font-mono text-slate-700 dark:text-slate-300">
                                    {l.tokenPreview}
                                  </td>
                                  <td className={`py-1.5 pr-3 font-medium ${statusColorClass(l.status)}`}>
                                    {l.status}
                                  </td>
                                  <td className="py-1.5 pr-3 font-mono tabular-nums">{l.httpStatus}</td>
                                  <td className="py-1.5 pr-3 font-mono tabular-nums">{l.attemptCount}</td>
                                  <td className="py-1.5 font-mono text-slate-600 dark:text-slate-400">
                                    {l.fcmMessageId || `${l.errorCode} ${l.errorMessage}`.trim() || '—'}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      )}

      {/* Tab 3: Masked Device Registry */}
      {tab === 'devices' && (
        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
          <div className="border-b border-slate-200 px-4 py-3 text-xs text-slate-500 dark:border-slate-800 dark:text-slate-400">
            Raw FCM device tokens are hashed (SHA-256) and masked server-side. No raw tokens are ever exposed in Admin APIs or this UI.
          </div>
          {devices.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-500 dark:text-slate-400">
              No devices registered yet. Android builds register via{' '}
              <code className="font-mono">POST /api/v1/sdk/push/register</code> or heartbeat sync.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[780px] border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500 dark:border-slate-800 dark:text-slate-400">
                    <th className="px-4 py-2.5 font-medium">Token Preview</th>
                    <th className="px-4 py-2.5 font-medium">User / Device</th>
                    <th className="px-4 py-2.5 font-medium">Version</th>
                    <th className="px-4 py-2.5 font-medium">Permission</th>
                    <th className="px-4 py-2.5 font-medium">Opt-Ins</th>
                    <th className="px-4 py-2.5 font-medium">Status</th>
                    <th className="px-4 py-2.5 text-right font-medium">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {devices.map((d) => (
                    <tr key={d.id}>
                      <td className="px-4 py-2.5 font-mono text-[11px] text-slate-700 dark:text-slate-300">
                        <div>{d.tokenPreview}</div>
                        <div className="text-[10px] text-slate-400">hash:{d.tokenHashPrefix}</div>
                      </td>
                      <td className="px-4 py-2.5 text-[11px]">
                        <div className="text-slate-800 dark:text-slate-200">
                          {d.externalUserId || 'anonymous'}
                        </div>
                        <div className="text-slate-500">
                          {d.deviceModel || d.platform}
                          {d.locale ? ` · ${d.locale}` : ''}
                        </div>
                      </td>
                      <td className="px-4 py-2.5 font-mono text-[11px] tabular-nums text-slate-600 dark:text-slate-300">
                        {d.appVersion || '—'}
                        {d.versionCode > 0 ? ` (${d.versionCode})` : ''}
                      </td>
                      <td className="px-4 py-2.5 text-[11px]">
                        {d.notificationsGranted === true ? (
                          <span className="text-emerald-600 dark:text-emerald-400">Granted</span>
                        ) : d.notificationsGranted === false ? (
                          <span className="text-amber-600 dark:text-amber-400">Denied</span>
                        ) : (
                          <span className="text-slate-400">Unknown</span>
                        )}
                      </td>
                      <td className="px-4 py-2.5 font-mono text-[10px] text-slate-600 dark:text-slate-300">
                        {d.optInSystem ? 'SYS' : 'sys-off'} · {d.optInEvents ? 'EVT' : 'evt-off'} ·{' '}
                        {d.optInPromotions ? 'PRO' : 'pro-off'}
                      </td>
                      <td className={`px-4 py-2.5 text-[11px] font-medium capitalize ${statusColorClass(d.status)}`}>
                        {d.status}
                        {d.isAdminTestDevice ? ' · Test' : ''}
                      </td>
                      <td className="px-4 py-2.5 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          {canManage && (
                            <button
                              type="button"
                              onClick={() => void handleToggleAdminTest(d)}
                              className="h-7 rounded border border-slate-200 px-2 text-[11px] text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                            >
                              {d.isAdminTestDevice ? 'Unmark Test' : 'Mark Test'}
                            </button>
                          )}
                          {canManage && (
                            <button
                              type="button"
                              onClick={() => void handleDeleteDevice(d)}
                              className="inline-flex h-7 w-7 items-center justify-center rounded border border-slate-200 text-rose-500 hover:bg-rose-50 dark:border-slate-700 dark:hover:bg-rose-950/30"
                              aria-label="Remove device"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Tab 4: In-App Inbox Items */}
      {tab === 'inbox' && (
        <div className="space-y-4">
          <div className="rounded-xl border border-slate-200 bg-white p-4 text-xs dark:border-slate-800 dark:bg-slate-900">
            <div className="font-semibold text-slate-900 dark:text-slate-100">
              In-Game Notification Center SDK Contract (<code className="font-mono">Cache-Control: no-store</code>)
            </div>
            <div className="mt-2 grid gap-2 font-mono text-[11px] text-slate-600 sm:grid-cols-3 dark:text-slate-300">
              <div className="rounded-lg bg-slate-50 p-2.5 dark:bg-slate-950">
                GET /api/v1/sdk/inbox?package_name=...&amp;user_id=...&amp;since_ms=0
              </div>
              <div className="rounded-lg bg-slate-50 p-2.5 dark:bg-slate-950">
                POST /api/v1/sdk/inbox/read
              </div>
              <div className="rounded-lg bg-slate-50 p-2.5 dark:bg-slate-950">
                POST /api/v1/sdk/inbox/read-all
              </div>
            </div>
          </div>

          {inboxItems.length === 0 ? (
            <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-xs text-slate-500 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400">
              No in-app inbox notifications published yet.
            </div>
          ) : (
            <div className="space-y-2">
              {inboxItems.map((item) => (
                <div
                  key={item.id}
                  className="flex items-start justify-between gap-3 rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900"
                >
                  <div>
                    <div className="flex items-center gap-2 text-[11px] text-slate-500">
                      <span className="font-medium capitalize text-blue-600 dark:text-blue-400">
                        {item.category}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>{new Date(item.publishedAt).toLocaleString()}</span>
                    </div>
                    <div className="mt-1 text-sm font-semibold text-slate-900 dark:text-slate-100">
                      {item.title}
                    </div>
                    <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-400">{item.body}</p>
                  </div>
                  {canManage && (
                    <button
                      type="button"
                      onClick={() => void handleDeleteInboxItem(item.id)}
                      className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded border border-slate-200 text-rose-500 hover:bg-rose-50 dark:border-slate-700 dark:hover:bg-rose-950/30"
                      aria-label="Delete inbox notification"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Tab 5: Honest Android AAB Checklist */}
      {tab === 'checklist' && (
        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
          <div className="border-b border-slate-200 px-4 py-3 text-xs text-slate-500 dark:border-slate-800 dark:text-slate-400">
            No Android Kotlin/APK source files exist in this web workspace. Items below honestly distinguish backend readiness from checks required inside the Android Studio project or a future AAB release.
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[680px] border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500 dark:border-slate-800 dark:text-slate-400">
                  <th className="px-4 py-2.5 font-medium">Area</th>
                  <th className="px-4 py-2.5 font-medium">Requirement</th>
                  <th className="px-4 py-2.5 font-medium">Backend</th>
                  <th className="px-4 py-2.5 font-medium">Android APK / AAB</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {(summary?.checklist || []).map((item) => (
                  <tr key={item.id}>
                    <td className="px-4 py-3 font-medium text-slate-900 dark:text-slate-100 whitespace-nowrap">
                      {item.area}
                    </td>
                    <td className="px-4 py-3">
                      <div className="text-slate-700 dark:text-slate-200">{item.requirement}</div>
                      <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                        {item.notes}
                      </div>
                    </td>
                    <td className={`px-4 py-3 whitespace-nowrap text-[11px] font-medium ${statusColorClass(item.backendStatus)}`}>
                      {item.backendStatus === 'ready' ? (
                        <span className="inline-flex items-center gap-1">
                          <CheckCircle2 className="h-3.5 w-3.5" /> Ready
                        </span>
                      ) : (
                        'Config required'
                      )}
                    </td>
                    <td className={`px-4 py-3 whitespace-nowrap text-[11px] font-medium ${statusColorClass(item.androidStatus)}`}>
                      {item.androidStatus === 'verify_in_apk' ? 'Verify in APK' : 'Future AAB update'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Confirmation Modal for SEND TO ALL ELIGIBLE PLAYERS */}
      {confirmBroadcastOpen && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-4"
        >
          <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-5 shadow-xl dark:border-slate-700 dark:bg-slate-900">
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-slate-100">
                <AlertTriangle className="h-4 w-4 text-amber-500" />
                Confirm Broadcast to All Eligible Players
              </div>
              <button
                type="button"
                onClick={() => setConfirmBroadcastOpen(false)}
                className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
                aria-label="Close confirmation"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="mt-2.5 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
              This will dispatch <strong>{form.title}</strong> to{' '}
              <strong className="font-mono tabular-nums">{elig?.eligibleCount ?? 0}</strong> eligible active
              devices matching category <strong>{form.category}</strong> (excluding{' '}
              {elig?.permissionDeniedCount ?? 0} permission-denied and {elig?.optedOutCount ?? 0} opted-out
              devices).
            </p>
            <p className="mt-2 text-[11px] text-slate-500 dark:text-slate-400">
              Idempotency key: <code className="font-mono">{form.idempotencyKey}</code>. Double-clicks are ignored server-side.
            </p>
            <div className="mt-4 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmBroadcastOpen(false)}
                className="h-8 rounded-lg border border-slate-200 px-3 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={() => void submitCampaign('send_now')}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
              >
                <Send className="h-3.5 w-3.5" />
                {submitting ? 'Sending...' : 'Confirm & Send Now'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
