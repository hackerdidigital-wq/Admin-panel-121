import React, { useEffect, useRef, useState } from 'react';
import { AlertCircle, Check, Copy } from 'lucide-react';
import { copySafeText } from '../../lib/clipboard';
import { useToast } from './Toast';

interface CopyButtonProps {
  value: string;
  label?: string;
  copiedLabel?: string;
  ariaLabel?: string;
  variant?: 'icon' | 'button' | 'subtle';
  size?: 'sm' | 'md';
  className?: string;
  showToast?: boolean;
}

export const CopyButton: React.FC<CopyButtonProps> = ({
  value,
  label = 'Copy',
  copiedLabel = 'Copied',
  ariaLabel,
  variant = 'button',
  size = 'sm',
  className = '',
  showToast = true,
}) => {
  const { pushToast } = useToast();
  const [status, setStatus] = useState<'idle' | 'copied' | 'error'>('idle');
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  const handleCopy = async () => {
    const result = await copySafeText(value);
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
    }
    if (result.ok) {
      setStatus('copied');
      if (showToast) {
        pushToast({ type: 'success', title: `Copied ${label === 'Copy' ? 'to clipboard' : label}` });
      }
    } else {
      setStatus('error');
      pushToast({ type: 'error', title: 'Copy blocked', description: result.error });
    }
    timerRef.current = window.setTimeout(() => setStatus('idle'), 2000);
  };

  const Icon = status === 'copied' ? Check : status === 'error' ? AlertCircle : Copy;
  const iconTone =
    status === 'copied'
      ? 'text-emerald-600 dark:text-emerald-400'
      : status === 'error'
        ? 'text-rose-600 dark:text-rose-400'
        : 'text-slate-500 dark:text-slate-400';

  if (variant === 'icon') {
    return (
      <button
        type="button"
        onClick={() => void handleCopy()}
        aria-label={ariaLabel || `Copy ${label}`}
        title={status === 'copied' ? copiedLabel : `Copy ${label}`}
        className={`inline-flex min-h-[40px] min-w-[40px] shrink-0 items-center justify-center rounded-md border border-transparent text-slate-500 transition-colors hover:border-slate-200 hover:bg-slate-100 hover:text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500/40 sm:min-h-[32px] sm:min-w-[32px] dark:text-slate-400 dark:hover:border-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-100 ${className}`}
      >
        <Icon className={`h-3.5 w-3.5 ${iconTone}`} strokeWidth={1.8} />
      </button>
    );
  }

  const heightCls =
    size === 'md'
      ? 'min-h-[40px] px-3.5 text-xs'
      : 'min-h-[40px] px-2.5 text-xs sm:min-h-[32px]';

  const variantCls =
    variant === 'subtle'
      ? 'border border-transparent bg-transparent text-slate-600 hover:border-slate-200 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:border-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-100'
      : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800';

  return (
    <button
      type="button"
      onClick={() => void handleCopy()}
      aria-label={ariaLabel || (status === 'copied' ? copiedLabel : label)}
      className={`inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg font-medium transition-colors focus:outline-none focus:ring-2 focus:ring-blue-500/40 ${heightCls} ${variantCls} ${className}`}
    >
      <Icon className={`h-3.5 w-3.5 shrink-0 ${iconTone}`} strokeWidth={1.8} />
      <span>{status === 'copied' ? copiedLabel : status === 'error' ? 'Failed' : label}</span>
    </button>
  );
};
