import { NextRequest, NextResponse } from "next/server";
import { UnauthenticatedError, requireUser } from "@/lib/auth";
import { hasWebhook, parseWebhookUrl, postDiscord, saveWebhook } from "@/lib/discord";

export async function GET() {
  try {
    const user = await requireUser();
    return NextResponse.json({ enabled: await hasWebhook(user.id) });
  } catch (e) {
    return errorResponse(e);
  }
}

// Saves the webhook only after Discord accepts a test message.
export async function PUT(req: NextRequest) {
  try {
    const user = await requireUser();
    const b = (await req.json().catch(() => null)) as { url?: unknown } | null;
    const url = parseWebhookUrl(b?.url);
    if (!url) {
      return NextResponse.json({ error: "That isn't a Discord webhook URL." }, { status: 400 });
    }
    const status = await postDiscord(url, "New-mail alerts are on for this channel.");
    if (status === null || status >= 300) {
      return NextResponse.json(
        { error: `Discord didn't accept a test message (${status ?? "no answer"}).` },
        { status: 400 },
      );
    }
    await saveWebhook(user.id, url);
    return NextResponse.json({ enabled: true });
  } catch (e) {
    return errorResponse(e);
  }
}

export async function DELETE() {
  try {
    const user = await requireUser();
    await saveWebhook(user.id, null);
    return NextResponse.json({ enabled: false });
  } catch (e) {
    return errorResponse(e);
  }
}

function errorResponse(e: unknown) {
  if (e instanceof UnauthenticatedError) {
    return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
  }
  console.error("discord settings failed", e instanceof Error ? e.name : "");
  return NextResponse.json({ error: "internal_error" }, { status: 500 });
}
