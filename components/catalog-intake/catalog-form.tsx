"use client";

import { useEffect, useRef, useState } from "react";
import { completeness, openQuestions, toSend } from "@/lib/catalog/intake/client/completeness";
import { randomId } from "@/lib/catalog/intake/client/ids";
import { addProduct, isUnsaved } from "@/lib/catalog/intake/client/state";
import "./intake.css";
import { ColourStudio } from "./colour-studio";
import { FormProvider, useForm } from "./form-context";
import { Icon } from "./icons";
import { PinGate } from "./pin-gate";
import { ProductEditor } from "./product-editor";
import { Hero, ProductList } from "./product-list";
import { SendCard } from "./send-card";
import { Toast } from "./toast";
import { TopBar } from "./top-bar";
import { useCatalogStore } from "./use-catalog-store";
import { useSend } from "./use-send";
import { useShared } from "./use-shared";

function Form() {
  const { t, store, shared, dir, lang, toast } = useForm();
  const [editId, setEditId] = useState<string | null>(null);
  const [studio, setStudio] = useState<{ index: number; key: number } | null>(null);
  const state = store.state;
  const edScroll = useRef(0);
  const [sendVisible, setSendVisible] = useState(false);
  // One send for the whole page: the list's own buttons start it, the send card shows it.
  const send = useSend();
  // The products chosen on the list to go together; null while nobody is choosing: a send takes everything that is ready.
  const [picked, setPicked] = useState<ReadonlySet<string> | null>(null);
  const loaded = state !== null;

  // The sticky "send" button hides while the send card itself is on screen, so it never covers it.
  useEffect(() => {
    const el = document.getElementById("ci-send");
    if (!el) return;
    const io = new IntersectionObserver(([e]) => setSendVisible(e.isIntersecting));
    io.observe(el);
    return () => io.disconnect();
    // The send card is not there while the code is asked or the list is read: look again when that ends.
  }, [loaded, shared.mode]);

  // Said once: the products this phone held are on the shared list now.
  const imported = shared.imported;
  useEffect(() => {
    if (imported) toast({ text: t("sync.imported", { n: imported }) });
    // `t` changes with the language: the toast is for the event, not for a language switch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [imported, toast]);

  if (shared.mode === "pin") {
    return (
      <div className="ci" dir={dir} lang={lang}>
        <TopBar />
        <PinGate />
      </div>
    );
  }

  if (!state || shared.mode === "wait") {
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
  // The server did not take something: said plainly, with what is still only on this phone.
  const unsaved = shared.mode === "on" && shared.trouble ? items.filter(isUnsaved).length : 0;
  const reduce = typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const toSendCard = () => document.getElementById("ci-send")?.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
  /** One product alone, from its own button: the send card shows how it goes. */
  const sendOne = (id: string) => {
    toSendCard();
    void send.start([id]);
  };
  const ready = shared.mode !== "on" || picked?.size === 0 ? 0 : toSend(items, store.missing, picked ?? undefined).length;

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
        {shared.mode === "on" && shared.trouble && (
          <p className="ci-banner" role="status">
            <Icon name="warn" />
            {unsaved ? t("sync.trouble", { n: unsaved }) : t("sync.offline")}
          </p>
        )}
        <Hero items={items} onOpen={setEditId} />
        <main className="ci-main">
          <ProductList items={items} onOpen={setEditId} onAdd={add} onSend={sendOne} picked={picked} onPick={setPicked} />
          <SendCard items={items} send={send} picked={picked} onSent={() => setPicked(null)} />
        </main>
        {items.length > 0 && !sendVisible && (
          <div className="ci-dock">
            <button type="button" className="ci-cta" onClick={toSendCard}>
              {ready ? t(picked ? "send.buttonPicked" : "send.buttonAll", { n: ready }) : t("send.dock")}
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
      {editing && studio && <ColourStudio key={studio.key} product={editing} index={studio.index} onOpenProduct={(id) => {
          setStudio(null);
          setEditId(id);
        }} onClose={() => {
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

/** The phone form: the whole page behind `/catalog/<token>`. `storageKey` names what is kept on the phone; it outlives a change of token. `shared`: the link has a code, so the list is the brand's, kept on the server. */
export function CatalogForm({ token, storageKey, brandName, shared = false }: { token: string; storageKey: string; brandName: string; shared?: boolean }) {
  const store = useCatalogStore(storageKey);
  const list = useShared(store, token, storageKey, shared);
  return (
    <FormProvider store={store} shared={list} token={token} brandName={brandName}>
      <Form />
    </FormProvider>
  );
}
