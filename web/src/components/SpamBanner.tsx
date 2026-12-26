"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";

// Shown above a thread in Spam: why it was filed, and the way out.
export default function SpamBanner({
  messageId,
  fromAddr,
  reasons,
}: {
  // Inbound message whose sender "Not spam" will trust; null hides the button.
  messageId: string | null;
  fromAddr: string;
  reasons: string[];
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [failed, setFailed] = useState(false);

  function notSpam() {
    setFailed(false);
    startTransition(async () => {
      const res = await fetch(`/api/messages/${messageId}/not-spam`, { method: "POST" }).catch(
        () => null,
      );
      if (!res?.ok) {
        setFailed(true);
        return;
      }
      router.refresh();
    });
  }

  return (
    <div
      role="note"
      className="flex flex-wrap items-center justify-between gap-2 border-b border-rose-300 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-900/20 px-4 py-2 sm:px-6 text-xs text-rose-900 dark:text-rose-200"
    >
      <span>
        <strong>In Spam.</strong>{" "}
        {reasons.length > 0 && `${reasons.join(". ")}. `}
        Don&apos;t open links or attachments unless you trust the sender.
        {failed && <span role="alert"> Couldn&apos;t move it. Try again.</span>}
      </span>
      {messageId && (
        <button
          type="button"
          onClick={notSpam}
          disabled={isPending}
          title={`Move to the inbox and trust ${fromAddr}`}
          className="rounded-md border border-rose-300 dark:border-rose-800 px-2 py-1 font-medium hover:bg-rose-100 dark:hover:bg-rose-900/40 disabled:opacity-50"
        >
          Not spam
        </button>
      )}
    </div>
  );
}
