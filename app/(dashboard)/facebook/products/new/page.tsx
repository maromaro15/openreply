"use client";

import { canEditShop } from "@/lib/agency/client-paths";
import { useEffect, useState } from "react";
import Link from "next/link";
import PanelForm, { type TemplateAttribute } from "@/components/catalog-intake/panel-form";
import { useFbI18n } from "@/lib/facebook/i18n/client";

export default function NewProductPage() {
  const { t } = useFbI18n();
  const [data, setData] = useState<{ role: string; attributes: TemplateAttribute[] } | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/catalog/attributes", { cache: "no-store" })
      .then((response) => response.json())
      .then((payload) => {
        if (cancelled) return;
        if (payload?.success) setData(payload.data);
        else setFailed(true);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (failed) return <p className="text-sm text-error">{t("Could not load the attributes.")}</p>;
  if (!data) return <div className="panel h-64 rounded" />;
  if (!canEditShop(data.role)) {
    return (
      <div className="space-y-2 text-sm">
        <p className="text-muted">{t("Only owners and admins can change the products.")}</p>
        <Link href="/facebook/products" className="text-foreground underline underline-offset-2">
          {t("Back to the products")}
        </Link>
      </div>
    );
  }
  // The catalog link's own form, saving straight to the card.
  return <PanelForm product={null} form={null} template={data.attributes} canEdit />;
}
