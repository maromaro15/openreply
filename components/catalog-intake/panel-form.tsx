"use client";

/**
 * The catalog link's form opened from the dashboard, for one product: the same
 * questions a shop owner answers on their phone, saved straight to the card
 * (no draft, no code). Under the form's own fields comes what the link never
 * asks: the status, the product's code, a colour's own price, the brand's
 * attributes and the alternatives.
 *
 * Nothing is kept on the computer: the product is read from the server when
 * the page opens, and new photos wait in memory until "save" uploads them.
 */
import { useCallback, useMemo, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { randomId } from "@/lib/catalog/intake/client/ids";
import { blobsToUpload, buildProductPayload } from "@/lib/catalog/intake/client/payload";
import { MemoryPhotoDb } from "@/lib/catalog/intake/client/photo-db";
import { blankProduct, cardOf, emptyState } from "@/lib/catalog/intake/client/state";
import type { PhoneProduct, PhoneState } from "@/lib/catalog/intake/client/types";
import type { PanelForm as Loaded } from "@/lib/catalog/intake/panel";
import { PANEL_LIMITS } from "@/lib/catalog/intake/schema";
import type { ProductDetail } from "@/lib/catalog/products";
import { translateReason, type FbI18n, type FbStaticKey } from "@/lib/facebook/i18n";
import { useFbI18n } from "@/lib/facebook/i18n/client";
import { useI18n } from "@/lib/i18n/provider";
import "./intake.css";
import { ColourStudio } from "./colour-studio";
import { Group } from "./extra-sections";
import { AreaField, Hint, Label, TextField } from "./fields";
import { FormProvider, useForm } from "./form-context";
import { Icon } from "./icons";
import { MediaSection } from "./media-section";
import { ProductEditor } from "./product-editor";
import { Toast } from "./toast";
import type { CatalogStore } from "./use-catalog-store";
import type { Shared } from "./use-shared";

export type TemplateAttribute = {
  id: string;
  key: string;
  label: string;
  type: "TEXT" | "NUMBER" | "CHOICE" | "BOOLEAN";
  unit: string | null;
  options: string[];
};

type Status = ProductDetail["status"];
type Related = { productId: string; name: string; code: string | null; note: string };

/** What the dashboard keeps beside the form's own fields. */
type Side = {
  status: Status;
  code: string;
  /** Written by hand, under the form's "how it is fitted" answer. */
  howToUse: string;
  /** A boolean attribute is true, false or "" (not said). */
  attributes: Record<string, string | boolean>;
  related: Related[];
  /** By the colour's id in the form: what the form does not ask about a colour. */
  colours: Record<string, { price: string; available: boolean }>;
};

const SOURCES: Record<Exclude<ProductDetail["source"], "MANUAL">, FbStaticKey> = {
  IMPORT: "From a file",
  POST: "From a post",
  CONVERSATION: "From conversations",
  INTERVIEW: "From a voice interview",
  CATALOG_LINK: "Catalog link",
};

const LIST = "/facebook/products";
const MAX_RELATED = 20;

function sideOf(product: ProductDetail | null, form: Loaded | null): Side {
  return {
    status: product?.status ?? "ACTIVE",
    code: product?.code ?? "",
    howToUse: form?.left.howToUse ?? "",
    attributes: Object.fromEntries(
      Object.entries(product?.attributes ?? {}).map(([key, value]) => [key, typeof value === "number" ? String(value) : value])
    ),
    related: (product?.related ?? []).map((related) => ({ ...related, note: related.note ?? "" })),
    // The form's colours are the card's, in the card's order.
    colours: Object.fromEntries(
      (form?.card.colours ?? []).map((colour, index) => [
        colour.id,
        { price: product?.variants[index]?.price ?? "", available: product?.variants[index]?.available ?? true },
      ])
    ),
  };
}

/** The card and what is beside it, as one comparable value: "are there changes to save?". */
const snapshot = (card: PhoneProduct, beside: Side) => JSON.stringify([cardOf(card), beside]);

const NONE: ReadonlySet<string> = new Set();
const nothing = () => {};

/** The form's store with one product, held in memory only. */
function usePanelStore(first: () => PhoneProduct): CatalogStore {
  const [photos] = useState(() => new MemoryPhotoDb());
  const [state, setState] = useState<PhoneState>(() => ({ ...emptyState(), items: [first()], seq: 1 }));
  const now = useRef(state);
  const update = useCallback((change: (state: PhoneState) => PhoneState) => {
    const next = change(now.current);
    if (next === now.current) return;
    now.current = next;
    setState(next);
  }, []);
  const read = useCallback(() => now.current, []);
  return useMemo(
    () => ({ state, update, read, flush: nothing, saveStatus: "ok", photos, photoDbDegraded: false, markPhotoDbDegraded: nothing, missing: NONE, refreshMissing: nothing }),
    [state, update, read, photos]
  );
}

/** The dashboard has no shared list: there is one copy of the product, the server's. */
const NO_LIST: Shared = {
  mode: "off",
  ready: true,
  trouble: null,
  imported: 0,
  pinChanged: false,
  enter: async () => {
    throw new Error("The dashboard asks no code.");
  },
  refresh: async () => {},
  flush: async () => true,
  remove: async () => true,
};

/** Search the brand's other products to add as alternatives. */
function RelatedSearch({ excludeIds, onPick, t }: { excludeIds: string[]; onPick: (product: { id: string; name: string; code: string | null }) => void; t: FbI18n["t"] }) {
  const [text, setText] = useState("");
  const [results, setResults] = useState<{ id: string; name: string; code: string | null }[] | null>(null);
  const [searching, setSearching] = useState(false);

  async function search() {
    setSearching(true);
    try {
      const params = new URLSearchParams({ take: "20" });
      if (text.trim()) params.set("search", text.trim());
      const payload = await fetch(`/api/catalog/products?${params.toString()}`, { cache: "no-store" }).then((response) => response.json());
      setResults(payload?.success ? payload.data.products : []);
    } catch {
      setResults([]);
    } finally {
      setSearching(false);
    }
  }

  const shown = (results ?? []).filter((product) => !excludeIds.includes(product.id));
  return (
    <>
      <div className="ci-addrow" style={{ gridTemplateColumns: "1fr auto" }}>
        <input
          className="ci-in"
          type="search"
          value={text}
          dir="auto"
          placeholder={t("Search by name or code")}
          aria-label={t("Search by name or code")}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              void search();
            }
          }}
        />
        <button type="button" className="ci-btn ci-sm" disabled={searching} onClick={() => void search()}>
          {searching ? t("Searching…") : t("Search")}
        </button>
      </div>
      {results && shown.length === 0 && <Hint>{t("No product matches.")}</Hint>}
      <div className="ci-chips">
        {shown.map((product) => (
          <button key={product.id} type="button" className="ci-chip ci-plus" onClick={() => onPick(product)}>
            <span dir="auto">{product.name}</span>
            {product.code && <span dir="ltr">{product.code}</span>}
          </button>
        ))}
      </div>
    </>
  );
}

