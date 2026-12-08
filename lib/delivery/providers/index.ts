/**
 * The delivery companies a brand can connect. Adding one is a file next to
 * this one and a line below (docs/delivery-providers.md); the bot and the
 * page need no change.
 */
import type { DeliveryAdapter } from "../types";
import { fakeDelivery } from "./fake";
import { zrExpress } from "./zr-express";

export function deliveryAdapters(): DeliveryAdapter[] {
  return [zrExpress, ...(process.env.DELIVERY_FAKE === "1" ? [fakeDelivery] : [])];
}

export function deliveryAdapter(id: string): DeliveryAdapter | null {
  return deliveryAdapters().find((adapter) => adapter.id === id) ?? null;
}
