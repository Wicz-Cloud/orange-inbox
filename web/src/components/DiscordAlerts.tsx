"use client";

import { useEffect, useState, useTransition } from "react";

// Opt-in new-mail alerts to the user's own Discord channel. The saved URL is
// never sent back to the browser, so this only shows on or off.
export default function DiscordAlerts() {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [url, setUrl] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const res = await fetch("/api/me/discord").catch(() => null);
      if (cancelled) return;
      if (!res?.ok) return setError("Couldn't load this setting.");
      setEnabled(((await res.json()) as { enabled: boolean }).enabled);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  function save(init: RequestInit) {
    setError(null);
    startTransition(async () => {
      const res = await fetch("/api/me/discord", init).catch(() => null);
      const b = (await res?.json().catch(() => null)) as { enabled?: boolean; error?: string } | null;
      if (!res?.ok) return setError(b?.error ?? "Failed, try again.");
      setEnabled(b?.enabled ?? false);
      setUrl("");
    });
  }

  return (
    <div className="mt-3 rounded-lg border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 px-4 py-3 text-sm">
      <div className="font-medium">New mail in Discord</div>
      <p className="mt-0.5 text-xs text-neutral-500">
        {enabled
          ? "On. Primary mail and mail needing action in mailboxes you own is posted to your channel."
          : "Posts the sender and subject of Primary mail and mail needing action, for mailboxes you own. Anyone in the channel can read them, and Discord keeps them. Kid-safe mailboxes are never posted."}
      </p>
      {enabled === false && (
        <form
          className="mt-2 flex gap-2"
          onSubmit={e => {
            e.preventDefault();
            save({
              method: "PUT",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ url }),
            });
          }}
        >
          <input
            type="password"
            autoComplete="off"
            aria-label="Discord webhook URL"
            placeholder="Discord webhook URL"
            value={url}
            onChange={e => setUrl(e.target.value)}
            className="min-w-0 flex-1 rounded-md border border-neutral-300 dark:border-neutral-700 bg-transparent px-2 py-1.5 text-xs"
          />
          <button
            type="submit"
            disabled={isPending || !url.trim()}
            className="rounded-md bg-[var(--color-brand)] px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
          >
            {isPending ? "Testing…" : "Turn on"}
          </button>
        </form>
      )}
      {enabled && (
        <button
          type="button"
          disabled={isPending}
          onClick={() => save({ method: "DELETE" })}
          className="mt-2 rounded-md border border-neutral-300 dark:border-neutral-700 px-3 py-1.5 text-xs disabled:opacity-50"
        >
          Turn off
        </button>
      )}
      {error && <p role="alert" className="mt-2 text-xs text-red-600">{error}</p>}
    </div>
  );
}