/** What the link's form never asks: only the brand's team fills it. */
function SideFields({
  side,
  change,
  product,
  saved,
  wordsPrice,
  template,
  t,
}: {
  side: Side;
  change: (patch: Partial<Side>) => void;
  product: PhoneProduct;
  saved: ProductDetail | null;
  /** The card's price when it is written in words: the form's price box holds numbers only. */
  wordsPrice: string;
  template: TemplateAttribute[];
  t: FbI18n["t"];
}) {
  const colours = product.colours.filter((colour) => colour.code.trim() || colour.name.trim());
  const extra = (id: string) => side.colours[id] ?? { price: "", available: true };
  const setColour = (id: string, patch: Partial<Side["colours"][string]>) => change({ colours: { ...side.colours, [id]: { ...extra(id), ...patch } } });
  const setAttribute = (key: string, value: string | boolean) => change({ attributes: { ...side.attributes, [key]: value } });
  const filledAttributes = template.filter((attribute) => {
    const value = side.attributes[attribute.key];
    return typeof value === "boolean" || (typeof value === "string" && value.trim() !== "");
  }).length;

  return (
    <div className="ci-extra">
      <div className="ci-extrah">
        <span className="ci-eyebrow">{t("Dashboard only")}</span>
        <h3>{t("Status, code and the rest")}</h3>
        <p>{t("The shop's link does not show these.")}</p>
      </div>

      <div className="ci-fc">
        <Label htmlFor="ci-status">{t("Status")}</Label>
        <select id="ci-status" className="ci-in ci-sel" value={side.status} onChange={(event) => change({ status: event.target.value as Status })}>
          <option value="ACTIVE">{t("Active: the bot uses it")}</option>
          <option value="DRAFT">{t("Draft: waiting for approval")}</option>
          <option value="ARCHIVED">{t("In the archive")}</option>
        </select>
        <Label htmlFor="ci-code">{t("Code or number")}</Label>
        <TextField id="ci-code" ltr value={side.code} onChange={(code) => change({ code })} maxLength={60} placeholder="WP-12" />
        {wordsPrice && <Hint>{t("The price today is written in words: «{price}». It stays until you type a number.", { price: wordsPrice })}</Hint>}
        {saved && saved.source !== "MANUAL" && (
          <Hint>
            {t(SOURCES[saved.source])}
            {saved.sourceRef ? ` · ${saved.sourceRef}` : ""}
          </Hint>
        )}
      </div>

      {colours.length > 0 && (
        <Group title={t("Price of each colour")} count={colours.filter((colour) => extra(colour.id).price.trim()).length} total={colours.length}>
          {colours.map((colour) => (
            <div className="ci-row" key={colour.id}>
              <Label htmlFor={`ci-cp-${colour.id}`}>
                <span dir="ltr">{colour.code}</span> {colour.name}
              </Label>
              <div className="ci-addrow" style={{ gridTemplateColumns: "1fr auto" }}>
                <TextField
                  id={`ci-cp-${colour.id}`}
                  value={extra(colour.id).price}
                  onChange={(price) => setColour(colour.id, { price })}
                  maxLength={100}
                  placeholder={t("Price if different")}
                />
                <button type="button" className="ci-chip" aria-pressed={extra(colour.id).available} onClick={() => setColour(colour.id, { available: !extra(colour.id).available })}>
                  {extra(colour.id).available && <Icon name="tick" />}
                  {t("Available")}
                </button>
              </div>
            </div>
          ))}
        </Group>
      )}

      <Group title={t("Use and attributes")} count={(side.howToUse.trim() ? 1 : 0) + filledAttributes} total={1 + template.length}>
        <div className="ci-row">
          <Label htmlFor="ci-use">{t("How to install or use it")}</Label>
          <AreaField id="ci-use" value={side.howToUse} onChange={(howToUse) => change({ howToUse })} maxLength={3800} />
        </div>
        {template.length === 0 && (
          <div className="ci-row">
            <Hint>
              {t("No attributes yet. Add what the form does not ask and your customers do (clothing size, capacity…).")}{" "}
              <Link href="/facebook/products/attributes" className="ci-link">
                {t("Product attributes")}
              </Link>
            </Hint>
          </div>
        )}
        {template.map((attribute) => {
          const value = side.attributes[attribute.key];
          const id = `ci-at-${attribute.id}`;
          return (
            <div className="ci-row" key={attribute.id}>
              <Label htmlFor={id}>{attribute.unit ? `${attribute.label} (${attribute.unit})` : attribute.label}</Label>
              {attribute.type === "BOOLEAN" ? (
                <select
                  id={id}
                  className="ci-in ci-sel"
                  value={value === true ? "true" : value === false ? "false" : ""}
                  onChange={(event) => setAttribute(attribute.key, event.target.value === "" ? "" : event.target.value === "true")}
                >
                  <option value="">—</option>
                  <option value="true">{t("Yes")}</option>
                  <option value="false">{t("No")}</option>
                </select>
              ) : attribute.type === "CHOICE" ? (
                <select id={id} className="ci-in ci-sel" value={typeof value === "string" ? value : ""} onChange={(event) => setAttribute(attribute.key, event.target.value)}>
                  <option value="">—</option>
                  {/* A value no longer among the choices stays visible until it is changed. */}
                  {typeof value === "string" && value && !attribute.options.includes(value) && <option value={value}>{value}</option>}
                  {attribute.options.map((option) => (
                    <option key={option} value={option}>
                      {option}
                    </option>
                  ))}
                </select>
              ) : (
                <TextField
                  id={id}
                  value={typeof value === "string" ? value : ""}
                  onChange={(next) => setAttribute(attribute.key, next)}
                  maxLength={500}
                  inputMode={attribute.type === "NUMBER" ? "decimal" : undefined}
                />
              )}
            </div>
          );
        })}
      </Group>

      <Group title={t("Alternatives or close products")} count={side.related.length} total={MAX_RELATED}>
        {side.related.map((related) => (
          <div className="ci-row" key={related.productId}>
            <Label htmlFor={`ci-rel-${related.productId}`}>
              {related.name} {related.code && <span dir="ltr">{related.code}</span>}
            </Label>
            <div className="ci-addrow" style={{ gridTemplateColumns: "1fr auto" }}>
              <TextField
                id={`ci-rel-${related.productId}`}
                value={related.note}
                onChange={(note) => change({ related: side.related.map((item) => (item.productId === related.productId ? { ...item, note } : item)) })}
                maxLength={100}
                placeholder={t("When to offer it (optional)")}
              />
              <button type="button" className="ci-btn ci-sm ci-danger" onClick={() => change({ related: side.related.filter((item) => item.productId !== related.productId) })}>
                {t("Remove")}
              </button>
            </div>
          </div>
        ))}
        {side.related.length < MAX_RELATED && (
          <div className="ci-row">
            <RelatedSearch
              t={t}
              excludeIds={[saved?.id ?? "", ...side.related.map((related) => related.productId)]}
              onPick={(picked) => change({ related: [...side.related, { productId: picked.id, name: picked.name, code: picked.code, note: "" }] })}
            />
          </div>
        )}
      </Group>
    </div>
  );
}

