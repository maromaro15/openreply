/**
 * A brand's catalog link: the secret address (/catalog/<token>) a shop owner
 * fills the product form from, with no login. The token is the credential:
 * only its SHA-256 is looked up, and the token itself is kept encrypted so the
 * owner can copy the link again. Rotating writes a new token on the same row,
 * so the old address stops working at once.
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { prisma } from "@/lib/db/client";
import { getBaseUrl, getEncryptionKeyHex } from "@/lib/env";
import { decryptToken, encryptToken } from "@/lib/meta/oauth";
import { CODE_PREFIX_PATTERN } from "./prefix";

/** randomBytes(32) as base64url: 43 characters. */
const TOKEN_SHAPE = /^[A-Za-z0-9_-]{43}$/;
/** Longer than any real token: not worth a query. */
const MAX_TOKEN_LENGTH = 200;

export { CODE_PREFIX_PATTERN } from "./prefix";

export function generateCatalogToken(): string {
  return randomBytes(32).toString("base64url");
}

export function hashCatalogToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function isCatalogToken(value: string): boolean {
  return TOKEN_SHAPE.test(value);
}

/** The code that opens the shared list: six digits, chosen by the brand's admin. */
export const PIN_PATTERN = /^\d{6}$/;

const mac = (text: string) =>
  createHmac("sha256", Buffer.from(getEncryptionKeyHex(), "hex")).update(text).digest("base64url");

/** What is stored of the code. Keyed with the server's secret: the database alone does not give the code back. */
export const hashCatalogPin = (linkId: string, pin: string) => mac(`catalog-pin:${linkId}:${pin}`);

/** What a phone keeps after it gave the right code, and sends with every request. A new code makes it worthless. */
export const catalogPass = (linkId: string, pinHash: string) => mac(`catalog-pass:${linkId}:${pinHash}`);

