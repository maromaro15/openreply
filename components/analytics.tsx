"use client";

import { Analytics, type BeforeSend } from "@vercel/analytics/next";
import { usePathname } from "next/navigation";

/** The shop owners' catalog link carries a secret in its path: it never goes to analytics. */
const isCatalogUrl = (url: string): boolean => {
  try {
    return new URL(url, "http://x").pathname.startsWith("/catalog/");
  } catch {
    return false;
  }
};

const beforeSend: BeforeSend = (event) => (isCatalogUrl(event.url) ? null : event);

/** Vercel Analytics for every page except `/catalog/<token>` (not even its script is loaded there). */
export function AppAnalytics() {
  const path = usePathname();
  if (path?.startsWith("/catalog/")) return null;
  return <Analytics beforeSend={beforeSend} />;
}
