import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  CheckCircle2,
  ExternalLink,
  Image as ImageIcon,
  KeyRound,
  RefreshCw,
  Send,
  Smartphone,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import { CopyButton } from '../common/CopyButton';
import { useToast } from '../common/Toast';
import { apiRequest } from '../../lib/api';

export interface PublicPushConfigState {
  configured: boolean;
  provider: 'firebase-fcm-v1' | 'unconfigured';
  projectId: string;
  firebaseProjectId: string;
  firebaseProjectNumber?: string;
  firebaseAppId: string;
  clientEmailMasked: string;
  privateKeyId: string;
  defaultTopic: string;
  updatedAt: string | null;
  registeredDevicesCount: number;
}

export interface RegisteredPushDevice {
  token: string;
  tokenPreview: string;
  externalUserId: string;
  platform: string;
  appVersion: string;
  deviceModel: string;
  fcmTopic?: string;
  notificationsGranted?: boolean | null;
  trigger?: string;
  topics: string[];
  updatedAt: string;
}

export interface PushHistoryItem {
  id: number;
  title: string;
  body: string;
  imageUrl: string;
  deepLink: string;
  channelId?: string;
  screen?: string;
  level?: string;
  externalUrl?: string;
  payloadMode?: 'notification_and_data' | 'data_only';
  announcementId?: number | null;
  targetType: 'all_users' | 'topic' | 'token';
  targetValue: string;
  isTest: boolean;
  status: 'delivered' | 'failed';
  stage: string;
  httpStatus: number;
  fcmMessageId: string;
  errorCode: string;
  errorMessage: string;
  sentByEmail: string;
  createdAt: string;
}

interface PushSendResponse {
  ok: boolean;
  status: 'delivered' | 'failed';
  announcementId?: number | null;
  result: {
    ok: boolean;
    stage: string;
    httpStatus: number;
    messageId: string;
    errorCode: string;
    errorMessage: string;
    targetType: 'all_users' | 'topic' | 'token';
    targetValue: string;
  };
  historyEntry: PushHistoryItem | null;
}

interface AppPushNotificationsTabProps {
  appId: number;
  appName: string;
  packageName: string;
  canManage: boolean;
  canSend: boolean;
  initialConfig?: PublicPushConfigState | null;
  onDataChanged?: () => Promise<void> | void;
}

const SCREEN_OPTIONS = [
  { value: '', label: 'Default (App Launch / None)' },
  { value: 'notifications', label: 'notifications — Notifications Inbox' },
  { value: 'daily_rewards', label: 'daily_rewards — Daily Rewards' },
  { value: 'events', label: 'events — Events & Festivals' },
  { value: 'levels', label: 'levels — Level Select' },
  { value: 'play', label: 'play — Direct Level Gameplay' },
  { value: 'settings', label: 'settings — Settings Screen' },
  { value: 'home', label: 'home — Home Screen' },
] as const;

