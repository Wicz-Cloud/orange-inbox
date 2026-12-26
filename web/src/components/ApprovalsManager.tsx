import { getCurrentUser } from "@/lib/auth";
import { formatFullDate } from "@/lib/format";
import { listPendingApprovals, type ApprovalRow } from "@/lib/send-approvals";
import { ApprovalDecision } from "./ApprovalActions";

// Messages from kid-safe mailboxes to people who aren't approved contacts yet.
// The body is shown as plain text: it was written by someone else and only
// needs to be readable here.
export default async function ApprovalsManager() {
  const user = await getCurrentUser();
  if (!user) return null;
  const items = user.is_admin ? await listPendingApprovals() : [];

  return (
    <div className="flex-1 flex flex-col overflow-hidden">
      <header className="px-4 py-4 sm:px-6 border-b border-neutral-200 dark:border-neutral-800">
        <h1 className="text-base font-semibold">Approvals</h1>
        <p className="mt-1 text-xs text-neutral-500">
          Emails to people who aren&apos;t approved contacts yet. Approving sends the email and lets
          that mailbox and that person write to each other from then on.
        </p>
      </header>
      <div className="flex-1 overflow-y-auto">
        <div className="mx-auto max-w-3xl px-4 py-6 sm:px-6">
          {!user.is_admin ? (
            <p className="text-sm text-neutral-500">Only admins can approve emails.</p>
          ) : items.length === 0 ? (
            <p className="text-sm text-neutral-500">Nothing is waiting for you.</p>
          ) : (
            <ul className="space-y-4">
              {items.map(item => (
                <Approval key={item.id} item={item} />
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}

function Approval({ item }: { item: ApprovalRow }) {
  return (
    <li className="rounded-md border border-neutral-200 dark:border-neutral-800 p-4">
      <p className="text-sm">
        <span className="font-medium">{item.requester}</span> wants to email{" "}
        <span className="font-medium break-all">{item.newContacts.join(", ")}</span>
      </p>
      <dl className="mt-2 space-y-0.5 text-xs text-neutral-500 break-words">
        <Field name="From" value={item.mailbox} />
        <Field name="To" value={item.to.join(", ")} />
        <Field name="Cc" value={item.cc.join(", ")} />
        <Field name="Bcc" value={item.bcc.join(", ")} />
        <Field name="Attached" value={item.attachments.join(", ")} />
        <Field name="Written" value={formatFullDate(item.created_at)} />
        <Field name="Send at" value={item.scheduled_for ? formatFullDate(item.scheduled_for) : ""} />
      </dl>
      <p className="mt-3 text-sm font-medium break-words">{item.subject || "(no subject)"}</p>
      <div className="mt-1 max-h-72 overflow-y-auto whitespace-pre-wrap break-words text-sm">
        {item.text}
      </div>
      <ApprovalDecision id={item.id} />
    </li>
  );
}

function Field({ name, value }: { name: string; value: string }) {
  if (!value) return null;
  return (
    <div>
      <dt className="inline">{name}: </dt>
      <dd className="inline">{value}</dd>
    </div>
  );
}
