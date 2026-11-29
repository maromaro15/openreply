"use client";

import { useEffect, useRef, useState } from "react";
import { completeness, openQuestions } from "@/lib/catalog/intake/client/completeness";
import { randomId } from "@/lib/catalog/intake/client/ids";
import { addProduct } from "@/lib/catalog/intake/client/state";
import "./intake.css";
import { ColourStudio } from "./colour-studio";
import { FormProvider, useForm } from "./form-context";
import { Icon } from "./icons";
import { ProductEditor } from "./product-editor";
import { Hero, ProductList } from "./product-list";
import { SendCard } from "./send-card";
import { Toast } from "./toast";
import { TopBar } from "./top-bar";
import { useCatalogStore } from "./use-catalog-store";

function Form() {
  const { t, store, dir, lang } = useForm();
  const [editId, setEditId] = useState<string | null>(null);
  const [studio, setStudio] = useState<{ index: number; key: number } | null>(null);
  const state = store.state;
  const edScroll = useRef(0);
  const [sendVisible, setSendVisible] = useState(false);
  const loaded = state !== null;

  // The sticky "send" button hides while the send card itself is on screen, so it never covers it.
  useEffect(() => {
    const el = document.getElementById("ci-send");
    if (!el) return;
    const io = new IntersectionObserver(([e]) => setSendVisible(e.isIntersecting));
    io.observe(el);
    return () => io.disconnect();
  }, [loaded]);

  if (!state) {
    return (
      <div className="ci" dir={dir} lang={lang}>
        <TopBar />
        <p className="ci-loading" role="status">
          {t("loading")}
        </p>
      </div>
    );
  }

  const items = state.items;
  const editing = items.find((p) => p.id === editId) ?? null;
  const overlay = !!editing;
  const add = () => {
    const id = randomId();
    store.update((s) => addProduct(s, id).state);
    setEditId(id);
  };
  const nextIncomplete = (() => {
    if (!editing) return null;
    const i = items.findIndex((p) => p.id === editing.id);
    for (let k = 1; k < items.length; k++) {
      const p = items[(i + k) % items.length];
      if (completeness(p) < 100 || openQuestions(p) > 0) return p;
    }
    return null;
  })();
  const warn = store.saveStatus === "quota" ? "warn.quota" : store.saveStatus === "error" ? "warn.saveError" : store.photoDbDegraded ? "warn.photoDb" : null;
  const reduce = typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  return (
    <div className="ci" dir={dir} lang={lang}>
      <div inert={overlay}>
        <TopBar />
        {warn && (
          <p className="ci-banner" role="alert">
            <Icon name="warn" />
            {t(warn)}
          </p>
        )}
        <Hero items={items} onOpen={setEditId} />
        <main className="ci-main">
          <ProductList items={items} onOpen={setEditId} onAdd={add} />
          <SendCard items={items} />
        </main>
        {items.length > 0 && !sendVisible && (
          <div className="ci-dock">
            <button type="button" className="ci-cta" onClick={() => document.getElementById("ci-send")?.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" })}>
              {t("send.dock")}
            </button>
          </div>
        )}
      </div>
      {editing && (
        <div inert={!!studio}>
          <ProductEditor key={editing.id} product={editing} nextIncomplete={nextIncomplete} onClose={() => setEditId(null)} onOpen={setEditId} onOpenStudio={(index) => {
              edScroll.current = document.querySelector(".ci-ed .ci-sb")?.scrollTop ?? edScroll.current;
              setStudio({ index, key: Date.now() });
            }} />
        </div>
      )}
      {editing && studio && <ColourStudio key={studio.key} product={editing} index={studio.index} onClose={() => {
          setStudio(null);
          // The editor stays where it was, whatever the studio changed (a new tile, focus moving back).
          const put = () => { const sb = document.querySelector(".ci-ed .ci-sb"); if (sb) sb.scrollTop = edScroll.current; };
          // The studio leaves after this render: restore again once it is gone and focus has moved back.
          for (const ms of [0, 50, 150, 350]) setTimeout(put, ms);
        }} onOpenIndex={(index) => setStudio({ index, key: Date.now() })} />}
      <Toast />
    </div>
  );
}

/** The phone form: the whole page behind `/catalog/<token>`. `storageKey` names what is kept on the phone; it outlives a change of token. */
export function CatalogForm({ token, storageKey, brandName, codePrefix }: { token: string; storageKey: string; brandName: string; codePrefix: string }) {
  const store = useCatalogStore(storageKey);
  return (
    <FormProvider store={store} token={token} brandName={brandName} codePrefix={codePrefix}>
      <Form />
    </FormProvider>
  );
}
