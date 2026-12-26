import { NextRequest, NextResponse } from "next/server";
import { ForbiddenError, UnauthenticatedError, requireAdmin, requireUser } from "@/lib/auth";
import { cancelApproval, decideApproval } from "@/lib/send-approvals";

type Ctx = { params: Promise<{ id: string }> };

// Admin decision on a message waiting to go to someone new.
export async function POST(req: NextRequest, ctx: Ctx) {
  try {
    const admin = await requireAdmin();
    const b = (await req.json().catch(() => null)) as { approve?: unknown } | null;
    if (typeof b?.approve !== "boolean") {
      return NextResponse.json({ error: "approve required" }, { status: 400 });
    }
    return result(await decideApproval((await ctx.params).id, admin.id, b.approve));
  } catch (e) {
    return errorResponse(e);
  }
}

// The sender withdraws their own request.
export async function DELETE(_req: NextRequest, ctx: Ctx) {
  try {
    const user = await requireUser();
    return result(await cancelApproval((await ctx.params).id, user.id));
  } catch (e) {
    return errorResponse(e);
  }
}

function result(done: boolean) {
  return done
    ? NextResponse.json({ ok: true })
    : NextResponse.json({ error: "Already decided or withdrawn" }, { status: 409 });
}

function errorResponse(e: unknown) {
  if (e instanceof UnauthenticatedError) {
    return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
  }
  if (e instanceof ForbiddenError) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }
  console.error(e);
  return NextResponse.json({ error: "internal_error" }, { status: 500 });
}