type Props = {
  /** null: a new product. */
  product: ProductDetail | null;
  form: Loaded | null;
  template: TemplateAttribute[];
  canEdit: boolean;
  /** Shown above the form (a draft's banner). */
  top?: ReactNode;
};

function Form({ product, form, template, canEdit, top }: Props) {
  const router = useRouter();
  const { t } = useFbI18n();
  const { store, dir, lang, toast, photos } = useForm();
  const [saved, setSaved] = useState(product);
  const [wordsPrice, setWordsPrice] = useState(form?.left.price ?? "");
  const [side, setSide] = useState(() => sideOf(product, form));
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [studio, setStudio] = useState<{ index: number; key: number } | null>(null);
  const edScroll = useRef(0);
  const editing = store.state?.items[0];
  // What the server holds, to say "you have changes" before leaving.
  const [clean, setClean] = useState(() => (editing ? snapshot(editing, side) : ""));

  if (!editing) return null;

  const fail = (text: string) => {
    setProblem(text);
    toast({ text });
  };
  const wrong = t("Something went wrong. Please try again.");

  const leave = () => {
    if (canEdit && snapshot(store.read().items[0], side) !== clean && !window.confirm(t("Leave without saving your changes?"))) return;
    router.push(LIST);
  };

  /** Each new photo goes to the server first; the card is saved with the ids it gave. */
  async function upload(blobId: string): Promise<string | null> {
    const record = await photos.get(blobId);
    if (!record) return t("A photo could not be read. Remove it and add it again.");
    const body = new FormData();
    body.append("file", record.full, "photo.jpg");
    const response = await fetch("/api/catalog/images", { method: "POST", body });
    const payload = await response.json().catch(() => null);
    if (!response.ok || !payload?.success) return payload?.error ? translateReason(t, payload.error) : wrong;
    store.update((state) => ({ ...state, uploaded: { ...state.uploaded, [blobId]: payload.data.image.publicId } }));
    return null;
  }

  async function save() {
    const card = store.read().items[0];
    if (!card.name.trim()) return fail(t("Give the product a name."));
    setBusy(true);
    setProblem(null);
    try {
      for (const blobId of blobsToUpload(card, store.read().uploaded)) {
        const refused = await upload(blobId);
        if (refused) return fail(refused);
      }
      const built = buildProductPayload(card, store.read().uploaded, PANEL_LIMITS);
      if (!built) return fail(wrong);
      const attributes: Record<string, string | boolean> = {};
      for (const attribute of template) {
        const value = side.attributes[attribute.key];
        if (typeof value === "boolean") attributes[attribute.key] = value;
        else if (typeof value === "string" && value.trim()) attributes[attribute.key] = value.trim();
      }
      // In the order the payload lists the colours: one that has neither a code nor a name is left out of both.
      const colours = card.colours
        .filter((colour) => colour.code.trim() || colour.name.trim())
        .slice(0, PANEL_LIMITS.coloursPerProduct)
        .map((colour) => side.colours[colour.id] ?? { price: "", available: true });
      const response = await fetch(saved ? `/api/catalog/products/${saved.id}` : "/api/catalog/products", {
        method: saved ? "PUT" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          form: built,
          status: side.status,
          code: side.code,
          howToUse: side.howToUse,
          attributes,
          related: side.related.map((related) => ({ productId: related.productId, note: related.note })),
          colours,
        }),
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok || !payload?.success) {
        const text = payload?.error ? translateReason(t, payload.error) : wrong;
        return fail(payload?.detail ? `${text} ${payload.detail}` : text);
      }
      const now = payload.data as { product: ProductDetail; form: Loaded | null };
      if (!saved || !now.form) {
        router.replace(`${LIST}/${now.product.id}`);
        return;
      }
      // The card as the server holds it now: its photos have the server's ids, its colours their own rows.
      const next = { ...now.form.card, ac: 1 };
      const beside = sideOf(now.product, now.form);
      store.update((state) => ({ ...state, items: [next], uploaded: {} }));
      setSaved(now.product);
      setWordsPrice(now.form.left.price);
      setSide(beside);
      setClean(snapshot(next, beside));
      toast({ text: t("Saved.") });
    } catch {
      fail(t("Could not reach the server. Please try again."));
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!saved) return;
    setBusy(true);
    try {
      const response = await fetch(`/api/catalog/products/${saved.id}`, { method: "DELETE" });
      if (response.ok || response.status === 404) return router.push(LIST);
      fail(wrong);
    } catch {
      fail(t("Could not reach the server. Please try again."));
    } finally {
      setBusy(false);
    }
  }

  // A saved product that is not a draft keeps its pictures in the media section (docs/plan-shop-page.md, phase 1-b).
  const mediaHome = !!saved && saved.status !== "DRAFT";
  return (
    <div className="ci" dir={dir} lang={lang}>
      <div inert={!!studio}>
        <ProductEditor
          key={editing.id}
          product={editing}
          nextIncomplete={null}
          onClose={leave}
          onOpen={nothing}
          onOpenStudio={(index) => {
            edScroll.current = document.querySelector(".ci-ed .ci-sb")?.scrollTop ?? edScroll.current;
            setStudio({ index, key: Date.now() });
          }}
          panel={{
            top,
            extra: (
              <>
                <SideFields side={side} change={(patch) => setSide((current) => ({ ...current, ...patch }))} product={editing} saved={saved} wordsPrice={wordsPrice} template={template} t={t} />
                {saved && <MediaSection productId={saved.id} colours={saved.variants} canEdit={canEdit} version={saved} />}
                {problem && (
                  <p className="ci-banner" role="alert" style={{ margin: 0 }}>
                    <Icon name="warn" />
                    {problem}
                  </p>
                )}
                {!canEdit && <Hint>{t("Only owners and admins can change the products.")}</Hint>}
              </>
            ),
            footer: (
              <>
                <button type="button" className="ci-btn" onClick={leave}>
                  {t("Back")}
                </button>
                <button type="button" className="ci-cta" disabled={busy || !canEdit} onClick={() => void save()}>
                  {busy ? t("Saving…") : saved ? t("Save changes") : t("Create the product")}
                </button>
              </>
            ),
            onDelete: canEdit && saved ? () => void remove() : undefined,
            mediaHome,
          }}
        />
      </div>
      {studio && (
        <ColourStudio
          key={studio.key}
          product={editing}
          index={studio.index}
          onOpenProduct={nothing}
          mediaHome={mediaHome}
          onOpenIndex={(index) => setStudio({ index, key: Date.now() })}
          onClose={() => {
            setStudio(null);
            // The editor stays where it was, whatever the studio changed.
            const put = () => {
              const body = document.querySelector(".ci-ed .ci-sb");
              if (body) body.scrollTop = edScroll.current;
            };
            for (const ms of [0, 50, 150, 350]) setTimeout(put, ms);
          }}
        />
      )}
      <Toast />
    </div>
  );
}

/** The whole page behind "new product" and a product of the dashboard. */
export default function PanelForm(props: Props) {
  const { locale } = useI18n();
  const store = usePanelStore(() => (props.form ? { ...props.form.card, ac: 1 } : blankProduct(randomId(), 1)));
  return (
    <FormProvider store={store} shared={NO_LIST} token="" brandName="" limits={PANEL_LIMITS} panel lang={locale === "ar" ? "ar" : undefined}>
      <Form {...props} />
    </FormProvider>
  );
}