export const AppPushNotificationsTab: React.FC<AppPushNotificationsTabProps> = ({
  appId,
  appName,
  packageName,
  canManage,
  canSend,
  initialConfig,
  onDataChanged,
}) => {
  const { pushToast } = useToast();
  const isCandyApp = packageName.toLowerCase() === 'com.cyberking.candymindmatch';

  const [loading, setLoading] = useState(true);
  const [config, setConfig] = useState<PublicPushConfigState | null>(initialConfig ?? null);
  const [registeredDevices, setRegisteredDevices] = useState<RegisteredPushDevice[]>([]);
  const [history, setHistory] = useState<PushHistoryItem[]>([]);

  // Firebase credentials form state
  const [showCredentialsForm, setShowCredentialsForm] = useState(!(initialConfig?.configured ?? false));
  const [serviceAccountJsonText, setServiceAccountJsonText] = useState('');
  const [defaultTopic, setDefaultTopic] = useState(initialConfig?.defaultTopic || 'all_users');
  const [firebaseProjectIdInput, setFirebaseProjectIdInput] = useState(
    initialConfig?.firebaseProjectId || (isCandyApp ? 'psychic-advantage-nsmzh' : '')
  );
  const [firebaseProjectNumberInput, setFirebaseProjectNumberInput] = useState(
    initialConfig?.firebaseProjectNumber || (isCandyApp ? '663704095886' : '')
  );
  const [firebaseAppId, setFirebaseAppId] = useState(
    initialConfig?.firebaseAppId ||
      (isCandyApp ? '1:663704095886:android:51917d3b7fb6839b798ddf' : '')
  );
  const [savingConfig, setSavingConfig] = useState(false);

  // Test notification state
  const [testToken, setTestToken] = useState('');
  const [sendingTest, setSendingTest] = useState(false);

  // Compose & Send state
  const [title, setTitle] = useState('');
  const [bodyText, setBodyText] = useState('');
  const [imageUrl, setImageUrl] = useState('');
  const [previewImgFailed, setPreviewImgFailed] = useState(false);
  const [channelId, setChannelId] = useState<'candy_mind_match_alerts' | 'candy_mind_match_general'>(
    'candy_mind_match_alerts'
  );
  const [payloadMode, setPayloadMode] = useState<'notification_and_data' | 'data_only'>(
    'notification_and_data'
  );
  const [screen, setScreen] = useState('');
  const [level, setLevel] = useState('');
  const [deepLink, setDeepLink] = useState('');
  const [externalUrl, setExternalUrl] = useState('');
  const [alsoPublishAnnouncement, setAlsoPublishAnnouncement] = useState(false);
  const [targetType, setTargetType] = useState<'all_users' | 'topic' | 'token'>('all_users');
  const [customTopic, setCustomTopic] = useState('');
  const [deviceToken, setDeviceToken] = useState('');
  const [sendingPush, setSendingPush] = useState(false);

  // Immediate delivery result feedback
  const [lastResult, setLastResult] = useState<PushSendResponse | null>(null);

  const loadPushState = useCallback(async () => {
    setLoading(true);
    try {
      const [cfgRes, histRes] = await Promise.all([
        apiRequest<{
          config: PublicPushConfigState;
          registeredDevices: RegisteredPushDevice[];
        }>(`/apps/${appId}/push/config`),
        apiRequest<{ history: PushHistoryItem[] }>(`/apps/${appId}/push/history`),
      ]);
      setConfig(cfgRes.config);
      setRegisteredDevices(cfgRes.registeredDevices || []);
      setDefaultTopic(cfgRes.config.defaultTopic || 'all_users');
      setFirebaseProjectIdInput(
        cfgRes.config.firebaseProjectId || (isCandyApp ? 'psychic-advantage-nsmzh' : '')
      );
      setFirebaseProjectNumberInput(
        cfgRes.config.firebaseProjectNumber || (isCandyApp ? '663704095886' : '')
      );
      setFirebaseAppId(
        cfgRes.config.firebaseAppId ||
          (isCandyApp ? '1:663704095886:android:51917d3b7fb6839b798ddf' : '')
      );
      if (!cfgRes.config.configured) {
        setShowCredentialsForm(true);
      }
      setHistory(histRes.history || []);
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Failed to load Push Notifications configuration',
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setLoading(false);
    }
  }, [appId, isCandyApp, pushToast]);

  useEffect(() => {
    void loadPushState();
  }, [loadPushState]);

  const handleJsonFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      setServiceAccountJsonText(text);
      pushToast({ type: 'info', title: `Loaded ${file.name} — click Save Firebase Credentials` });
    } catch {
      pushToast({ type: 'error', title: 'Could not read selected JSON file' });
    } finally {
      e.target.value = '';
    }
  };

  const handleSaveCredentials = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingConfig(true);
    try {
      const res = await apiRequest<{
        ok: boolean;
        config: PublicPushConfigState;
        registeredDevices: RegisteredPushDevice[];
      }>(`/apps/${appId}/push/config`, {
        method: 'PUT',
        body: JSON.stringify({
          serviceAccountJson: serviceAccountJsonText.trim() || undefined,
          defaultTopic: defaultTopic.trim() || 'all_users',
          firebaseProjectId: firebaseProjectIdInput.trim() || undefined,
          firebaseProjectNumber: firebaseProjectNumberInput.trim() || undefined,
          firebaseAppId: firebaseAppId.trim() || undefined,
        }),
      });
      setConfig(res.config);
      setRegisteredDevices(res.registeredDevices || []);
      setServiceAccountJsonText('');
      if (res.config.configured) {
        setShowCredentialsForm(false);
      }
      pushToast({
        type: 'success',
        title: res.config.configured
          ? 'Firebase FCM v1 credentials saved'
          : 'Default topic & Firebase metadata updated',
      });
      if (onDataChanged) await onDataChanged();
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Could not save Firebase credentials',
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setSavingConfig(false);
    }
  };

  const handleClearCredentials = async () => {
    setSavingConfig(true);
    try {
      const res = await apiRequest<{
        ok: boolean;
        config: PublicPushConfigState;
        registeredDevices: RegisteredPushDevice[];
      }>(`/apps/${appId}/push/config`, {
        method: 'PUT',
        body: JSON.stringify({ action: 'clear' }),
      });
      setConfig(res.config);
      setShowCredentialsForm(true);
      setServiceAccountJsonText('');
      pushToast({ type: 'info', title: 'Firebase Service Account credentials removed' });
      if (onDataChanged) await onDataChanged();
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Could not remove credentials',
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setSavingConfig(false);
    }
  };

  const handleSendTest = async () => {
    setSendingTest(true);
    setLastResult(null);
    try {
      const payload = testToken.trim()
        ? { targetType: 'token', token: testToken.trim() }
        : { targetType: 'all_users', topic: config?.defaultTopic || 'all_users' };
      const res = await apiRequest<PushSendResponse>(`/apps/${appId}/push/test`, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      setLastResult(res);
      if (res.historyEntry) {
        setHistory((prev) => [res.historyEntry!, ...prev]);
      }
      pushToast({
        type: res.ok ? 'success' : 'error',
        title: res.ok
          ? `Test notification delivered (${res.result.targetValue})`
          : `Test notification failed (${res.result.errorCode})`,
        description: res.ok ? `Message ID: ${res.result.messageId}` : res.result.errorMessage,
      });
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Could not send test notification',
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setSendingTest(false);
    }
  };

  const handleScreenSelect = (nextScreen: string) => {
    setScreen(nextScreen);
    if (!nextScreen) {
      if (deepLink.startsWith('candymindmatch://')) {
        setDeepLink('');
      }
      setLevel('');
      return;
    }
    if (nextScreen === 'notifications') {
      setAlsoPublishAnnouncement(true);
    }
    if (nextScreen === 'play') {
      const targetLvl = level.trim() || '1';
      if (!level.trim()) setLevel(targetLvl);
      if (!deepLink || deepLink.startsWith('candymindmatch://')) {
        setDeepLink(`candymindmatch://play/${targetLvl}`);
      }
    } else {
      setLevel('');
      if (!deepLink || deepLink.startsWith('candymindmatch://')) {
        setDeepLink(`candymindmatch://${nextScreen}`);
      }
    }
  };

  const handleLevelChange = (nextLevel: string) => {
    setLevel(nextLevel);
    if (screen === 'play' && (!deepLink || deepLink.startsWith('candymindmatch://'))) {
      const trimmed = nextLevel.trim();
      setDeepLink(trimmed ? `candymindmatch://play/${trimmed}` : 'candymindmatch://play');
    }
  };

  const handleSendPush = async (e: React.FormEvent) => {
    e.preventDefault();
    setSendingPush(true);
    setLastResult(null);
    try {
      const res = await apiRequest<PushSendResponse>(`/apps/${appId}/push/send`, {
        method: 'POST',
        body: JSON.stringify({
          title,
          body: bodyText,
          imageUrl: imageUrl.trim() || undefined,
          channelId,
          payloadMode,
          screen: screen || undefined,
          level: screen === 'play' && level.trim() ? level.trim() : undefined,
          deepLink: deepLink.trim() || undefined,
          url: externalUrl.trim() || undefined,
          alsoPublishAnnouncement,
          targetType,
          topic:
            targetType === 'topic'
              ? customTopic.trim()
              : targetType === 'all_users'
                ? config?.defaultTopic || 'all_users'
                : undefined,
          token: targetType === 'token' ? deviceToken.trim() : undefined,
        }),
      });
      setLastResult(res);
      if (res.historyEntry) {
        setHistory((prev) => [res.historyEntry!, ...prev]);
      }
      if (res.ok) {
        pushToast({
          type: 'success',
          title: res.announcementId
            ? 'Push delivered via FCM v1 & synced to In-App Inbox'
            : 'Push notification delivered via FCM HTTP v1',
          description: `Message ID: ${res.result.messageId}`,
        });
        setTitle('');
        setBodyText('');
        setImageUrl('');
        setScreen('');
        setLevel('');
        setDeepLink('');
        setExternalUrl('');
        setAlsoPublishAnnouncement(false);
        if (res.announcementId && onDataChanged) {
          await onDataChanged();
        }
      } else {
        pushToast({
          type: 'error',
          title: `Push delivery failed (${res.result.errorCode})`,
          description: res.result.errorMessage,
        });
      }
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Push notification could not be dispatched',
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setSendingPush(false);
    }
  };

  const isConfigured = Boolean(config?.configured);

  return (
    <div className="space-y-6">
      {/* Header + Live Connection Banner */}
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2.5">
            <h2 className="font-display text-base font-semibold text-slate-900 dark:text-slate-100">
              Push Notifications · Firebase Cloud Messaging (FCM v1)
            </h2>
            {isConfigured ? (
              <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-[11px] font-medium text-emerald-700 dark:border-emerald-900/60 dark:bg-emerald-950/50 dark:text-emerald-300">
                <CheckCircle2 className="h-3.5 w-3.5" />
                Connected · Ready to Send
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-2.5 py-0.5 text-[11px] font-medium text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/50 dark:text-amber-300">
                <AlertTriangle className="h-3.5 w-3.5" />
                Service Account JSON Required
              </span>
            )}
          </div>
          <p className="flex flex-wrap items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
            <span>
              App-scoped push dispatch for{' '}
              <span className="font-semibold text-slate-700 dark:text-slate-300">{appName}</span>{' '}
              (<span className="font-mono">{packageName}</span>)
            </span>
            <CopyButton value={packageName} label="Package Name" variant="icon" />
            {config?.firebaseProjectId ? (
              <span className="inline-flex items-center gap-1">
                · Project:{' '}
                <span className="font-mono font-medium text-slate-800 dark:text-slate-200">
                  {config.firebaseProjectId}
                </span>
                <CopyButton value={config.firebaseProjectId} label="Project ID" variant="icon" />
              </span>
            ) : null}
          </p>
        </div>

        <button
          type="button"
          onClick={() => void loadPushState()}
          disabled={loading}
          className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-200 px-3 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh Status
        </button>
      </div>

      {/* Delivery Result Banner (immediately shown after Send or Test) */}
      {lastResult && (
        <div
          role="status"
          className={`flex flex-wrap items-start justify-between gap-3 rounded-xl border p-4 text-xs ${
            lastResult.ok
              ? 'border-emerald-200 bg-emerald-50/80 text-emerald-900 dark:border-emerald-900/70 dark:bg-emerald-950/40 dark:text-emerald-200'
              : 'border-red-200 bg-red-50/80 text-red-900 dark:border-red-900/70 dark:bg-red-950/40 dark:text-red-200'
          }`}
        >
          <div className="space-y-1">
            <div className="flex items-center gap-2 font-semibold">
              {lastResult.ok ? (
                <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
              ) : (
                <AlertTriangle className="h-4 w-4 shrink-0 text-red-600 dark:text-red-400" />
              )}
              <span>
                {lastResult.ok
                  ? `Delivery Result: Delivered via FCM HTTP v1 (${lastResult.result.targetType}: ${lastResult.result.targetValue})`
                  : `Delivery Result: Failed at ${lastResult.result.stage.toUpperCase()} (${lastResult.result.errorCode || `HTTP ${lastResult.result.httpStatus}`})`}
              </span>
            </div>
            {lastResult.ok ? (
              <p className="font-mono text-[11px] opacity-90">
                FCM Message ID: {lastResult.result.messageId}
              </p>
            ) : (
              <p className="text-[11px] opacity-90">{lastResult.result.errorMessage}</p>
            )}
          </div>
          <button
            type="button"
            onClick={() => setLastResult(null)}
            className="rounded border border-current/25 px-2 py-0.5 text-[11px] hover:bg-black/5"
          >
            Dismiss
          </button>
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-12">
        {/* LEFT COLUMN: Compose & Send Push Notification */}
        <section className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900 lg:col-span-7">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Bell className="h-4 w-4 text-blue-600 dark:text-blue-400" />
              <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
                Compose & Send Push Notification
              </h3>
            </div>
            <span className="font-mono text-[11px] text-slate-500">
              Topic default: {config?.defaultTopic || 'all_users'}
            </span>
          </div>

          {!isConfigured && (
            <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200">
              Save your Firebase Service Account JSON in the Firebase Connection panel first so push notifications can authenticate with FCM HTTP v1.
            </div>
          )}

          <form onSubmit={handleSendPush} className="space-y-4 text-xs">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <label htmlFor="push-title" className="block font-medium text-slate-700 dark:text-slate-300">
                  Notification Title <span className="text-red-500">*</span>
                </label>
                <span className="font-mono text-[10px] text-slate-400">{title.length}/100</span>
              </div>
              <input
                id="push-title"
                required
                maxLength={100}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g. Daily Bonus Ready! Claim 200 Coins"
                className="h-9 w-full rounded-lg border border-slate-200 bg-white px-3 text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              />
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <label htmlFor="push-body" className="block font-medium text-slate-700 dark:text-slate-300">
                  Notification Text <span className="text-red-500">*</span>
                </label>
                <span className="font-mono text-[10px] text-slate-400">{bodyText.length}/500</span>
              </div>
              <textarea
                id="push-body"
                required
                rows={3}
                maxLength={500}
                value={bodyText}
                onChange={(e) => setBodyText(e.target.value)}
                placeholder="Write the message your players will see on their phone lock screen..."
                className="w-full rounded-lg border border-slate-200 bg-white p-3 text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              />
            </div>

            {/* Channel & Delivery Payload Structure */}
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <label htmlFor="push-channel-id" className="block font-medium text-slate-700 dark:text-slate-300">
                  Android Channel ID
                </label>
                <select
                  id="push-channel-id"
                  value={channelId}
                  onChange={(e) =>
                    setChannelId(
                      e.target.value === 'candy_mind_match_general'
                        ? 'candy_mind_match_general'
                        : 'candy_mind_match_alerts'
                    )
                  }
                  className="h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 font-mono text-[11px] text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                >
                  <option value="candy_mind_match_alerts">candy_mind_match_alerts (High Priority)</option>
                  <option value="candy_mind_match_general">candy_mind_match_general (General)</option>
                </select>
              </div>

              <div className="space-y-1.5">
                <label htmlFor="push-payload-mode" className="block font-medium text-slate-700 dark:text-slate-300">
                  FCM Payload Mode
                </label>
                <select
                  id="push-payload-mode"
                  value={payloadMode}
                  onChange={(e) =>
                    setPayloadMode(
                      e.target.value === 'data_only' ? 'data_only' : 'notification_and_data'
                    )
                  }
                  className="h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-[11px] text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                >
                  <option value="notification_and_data">Notification + Data (Foreground &amp; Tray)</option>
                  <option value="data_only">Data-Only (HIGH Android Priority)</option>
                </select>
              </div>
            </div>

            {/* Navigation & Deep Link Controls */}
            <div className="space-y-3 rounded-lg border border-slate-200 bg-slate-50/70 p-3 dark:border-slate-800 dark:bg-slate-950/60">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium text-slate-700 dark:text-slate-300">
                  Tap Navigation &amp; Deep Link (<code className="font-mono text-[10px]">data.*</code>)
                </span>
                <span className="font-mono text-[10px] text-slate-400">
                  screen · level · deep_link · url
                </span>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <label htmlFor="push-screen" className="block text-[11px] font-medium text-slate-600 dark:text-slate-400">
                    Target Screen (<code>data.screen</code>)
                  </label>
                  <select
                    id="push-screen"
                    value={screen}
                    onChange={(e) => handleScreenSelect(e.target.value)}
                    className="h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  >
                    {SCREEN_OPTIONS.map((opt) => (
                      <option key={opt.value || 'default'} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>

                {screen === 'play' ? (
                  <div className="space-y-1">
                    <label htmlFor="push-level" className="block text-[11px] font-medium text-slate-600 dark:text-slate-400">
                      Target Level (<code>data.level</code>, 1–200)
                    </label>
                    <input
                      id="push-level"
                      type="number"
                      min={1}
                      max={200}
                      value={level}
                      onChange={(e) => handleLevelChange(e.target.value)}
                      placeholder="1 to 200"
                      className="h-9 w-full rounded-lg border border-slate-200 bg-white px-3 font-mono text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                    />
                    {Number(level) > 30 && (
                      <p className="text-[11px] text-amber-600 dark:text-amber-400">
                        Exceeds v1.2.0 APK level cap (30). Confirm live APK supports 200 levels.
                      </p>
                    )}
                  </div>
                ) : (
                  <div className="space-y-1">
                    <label htmlFor="push-deep-link" className="flex items-center gap-1 text-[11px] font-medium text-slate-600 dark:text-slate-400">
                      <ExternalLink className="h-3 w-3 text-slate-400" />
                      Deep Link (<code>data.deep_link</code>)
                    </label>
                    <input
                      id="push-deep-link"
                      value={deepLink}
                      onChange={(e) => setDeepLink(e.target.value)}
                      placeholder="candymindmatch://daily_rewards"
                      className="h-9 w-full rounded-lg border border-slate-200 bg-white px-3 font-mono text-slate-900 placeholder:text-slate-400 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                    />
                  </div>
                )}
              </div>

              {screen === 'play' && (
                <div className="space-y-1">
                  <label htmlFor="push-deep-link" className="flex items-center gap-1 text-[11px] font-medium text-slate-600 dark:text-slate-400">
                    <ExternalLink className="h-3 w-3 text-slate-400" />
                    Deep Link (<code>data.deep_link</code>)
                  </label>
                  <input
                    id="push-deep-link"
                    value={deepLink}
                    onChange={(e) => setDeepLink(e.target.value)}
                    placeholder="candymindmatch://play/5"
                    className="h-9 w-full rounded-lg border border-slate-200 bg-white px-3 font-mono text-slate-900 placeholder:text-slate-400 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  />
                </div>
              )}

              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <label htmlFor="push-image-url" className="flex items-center gap-1 text-[11px] font-medium text-slate-600 dark:text-slate-400">
                    <ImageIcon className="h-3 w-3 text-slate-400" />
                    Rich Image URL (HTTPS, &le; 2 MB)
                  </label>
                  <input
                    id="push-image-url"
                    type="url"
                    value={imageUrl}
                    onChange={(e) => {
                      setImageUrl(e.target.value);
                      setPreviewImgFailed(false);
                    }}
                    placeholder="https://cdn.example.com/banner.png"
                    className="h-9 w-full rounded-lg border border-slate-200 bg-white px-3 text-slate-900 placeholder:text-slate-400 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  />
                </div>

                <div className="space-y-1">
                  <label htmlFor="push-external-url" className="flex items-center gap-1 text-[11px] font-medium text-slate-600 dark:text-slate-400">
                    <ExternalLink className="h-3 w-3 text-slate-400" />
                    External Web URL (<code>data.url</code>, HTTPS)
                  </label>
                  <input
                    id="push-external-url"
                    type="url"
                    value={externalUrl}
                    onChange={(e) => setExternalUrl(e.target.value)}
                    placeholder="https://play.google.com/store/apps/..."
                    className="h-9 w-full rounded-lg border border-slate-200 bg-white px-3 text-slate-900 placeholder:text-slate-400 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  />
                </div>
              </div>
            </div>

            {/* Target Selector */}
            <div className="space-y-2">
              <span className="block font-medium text-slate-700 dark:text-slate-300">Target Audience</span>
              <div className="grid grid-cols-3 gap-2">
                {(
                  [
                    { id: 'all_users', label: 'All Users' },
                    { id: 'topic', label: 'Topic' },
                    { id: 'token', label: 'Token' },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    aria-pressed={targetType === opt.id}
                    onClick={() => setTargetType(opt.id)}
                    className={`h-9 rounded-lg border font-medium transition ${
                      targetType === opt.id
                        ? 'border-blue-600 bg-blue-50 text-blue-700 dark:border-blue-500 dark:bg-blue-950/60 dark:text-blue-300'
                        : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-300'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>

              {targetType === 'all_users' && (
                <p className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-[11px] text-slate-600 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-400">
                  Sends to broadcast FCM topic{' '}
                  <span className="font-mono font-semibold text-slate-800 dark:text-slate-200">
                    {config?.defaultTopic || 'all_users'}
                  </span>
                  . Every app instance subscribes on startup, token refresh, reconnect, and Re-sync FCM.
                </p>
              )}

              {targetType === 'topic' && (
                <div className="space-y-1">
                  <label htmlFor="push-topic-name" className="block text-[11px] font-medium text-slate-600 dark:text-slate-400">
                    FCM Topic Name
                  </label>
                  <input
                    id="push-topic-name"
                    required
                    value={customTopic}
                    onChange={(e) => setCustomTopic(e.target.value)}
                    placeholder="e.g. promo_offers or vip_players"
                    className="h-9 w-full rounded-lg border border-slate-200 bg-white px-3 font-mono text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  />
                </div>
              )}

              {targetType === 'token' && (
                <div className="space-y-2">
                  {registeredDevices.length > 0 && (
                    <div className="space-y-1">
                      <label htmlFor="push-saved-device" className="block text-[11px] font-medium text-slate-600 dark:text-slate-400">
                        Select Registered Device Token (from Heartbeat / SDK)
                      </label>
                      <select
                        id="push-saved-device"
                        value={registeredDevices.some((d) => d.token === deviceToken) ? deviceToken : ''}
                        onChange={(e) => {
                          if (e.target.value) setDeviceToken(e.target.value);
                        }}
                        className="h-9 w-full rounded-lg border border-slate-200 bg-white px-3 text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                      >
                        <option value="">-- Choose a registered device or paste manually below --</option>
                        {registeredDevices.map((dev) => (
                          <option key={dev.token} value={dev.token}>
                            {dev.deviceModel || dev.platform}
                            {dev.appVersion ? ` v${dev.appVersion}` : ''}
                            {dev.fcmTopic ? ` [${dev.fcmTopic}]` : ''}
                            {dev.notificationsGranted === true
                              ? ' · Allowed'
                              : dev.notificationsGranted === false
                                ? ' · Blocked'
                                : ''}
                            {dev.trigger ? ` (${dev.trigger})` : ''} · {dev.tokenPreview}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                  <div className="space-y-1">
                    <label htmlFor="push-device-token" className="block text-[11px] font-medium text-slate-600 dark:text-slate-400">
                      FCM Device Registration Token
                    </label>
                    <input
                      id="push-device-token"
                      required
                      value={deviceToken}
                      onChange={(e) => setDeviceToken(e.target.value)}
                      placeholder="Paste Firebase device registration token..."
                      className="h-9 w-full rounded-lg border border-slate-200 bg-white px-3 font-mono text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                    />
                  </div>
                </div>
              )}
            </div>

            {/* In-App Notifications Inbox Sync */}
            <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 text-[11px] text-slate-700 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-300">
              <input
                type="checkbox"
                checked={alsoPublishAnnouncement}
                onChange={(e) => setAlsoPublishAnnouncement(e.target.checked)}
                className="mt-0.5 h-3.5 w-3.5 rounded border-slate-300 text-blue-600"
              />
              <span>
                <span className="font-semibold">Also publish to In-App Announcements Inbox</span>
                <span className="block text-slate-500 dark:text-slate-400">
                  Keeps <code className="font-mono text-[10px]">/api/v1/sdk/announcements</code> &amp;{' '}
                  <code className="font-mono text-[10px]">/api/v1/sdk/data/app_announcements</code> synced when players open the inbox.
                </span>
              </span>
            </label>

            {/* Live Notification Preview */}
            {(title.trim() || bodyText.trim() || imageUrl.trim() || screen || deepLink.trim() || externalUrl.trim()) && (
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 dark:border-slate-800 dark:bg-slate-950">
                <div className="mb-2 flex items-center justify-between gap-2">
                  <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                    Android Notification Preview
                  </p>
                  <span className="font-mono text-[10px] text-slate-400">{channelId}</span>
                </div>
                <div className="flex items-start justify-between gap-3 rounded-lg border border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-900">
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <p className="text-[10px] font-medium text-slate-500">{appName} · now</p>
                    <p className="truncate font-semibold text-slate-900 dark:text-slate-100">
                      {title || 'Notification Title'}
                    </p>
                    <p className="line-clamp-2 text-[11px] text-slate-600 dark:text-slate-400">
                      {bodyText || 'Notification body preview...'}
                    </p>
                    {(screen || deepLink.trim() || externalUrl.trim()) && (
                      <p className="truncate pt-1 font-mono text-[10px] text-blue-600 dark:text-blue-400">
                        Opens:{' '}
                        {[
                          screen ? `screen=${screen}${level ? ` level=${level}` : ''}` : '',
                          deepLink.trim(),
                          externalUrl.trim(),
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </p>
                    )}
                  </div>
                  {imageUrl.trim().startsWith('https://') && !previewImgFailed ? (
                    <img
                      src={imageUrl.trim()}
                      alt="Notification preview"
                      onError={() => setPreviewImgFailed(true)}
                      className="h-12 w-12 shrink-0 rounded-lg border border-slate-200 object-cover dark:border-slate-700"
                    />
                  ) : imageUrl.trim().startsWith('https://') ? (
                    <div
                      title="Image preview unavailable in browser"
                      className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg border border-dashed border-slate-300 bg-slate-100 text-slate-400 dark:border-slate-700 dark:bg-slate-800"
                    >
                      <ImageIcon className="h-4 w-4" />
                    </div>
                  ) : null}
                </div>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <span className="text-[11px] text-slate-500">
                Dispatched directly via Firebase FCM HTTP v1 API.
              </span>
              {canSend && (
                <button
                  type="submit"
                  disabled={sendingPush || !isConfigured}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-blue-600 px-4 font-medium text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <Send className="h-3.5 w-3.5" />
                  {sendingPush ? 'Sending Push...' : 'Send Push Notification'}
                </button>
              )}
            </div>
          </form>
        </section>

        {/* RIGHT COLUMN: Firebase Credentials & Test Notification */}
        <section className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900 lg:col-span-5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <KeyRound className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
              <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
                Firebase Credentials & Connection
              </h3>
            </div>
            {isConfigured && canManage && (
              <button
                type="button"
                onClick={() => setShowCredentialsForm((v) => !v)}
                className="rounded-lg border border-slate-200 px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                {showCredentialsForm ? 'Hide Setup' : 'Update Credentials'}
              </button>
            )}
          </div>

          {/* Existing Firebase Connection Status Summary */}
          <div className="space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3.5 text-xs dark:border-slate-800 dark:bg-slate-950">
            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-500">FCM Auth Status</span>
              <span
                className={`font-semibold ${
                  isConfigured
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : 'text-amber-700 dark:text-amber-400'
                }`}
              >
                {isConfigured ? 'Connected (Service Account Saved)' : 'Not Configured'}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-500">Firebase Project ID</span>
              <span className="font-mono text-slate-800 dark:text-slate-200">
                {config?.projectId || config?.firebaseProjectId || (isCandyApp ? 'psychic-advantage-nsmzh' : 'Not set')}
              </span>
            </div>
            {(config?.firebaseProjectNumber || isCandyApp) && (
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-500">Project Number</span>
                <span className="font-mono text-slate-800 dark:text-slate-200">
                  {config?.firebaseProjectNumber || (isCandyApp ? '663704095886' : '')}
                </span>
              </div>
            )}
            {(config?.firebaseAppId || isCandyApp) && (
              <div className="flex items-center justify-between gap-2">
                <span className="shrink-0 text-slate-500">Firebase App ID</span>
                <span
                  title={config?.firebaseAppId || (isCandyApp ? '1:663704095886:android:51917d3b7fb6839b798ddf' : '')}
                  className="max-w-[215px] truncate font-mono text-[11px] text-slate-700 dark:text-slate-300"
                >
                  {config?.firebaseAppId || (isCandyApp ? '1:663704095886:android:51917d3b7fb6839b798ddf' : '')}
                </span>
              </div>
            )}
            {config?.clientEmailMasked && (
              <div className="flex items-center justify-between gap-2">
                <span className="shrink-0 text-slate-500">Service Account</span>
                <span
                  title={config.clientEmailMasked}
                  className="max-w-[205px] truncate font-mono text-[11px] text-slate-700 dark:text-slate-300"
                >
                  {config.clientEmailMasked}
                </span>
              </div>
            )}
            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-500">Broadcast Topic</span>
              <span className="font-mono text-slate-800 dark:text-slate-200">
                {config?.defaultTopic || 'all_users'}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-500">Registered Tokens</span>
              <span className="font-mono tabular-nums text-slate-800 dark:text-slate-200">
                {config?.registeredDevicesCount ?? registeredDevices.length}
              </span>
            </div>
          </div>

          {/* Credentials Upload / Paste Form */}
          {showCredentialsForm && canManage && (
            <form onSubmit={handleSaveCredentials} className="space-y-3 text-xs">
              <div className="flex items-center justify-between gap-2">
                <label htmlFor="firebase-sa-json" className="font-medium text-slate-700 dark:text-slate-300">
                  Firebase Service Account JSON
                </label>
                <label className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800">
                  <Upload className="h-3 w-3" />
                  Upload .json
                  <input
                    type="file"
                    accept=".json,application/json"
                    onChange={handleJsonFileUpload}
                    className="sr-only"
                  />
                </label>
              </div>
              <textarea
                id="firebase-sa-json"
                rows={4}
                value={serviceAccountJsonText}
                onChange={(e) => setServiceAccountJsonText(e.target.value)}
                placeholder={
                  isConfigured
                    ? 'Leave blank to keep existing Service Account key, or paste a new Firebase Service Account JSON to replace...'
                    : '{"type": "service_account", "project_id": "psychic-advantage-nsmzh", "client_email": "...", "private_key": "-----BEGIN PRIVATE KEY-----..."}'
                }
                className="w-full rounded-lg border border-slate-200 bg-white p-2.5 font-mono text-[11px] text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              />

              <div className="grid gap-2.5 sm:grid-cols-2">
                <div className="space-y-1">
                  <label htmlFor="push-default-topic" className="block text-[11px] font-medium text-slate-600 dark:text-slate-400">
                    Default Broadcast Topic
                  </label>
                  <input
                    id="push-default-topic"
                    value={defaultTopic}
                    onChange={(e) => setDefaultTopic(e.target.value)}
                    placeholder="all_users"
                    className="h-8 w-full rounded-lg border border-slate-200 bg-white px-2.5 font-mono text-xs dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="push-firebase-project-number" className="block text-[11px] font-medium text-slate-600 dark:text-slate-400">
                    Project Number
                  </label>
                  <input
                    id="push-firebase-project-number"
                    value={firebaseProjectNumberInput}
                    onChange={(e) => setFirebaseProjectNumberInput(e.target.value)}
                    placeholder="663704095886"
                    className="h-8 w-full rounded-lg border border-slate-200 bg-white px-2.5 font-mono text-xs dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>
              </div>

              <div className="space-y-1">
                <label htmlFor="push-firebase-app-id" className="block text-[11px] font-medium text-slate-600 dark:text-slate-400">
                  Firebase Android App ID
                </label>
                <input
                  id="push-firebase-app-id"
                  value={firebaseAppId}
                  onChange={(e) => setFirebaseAppId(e.target.value)}
                  placeholder="1:663704095886:android:51917d3b7fb6839b798ddf"
                  className="h-8 w-full rounded-lg border border-slate-200 bg-white px-2.5 font-mono text-xs dark:border-slate-700 dark:bg-slate-950"
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                {isConfigured ? (
                  <button
                    type="button"
                    onClick={() => void handleClearCredentials()}
                    disabled={savingConfig}
                    className="inline-flex h-8 items-center gap-1 rounded-lg border border-red-200 px-2.5 text-[11px] font-medium text-red-600 hover:bg-red-50 dark:border-red-900/60 dark:text-red-400 dark:hover:bg-red-950/40"
                  >
                    <Trash2 className="h-3 w-3" />
                    Clear Key
                  </button>
                ) : (
                  <span className="text-[11px] text-slate-400">Private key is never returned to browser.</span>
                )}
                <button
                  type="submit"
                  disabled={savingConfig}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 text-xs font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
                >
                  {savingConfig ? 'Saving...' : 'Save Firebase Credentials'}
                </button>
              </div>
            </form>
          )}

          {/* Send Test Notification Card */}
          <div className="space-y-2.5 border-t border-slate-200 pt-4 text-xs dark:border-slate-800">
            <div className="flex items-center gap-1.5 font-semibold text-slate-900 dark:text-slate-100">
              <Sparkles className="h-3.5 w-3.5 text-blue-500" />
              <span>Verify Connection · Send Test Notification</span>
            </div>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Leave device token blank to send a test push to{' '}
              <span className="font-mono font-medium">{config?.defaultTopic || 'all_users'}</span>, or paste a test phone token.
            </p>
            <input
              value={testToken}
              onChange={(e) => setTestToken(e.target.value)}
              placeholder="Optional FCM test device token..."
              aria-label="Optional test FCM device token"
              className="h-8 w-full rounded-lg border border-slate-200 bg-white px-2.5 font-mono text-[11px] dark:border-slate-700 dark:bg-slate-950"
            />
            {canSend && (
              <button
                type="button"
                onClick={() => void handleSendTest()}
                disabled={sendingTest || !isConfigured}
                className="inline-flex h-8 w-full items-center justify-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 font-medium text-blue-700 hover:bg-blue-100 disabled:cursor-not-allowed disabled:opacity-50 dark:border-blue-900/60 dark:bg-blue-950/50 dark:text-blue-300"
              >
                <Send className="h-3.5 w-3.5" />
                {sendingTest ? 'Sending Test Push...' : 'Send Test Notification'}
              </button>
            )}
          </div>

          {/* Android App Hookup Hint */}
          <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-[11px] text-slate-600 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-400">
            <div className="mb-1 flex items-center gap-1.5 font-semibold text-slate-800 dark:text-slate-200">
              <Smartphone className="h-3.5 w-3.5 text-slate-500" />
              <span>Android Client Sync</span>
            </div>
            Subscribes to{' '}
            <code className="rounded bg-slate-200/70 px-1 py-0.5 font-mono text-[10px] dark:bg-slate-800">
              {config?.defaultTopic || 'all_users'}
            </code>{' '}
            and syncs <code className="rounded bg-slate-200/70 px-1 py-0.5 font-mono text-[10px] dark:bg-slate-800">metadata.fcm_token</code> via{' '}
            <code className="rounded bg-slate-200/70 px-1 py-0.5 font-mono text-[10px] dark:bg-slate-800">
              POST /api/v1/sdk/heartbeat
            </code>{' '}
            or <code className="rounded bg-slate-200/70 px-1 py-0.5 font-mono text-[10px] dark:bg-slate-800">/api/v1/sdk/push/register</code>.
          </div>
        </section>
      </div>

      {/* Delivery History & Result Log */}
      <section className="rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-5 py-3.5 dark:border-slate-800">
          <div>
            <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
              Push Delivery History & Results
            </h3>
            <p className="text-[11px] text-slate-500">
              Live delivery status, FCM Message IDs, and error diagnostics for every push dispatched from this panel.
            </p>
          </div>
          <span className="font-mono text-[11px] tabular-nums text-slate-500">
            {history.length} dispatches
          </span>
        </div>

        {history.length === 0 ? (
          <p className="p-8 text-center text-xs text-slate-500">
            {isConfigured
              ? `No push notifications dispatched for ${appName} yet. Use Send Test Notification or the Push Composer above to send your first push.`
              : `No push notifications dispatched for ${appName} yet. Save your Firebase Service Account JSON above and send your first or test notification.`}
          </p>
        ) : (
          <div className="divide-y divide-slate-200 dark:divide-slate-800">
            {history.map((item) => (
              <div
                key={item.id}
                className="flex flex-wrap items-start justify-between gap-4 px-5 py-3.5 text-xs"
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-slate-900 dark:text-slate-100">
                      {item.title}
                    </span>
                    {item.isTest && (
                      <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                        TEST
                      </span>
                    )}
                    <span
                      className={`inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                        item.status === 'delivered'
                          ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300'
                          : 'bg-red-50 text-red-700 dark:bg-red-950/60 dark:text-red-300'
                      }`}
                    >
                      {item.status === 'delivered' ? 'Delivered' : 'Failed'}
                    </span>
                  </div>
                  <p className="text-slate-600 dark:text-slate-400">{item.body}</p>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-slate-500">
                    <span>
                      Target:{' '}
                      <span className="font-mono text-slate-700 dark:text-slate-300">
                        {item.targetType === 'token'
                          ? `token:${item.targetValue.slice(0, 12)}...`
                          : `${item.targetType}:${item.targetValue}`}
                      </span>
                    </span>
                    {item.channelId && (
                      <span>
                        Channel: <span className="font-mono">{item.channelId}</span>
                      </span>
                    )}
                    {item.screen && (
                      <span>
                        Screen:{' '}
                        <span className="font-mono">
                          {item.screen}
                          {item.level ? `#${item.level}` : ''}
                        </span>
                      </span>
                    )}
                    {item.deepLink && (
                      <span>
                        Deep link: <span className="font-mono">{item.deepLink}</span>
                      </span>
                    )}
                    {item.externalUrl && (
                      <span>
                        URL: <span className="font-mono">{item.externalUrl}</span>
                      </span>
                    )}
                    {item.imageUrl && <span>Image attached</span>}
                    {item.announcementId && (
                      <span className="text-blue-600 dark:text-blue-400">Synced to Inbox</span>
                    )}
                  </div>
                  {item.status === 'delivered' && item.fcmMessageId && (
                    <p className="font-mono text-[10px] text-emerald-700 dark:text-emerald-400">
                      FCM ID: {item.fcmMessageId}
                    </p>
                  )}
                  {item.status === 'failed' && (item.errorCode || item.errorMessage) && (
                    <p className="font-mono text-[10px] text-red-600 dark:text-red-400">
                      {item.errorCode ? `[${item.errorCode}] ` : ''}
                      {item.errorMessage}
                    </p>
                  )}
                </div>

                <div className="shrink-0 text-right font-mono text-[11px] text-slate-400">
                  <p className="tabular-nums">{new Date(item.createdAt).toLocaleString()}</p>
                  {item.sentByEmail && <p className="mt-0.5 text-[10px]">{item.sentByEmail}</p>}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
};
