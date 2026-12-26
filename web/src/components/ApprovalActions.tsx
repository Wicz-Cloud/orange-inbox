"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";

export function ApprovalDecision({ id }: { id: string }) {
  const { act, error, isPending } = useApproval(id);
  return (
    <div className="mt-3 flex flex-wrap items-center gap-2">
      <button
        type="button"
        disabled={isPending}
        onClick={() => act({ method: "POST", body: { approve: true } })}
        className="rounded-md bg-[var(--color-brand)] px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50"
      >
        Approve and send
      </button>
      <button
        type="button"
        disabled={isPending}
        onClick={() => act({ method: "POST", body: { approve: false } })}
        className="rounded-md border border-neutral-300 dark:border-neutral-700 px-3 py-1.5 text-sm disabled:opacity-50"
      >
        Don&apos;t send
      </button>
      {error && <span role="alert" className="text-xs text-red-600">{error}</span>}
    </div>
  );
}

export function WithdrawApprovalButton({ id }: { id: string }) {
  const { act, error, isPending } = useApproval(id);
  return (
    <button
      type="button"
      disabled={isPending}
      onClick={() => act({ method: "DELETE" })}
      className="shrink-0 text-xs text-red-600 hover:underline disabled:opacity-50"
    >
      {error ?? "Cancel"}
    </button>
  );
}

function useApproval(id: string) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  function act({ method, body }: { method: string; body?: object }) {
    setError(null);
    startTransition(async () => {
      const res = await fetch(`/api/approvals/${id}`, {
        method,
        headers: { "content-type": "application/json" },
        body: body && JSON.stringify(body),
      }).catch(() => null);
      if (!res?.ok) {
        const b = (await res?.json().catch(() => null)) as { error?: string } | null | undefined;
        setError(b?.error ?? "Failed, try again");
        if (res?.status !== 409) return;
      }
      router.refresh();
    });
  }
  return { act, error, isPending };
}
