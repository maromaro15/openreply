import type { Metadata } from "next";
import type { ReactNode } from "react";

// Nothing of the main app's marketing identity belongs on a page a shop owner opens by a secret link.
export const metadata: Metadata = {
  title: "كاتالوغ المنتوجات · Catalogue produits",
  description: "كاتالوغ المنتوجات · Catalogue de produits",
  keywords: null,
  manifest: null,
  openGraph: null,
  twitter: null,
  appleWebApp: { capable: false, title: "Catalogue" },
  robots: { index: false, follow: false, nocache: true },
  referrer: "no-referrer",
};

export default function CatalogLayout({ children }: { children: ReactNode }) {
  return children;
}