export function sameSecret(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

/** `<origin>/catalog/<token>`, the origin built like the invitation links. */
export function buildCatalogUrl(token: string, baseUrl: string = getBaseUrl()): string {
  return `${baseUrl.replace(/\/$/, "")}/catalog/${token}`;
}

/**
 * The link a public request names, or null when it is unknown, off or
 * malformed. A malformed token is looked up like any other (by its hash), so
 * the three cases cost the same and the answer never says which it was.
 */
export async function resolveCatalogLink(
  token: string
): Promise<{ linkId: string; workspaceId: string; brandName: string; codePrefix: string; pinHash: string | null } | null> {
  if (typeof token !== "string" || token.length === 0 || token.length > MAX_TOKEN_LENGTH) return null;
  const link = await prisma.catalogLink.findUnique({
    where: { tokenHash: hashCatalogToken(token) },
    select: { id: true, workspaceId: true, enabled: true, codePrefix: true, pinHash: true },
  });
  if (!link || !link.enabled) return null;
  const workspace = await prisma.workspace.findUnique({ where: { id: link.workspaceId }, select: { name: true } });
  if (!workspace) return null;
  return {
    linkId: link.id,
    workspaceId: link.workspaceId,
    brandName: workspace.name,
    codePrefix: link.codePrefix,
    pinHash: link.pinHash,
  };
}

/** The initials of the brand name's Latin words, upper case ("Nova Deco" gives "ND"); "P" when there are none. */
export function defaultCodePrefix(brandName: string): string {
  const words = brandName.match(/\p{Script=Latin}[\p{Script=Latin}\p{M}\p{N}]*/gu) ?? [];
  const initials = words
    .map((word) => word.normalize("NFD")[0].toUpperCase())
    .filter((letter) => /^[A-Z]$/.test(letter))
    .join("");
  return initials.slice(0, 6) || "P";
}

export type CatalogLinkView = {
  enabled: boolean;
  url: string;
  codePrefix: string;
  /** Whether the shared list is on. The code itself is never given back. */
  hasPin: boolean;
  createdAt: string;
  lastUsedAt: string | null;
};

type LinkRow = {
  tokenEncrypted: string;
  enabled: boolean;
  codePrefix: string;
  pinHash: string | null;
  createdAt: Date;
  lastUsedAt: Date | null;
};

function toView(row: LinkRow): CatalogLinkView {
  return {
    enabled: row.enabled,
    url: buildCatalogUrl(decryptToken(row.tokenEncrypted)),
    codePrefix: row.codePrefix,
    hasPin: row.pinHash !== null,
    createdAt: row.createdAt.toISOString(),
    lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
  };
}

export async function getCatalogLinkView(workspaceId: string): Promise<CatalogLinkView | null> {
  const row = await prisma.catalogLink.findUnique({ where: { workspaceId } });
  return row ? toView(row) : null;
}

/** Makes the brand's link; one that exists is returned as it is. */
export async function createCatalogLink(
  workspaceId: string,
  brandName: string,
  userId: string | null
): Promise<CatalogLinkView> {
  const existing = await prisma.catalogLink.findUnique({ where: { workspaceId } });
  if (existing) return toView(existing);
  const token = generateCatalogToken();
  try {
    const row = await prisma.catalogLink.create({
      data: {
        workspaceId,
        tokenHash: hashCatalogToken(token),
        tokenEncrypted: encryptToken(token),
        codePrefix: defaultCodePrefix(brandName),
        createdByUserId: userId,
      },
    });
    return toView(row);
  } catch (error) {
    // Created at the same moment by another request: theirs stands.
    const raced = await prisma.catalogLink.findUnique({ where: { workspaceId } });
    if (raced) return toView(raced);
    throw error;
  }
}

/** A new token on the same row: the old address 404s from now on. Null when the brand has no link. */
export async function rotateCatalogLink(workspaceId: string): Promise<CatalogLinkView | null> {
  const token = generateCatalogToken();
  const updated = await prisma.catalogLink.updateMany({
    where: { workspaceId },
    // A new link is asked for in order to be used: it comes on, even if the old one was off.
    data: { tokenHash: hashCatalogToken(token), tokenEncrypted: encryptToken(token), enabled: true },
  });
  return updated.count === 1 ? getCatalogLinkView(workspaceId) : null;
}

export async function setCatalogLinkEnabled(workspaceId: string, enabled: boolean): Promise<CatalogLinkView | null> {
  const updated = await prisma.catalogLink.updateMany({ where: { workspaceId }, data: { enabled } });
  return updated.count === 1 ? getCatalogLinkView(workspaceId) : null;
}

/** `codePrefix` must already be 1 to 6 characters of A-Z and 0-9. */
export async function setCatalogLinkPrefix(workspaceId: string, codePrefix: string): Promise<CatalogLinkView | null> {
  if (!CODE_PREFIX_PATTERN.test(codePrefix)) return null;
  const updated = await prisma.catalogLink.updateMany({ where: { workspaceId }, data: { codePrefix } });
  return updated.count === 1 ? getCatalogLinkView(workspaceId) : null;
}

/**
 * Sets the code that opens the shared list (six digits), or takes it away
 * (`null`): without a code the link only sends and shows nothing. A new code
 * makes every phone ask for it again.
 */
export async function setCatalogLinkPin(workspaceId: string, pin: string | null): Promise<CatalogLinkView | null> {
  if (pin !== null && !PIN_PATTERN.test(pin)) return null;
  const link = await prisma.catalogLink.findUnique({ where: { workspaceId }, select: { id: true } });
  if (!link) return null;
  await prisma.catalogLink.updateMany({
    where: { id: link.id, workspaceId },
    data: { pinHash: pin === null ? null : hashCatalogPin(link.id, pin) },
  });
  return getCatalogLinkView(workspaceId);
}

/** CATALOG_LINK drafts waiting for the brand's review. */
export function countPendingCatalogDrafts(workspaceId: string): Promise<number> {
  return prisma.product.count({ where: { workspaceId, status: "DRAFT", source: "CATALOG_LINK" } });
}
