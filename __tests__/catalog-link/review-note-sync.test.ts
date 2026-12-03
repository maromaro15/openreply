/**
 * The review card hides the note's first line (where the card came from) with
 * its own pattern, because the server's wording lives in a file a client
 * component cannot import. This pins the two together.
 */
import { describe, expect, it } from "vitest";
import { ownerNoteLines } from "../../components/facebook/catalog-review-helpers";
import { draftNote, readDraftNote } from "../../lib/catalog/drafts";
import { mapIntakeProduct } from "../../lib/catalog/intake/map";
import { intakeProductSchema } from "../../lib/catalog/intake/schema";

const product = (extra: object = {}) =>
  intakeProductSchema.parse({ clientId: "abc12345", name: "منتوج", photos: ["A".repeat(32)], ...extra });

describe("the review card and the server's note", () => {
  it("shows nothing for the owner when the note only says where the card came from", () => {
    for (const revision of [false, true]) {
      const note = mapIntakeProduct(product(), { revision }).noteSentence;
      expect(note).not.toBe("");
      // As the card gets it: saved with a clash line, then read back.
      const { sentence } = readDraftNote(draftNote(note, { code: "ND-01", holder: "منتوج آخر" }));
      expect(ownerNoteLines(sentence)).toEqual([]);
    }
  });

  it("keeps the private note and the unanswered questions", () => {
    const mapped = mapIntakeProduct(product({ privateNote: "سعر خاص", faq: [{ question: "شحال يدوم؟" }] }));
    expect(ownerNoteLines(readDraftNote(mapped.noteSentence).sentence)).toEqual([
      "ملاحظة خاصة: سعر خاص",
      "أسئلة بلا جواب: شحال يدوم؟",
    ]);
  });
});
