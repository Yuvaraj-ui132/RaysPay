import React from "react";

export function LogoMark() {
  return (
    <svg className="logo-svg" viewBox="0 0 28 28" aria-hidden="true">
      <rect width="28" height="28" rx="7" className="logo-bg" />
      <path d="M8 19.5L13.5 8.5H17L12.5 19.5H8ZM14.5 19.5L18.2 12H21L17.3 19.5H14.5Z" className="logo-glyph" />
    </svg>
  );
}

export function IconOverview() {
  return (
    <svg className="nav-icon" viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <rect x="2.5" y="2.5" width="6" height="6" rx="1.5" stroke="currentColor" strokeWidth="1.6" />
      <rect x="11.5" y="2.5" width="6" height="6" rx="1.5" stroke="currentColor" strokeWidth="1.6" />
      <rect x="2.5" y="11.5" width="6" height="6" rx="1.5" stroke="currentColor" strokeWidth="1.6" />
      <rect x="11.5" y="11.5" width="6" height="6" rx="1.5" stroke="currentColor" strokeWidth="1.6" />
    </svg>
  );
}

export function IconPayments() {
  return (
    <svg className="nav-icon" viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <rect x="2.5" y="4.5" width="15" height="11" rx="2" stroke="currentColor" strokeWidth="1.6" />
      <path d="M2.5 8.5H17.5" stroke="currentColor" strokeWidth="1.6" />
    </svg>
  );
}

export function IconWebhooks() {
  return (
    <svg className="nav-icon" viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <path d="M4 13.5L8 6.5L12 13.5L16 6.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function IconLedger() {
  return (
    <svg className="nav-icon" viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <path d="M4 4.5H16M4 10H16M4 15.5H11" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

export function IconLink() {
  return (
    <svg className="nav-icon" viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <path
        d="M8.5 11.5L11.5 8.5M7.2 14.3L5.6 15.9a2.8 2.8 0 0 1-4-4l1.6-1.6a2.8 2.8 0 0 1 4 0M12.8 5.7l1.6-1.6a2.8 2.8 0 0 1 4 4l-1.6 1.6a2.8 2.8 0 0 1-4 0"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function IconSun() {
  return (
    <svg className="btn-icon" viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <circle cx="10" cy="10" r="3.5" stroke="currentColor" strokeWidth="1.6" />
      <path d="M10 2V4M10 16V18M2 10H4M16 10H18M4.3 4.3L5.7 5.7M14.3 14.3L15.7 15.7M15.7 4.3L14.3 5.7M5.7 14.3L4.3 15.7" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

export function IconMoon() {
  return (
    <svg className="btn-icon" viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <path d="M15.8 12.6A6.5 6.5 0 0 1 7.4 4.2a6.5 6.5 0 1 0 8.4 8.4Z" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
    </svg>
  );
}

export function IconPlus() {
  return (
    <svg className="btn-icon" viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <path d="M10 4V16M4 10H16" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" />
    </svg>
  );
}

export function IconCopy() {
  return (
    <svg className="inline-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <rect x="5" y="5" width="8" height="8" rx="1.5" stroke="currentColor" strokeWidth="1.4" />
      <path d="M3 10.5V4a1 1 0 0 1 1-1h6.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  );
}

export function IconCheck() {
  return (
    <svg className="inline-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M3.2 8.2L6.5 11.5L12.8 4.8" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function IconClose() {
  return (
    <svg className="btn-icon" viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <path d="M5 5L15 15M15 5L5 15" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
    </svg>
  );
}

export function StatusIcon({ status }) {
  switch (status) {
    case "captured":
      return (
        <svg className="badge-icon" viewBox="0 0 12 12" fill="none" aria-hidden="true">
          <path d="M2.2 6.2L4.8 8.8L9.8 3.4" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case "failed":
      return (
        <svg className="badge-icon" viewBox="0 0 12 12" fill="none" aria-hidden="true">
          <path d="M3 3L9 9M9 3L3 9" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
        </svg>
      );
    case "authorized":
      return (
        <svg className="badge-icon" viewBox="0 0 12 12" fill="none" aria-hidden="true">
          <circle cx="6" cy="6" r="4" stroke="currentColor" strokeWidth="1.5" />
          <path d="M6 3.8V6.2L7.5 7.2" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
        </svg>
      );
    case "refunded":
      return (
        <svg className="badge-icon" viewBox="0 0 12 12" fill="none" aria-hidden="true">
          <path d="M4.5 2.5L2 5L4.5 7.5M2.2 5H7.5a2.5 2.5 0 0 1 0 5H6" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    default:
      return (
        <svg className="badge-icon" viewBox="0 0 12 12" fill="none" aria-hidden="true">
          <circle cx="6" cy="6" r="3" fill="currentColor" />
        </svg>
      );
  }
}
