import { NextRequest, NextResponse } from "next/server";
import { ForbiddenError, UnauthenticatedError, requireAdmin } from "@/lib/auth";
import {
  getKidSafeSettings,
  hasHeldMailbox,
  parsePatterns,
  saveKidSafeSettings,
} from "@/lib/kid-safe";

const MAX_PATTERNS = 200;

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, ctx: Ctx) {
  try {
    await requireAdmin();
    const settings = await getKidSafeSettings((await ctx.params).id);
    if (!settings) return NextResponse.json({ error: "not_found" }, { status: 404 });
    return NextResponse.json(settings);
  } catch (e) {
    return errorResponse(e);
  }
}

export async function PUT(req: NextRequest, ctx: Ctx) {
  try {
    await requireAdmin();
    const { id } = await ctx.params;
    if (!(await getKidSafeSettings(id))) {
      return NextResponse.json({ error: "not_found" }, { status: 404 });
    }

    const b = (await req.json().catch(() => null)) as {
      restricted?: unknown;
      patterns?: unknown;
    } | null;
    if (typeof b?.restricted !== "boolean" || !Array.isArray(b.patterns)) {
      return NextResponse.json({ error: "restricted and patterns required" }, { status: 400 });
    }
    const parsed = parsePatterns(b.patterns);
    if (!parsed.ok) {
      return NextResponse.json(
        { error: `Not an address or @domain: ${parsed.invalid}` },
        { status: 400 },
      );
    }
    if (parsed.patterns.length > MAX_PATTERNS) {
      return NextResponse.json({ error: `At most ${MAX_PATTERNS} contacts` }, { status: 400 });
    }
    if (b.restricted && !(await hasHeldMailbox(id))) {
      return NextResponse.json(
        { error: "Create a mailbox named held on this domain first. It collects mail from strangers." },
        { status: 409 },
      );
    }

    const settings = { restricted: b.restricted, patterns: parsed.patterns };
    await saveKidSafeSettings(id, settings);
    return NextResponse.json(settings);
  } catch (e) {
    return errorResponse(e);
  }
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
