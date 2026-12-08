/** Once a day: every brand's delivery rates and offices read again (lib/delivery/store.ts). */
import { NextRequest, NextResponse } from "next/server";
import { refreshAll } from "@/lib/delivery/store";

export async function GET(request: NextRequest) {
  const cronSecret = process.env.CRON_SECRET || process.env.NEXTAUTH_SECRET;
  if (request.headers.get("authorization") !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
  }
  return NextResponse.json({ success: true, data: await refreshAll() });
}
