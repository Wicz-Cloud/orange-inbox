"use client";

import { useEffect, useState, useTransition } from "react";

interface Settings {
  restricted: boolean;
  patterns: string[];
}

// Approved-contacts editor for one mailbox in Settings → Mailbox access.
// Admin-only, like that section; the API enforces it.
export default function KidSafeSection({ mailboxId, label }: { mailboxId: string; label: string }) {
  const [restricted, setRestricted] = useState(false);
  const [text, setText] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [isPending, startTransition] = useTransition();
  const url = `/api/mailboxes/${mailboxId}/kid-safe`;

  function apply(s: Settings) {
    setRestricted(s.restricted);
    setText(s.patterns.join("\n"));
  }

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const res = await fetch(url).catch(() => null);
      if (cancelled) return;
      if (!res?.ok) {
        setError(`Failed to load (${res?.status ?? "offline"})`);
        return;
      }
      apply((await res.json()) as Settings);
      setLoaded(true);
    })();
    return () => {
      cancelled = true;
    };
  }, [url]);

  function save() {
    setError(null);
    setSaved(false);
    startTransition(async () => {
      const res = await fetch(url, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ restricted, patterns: text.split(/[\s,]+/) }),
      });
      const b = (await res.json().catch(() => ({}))) as Settings & { error?: string };
      if (!res.ok) {
        setError(b.error ?? `Failed (${res.status})`);
        return;
      }
      apply(b);
      setSaved(true);
    });
  }

  return (
    <section className="px-4 py-3 space-y-2 border-t border-neutral-200 dark:border-neutral-800">
      <div className="text-xs uppercase tracking-wider text-neutral-600 dark:text-neutral-400">Kid-safe</div>
      <label className="flex items-center gap-2 text-sm text-neutral-700 dark:text-neutral-300">
        <input
          type="checkbox"
          checked={restricted}
          aria-label={`Approved contacts only for ${label}`}
          disabled={!loaded}
          onChange={e => {
            setRestricted(e.target.checked);
            setSaved(false);
          }}
        />
        <span>
          Approved contacts only{" "}
          <span className="text-xs text-neutral-600 dark:text-neutral-400">
            — can&apos;t email anyone else; mail from anyone else is held for you
          </span>
        </span>
      </label>
      {restricted && (
        <label className="block text-sm">
          <span className="text-xs text-neutral-600 dark:text-neutral-400">
            One per line: an address, or @school.org for everyone there. Family addresses can always
            be emailed, but list them to receive their mail.
          </span>
          <textarea
            value={text}
            onChange={e => {
              setText(e.target.value);
              setSaved(false);
            }}
            rows={5}
            spellCheck={false}
            placeholder={"nana@example.com\n@school.org"}
            className="mt-1 w-full rounded-md border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-neutral-900 px-3 py-1.5 font-mono text-xs focus:outline-none focus:border-[var(--color-brand)]"
          />
        </label>
      )}
      <div className="flex items-center justify-end gap-2 pt-1">
        {error && <span role="alert" className="text-xs text-red-700 dark:text-red-400">{error}</span>}
        {saved && !error && <span className="text-xs text-green-700 dark:text-green-400">Saved</span>}
        <button
          type="button"
          onClick={save}
          disabled={isPending || !loaded}
          aria-label={`Save kid-safe settings for ${label}`}
          className="rounded-md bg-[var(--color-brand)] px-3 py-1 text-xs font-medium text-white disabled:opacity-50"
        >
          Save
        </button>
      </div>
    </section>
  );
}
