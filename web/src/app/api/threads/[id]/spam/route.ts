import { NextRequest, NextResponse } from "next/server";
import { UnauthenticatedError, requireUser } from "@/lib/auth";
import {
  type SpamUndo,
  lastInboundForUser,
  reportSpam,
  undoReportSpam,
} from "@/lib/blocked-senders";

type Ctx = { params: Promise<{ id: string }> };

// Report the conversation as spam, judged by its latest incoming message.
export async function POST(_req: Request, ctx: Ctx) {
  try {
    const user = await requireUser();
    const msg = await lastInboundForUser(user.id, (await ctx.params).id);
    if (!msg) return NextResponse.json({ error: "not_found" }, { status: 404 });
    return NextResponse.json({ ok: true, undo: await reportSpam(msg, user.id) });
  } catch (e) {
    return errorResponse(e);
  }
}

// Undo a report. The body is the `undo` value POST returned.
export async function DELETE(req: NextRequest, ctx: Ctx) {
  try {
    const user = await requireUser();
    const b = (await req.json().catch(() => null)) as Partial<SpamUndo> | null;
    if (!b) return NextResponse.json({ error: "invalid_json" }, { status: 400 });
    const msg = await lastInboundForUser(user.id, (await ctx.params).id);
    if (!msg) return NextResponse.json({ error: "not_found" }, { status: 404 });
    await undoReportSpam(msg, {
      archived: b.archived === true,
      unblock: b.unblock === true,
      retrust: b.retrust === true,
    });
    return NextResponse.json({ ok: true });
  } catch (e) {
    return errorResponse(e);
  }
}

function errorResponse(e: unknown) {
  if (e instanceof UnauthenticatedError) {
    return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
  }
  console.error(e);
  return NextResponse.json({ error: "internal_error" }, { status: 500 });
}
