/** Unknown, turned-off and malformed links all land here, with the same words: it names no brand. */
export default function CatalogNotFound() {
  return (
    <main style={{ minBlockSize: "100dvh", display: "grid", placeItems: "center", padding: 24, textAlign: "center", background: "var(--color-bone, #f6f4f1)", color: "var(--color-ink, #0b0b0c)" }}>
      <div style={{ maxInlineSize: 420, display: "grid", gap: 12 }}>
        <h1 lang="ar" dir="rtl" style={{ fontSize: 20, fontWeight: 700 }}>
          هذا الرابط ما يخدمش
        </h1>
        <p lang="ar" dir="rtl">
          الرابط غالط ولا تطفّى. اطلبو رابط جديد من صاحب الكاتالوغ. إذا كنتو عمّرتو شي في هذا التيليفون، باقي محفوظ، ويرجع لكم مع الرابط الجديد.
        </p>
        <p lang="fr" dir="ltr" style={{ color: "var(--color-muted, #66625c)" }}>
          Ce lien ne fonctionne pas. Demandez un nouveau lien au propriétaire du catalogue. Ce que vous avez déjà rempli sur ce téléphone reste enregistré et vous le retrouverez avec le nouveau lien.
        </p>
      </div>
    </main>
  );
}
