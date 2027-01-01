import React from 'react';

interface ZytrocoreLogoProps {
  size?: number;
  className?: string;
}

/**
 * Custom geometric "Z" monogram mark for Zytrocore Digital Studio.
 * Flat single-elevation SVG designed for crisp rendering on dark and light surfaces.
 */
export const ZytrocoreLogo: React.FC<ZytrocoreLogoProps> = ({ size = 28, className = '' }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 36 36"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    aria-hidden="true"
    className={`shrink-0 ${className}`}
  >
    <rect width="36" height="36" rx="8" fill="#1E293B" />
    <rect x="0.75" y="0.75" width="34.5" height="34.5" rx="7.25" stroke="#3B82F6" strokeOpacity="0.65" strokeWidth="1.5" />
    <path
      d="M9.5 11H26.5L15.2 22.8H26.5V25.5H9.5L20.8 13.7H9.5V11Z"
      fill="#F8FAFC"
    />
    <path d="M22.8 11H26.5L24.1 13.7H20.8L22.8 11Z" fill="#3B82F6" />
  </svg>
);
