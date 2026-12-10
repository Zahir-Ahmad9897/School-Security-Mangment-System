import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Button, Feedback, Field } from '../ledger.jsx';
import { Dialog, useToast } from '../ui.jsx';

/**
 * Table class for every list here: below 640px each row stacks into labelled lines.
 * The base table rule fixes the cell height, so a stacked cell that wraps is allowed to grow.
 */
export const STACKED_TABLE = 'ledger-stack max-sm:[&_td]:!h-auto';

/** Labelled search input placed above every list on the school setup screens. */
export function SearchBox({ label, value, onChange, placeholder }) {
  return (
    <Field type="search" label={label} value={value} placeholder={placeholder} autoComplete="off"
      className="w-full sm:max-w-xs" onChange={(event) => onChange(event.target.value)} />
  );
}

/** Title, one line of context and the primary action of one area. */
export function SectionHeading({ id, title, description, children }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-md">
      <div className="min-w-0">
        <h2 id={id} className="text-headline-md text-on-surface [overflow-wrap:anywhere]">{title}</h2>
        {description && <p className="mt-xs text-body-sm text-on-surface-variant">{description}</p>}
      </div>
      {children && <div className="ledger-actions">{children}</div>}
    </div>
  );
}

/** Search box on the left, the list's actions on the right; stacks on narrow screens. */
export function ListToolbar({ children }) {
  return <div className="flex flex-wrap items-end justify-between gap-md">{children}</div>;
}

/** Shown in a table body when the search leaves nothing. */
export function NoMatches({ columns, search }) {
  return (
    <tr>
      <td colSpan={columns} className="!whitespace-normal text-on-surface-variant">
        Nothing matches “{search}”. Clear the search to see the whole list.
      </td>
    </tr>
  );
}

/**
 * Runs one save: the API call, a confirmation toast, then a reload of the setup.
 * It rejects with the server's error so the caller can show the message where
 * the save was started.
 */
export function useSchoolWrite(onChanged) {
  const toast = useToast();
  return useCallback(async (action, successMessage) => {
    const result = await action();
    if (successMessage) toast.success(successMessage);
    await onChanged();
    return result;
  }, [onChanged, toast]);
}

/** Busy and error state of one form. The server's message is shown as returned. */
export function useSubmit() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submit = useCallback(async (action) => {
    setBusy(true);
    setError('');
    try {
      await action();
      return true;
    } catch (cause) {
      setError(cause.message || 'The change could not be saved. Try again.');
      return false;
    } finally {
      setBusy(false);
    }
  }, []);
  return { busy, error, submit };
}

/** A form in a dialog. Mount it only while it is open, so each opening starts clean. */
export function FormDialog({ title, onClose, onSubmit, busy, error, submitLabel = 'Save', submitDisabled = false, size, children }) {
  const form = useRef(null);
  // The dialog itself focuses its close button; a form is opened to be filled in, so start in its first field.
  useEffect(() => { form.current?.querySelector('input:not([disabled]), select:not([disabled]), textarea:not([disabled])')?.focus(); }, []);
  return (
    <Dialog open onClose={() => { if (!busy) onClose(); }} title={title} size={size}>
      <form ref={form} className="grid gap-md" onSubmit={(event) => { event.preventDefault(); onSubmit(); }}>
        {children}
        {error && <Feedback tone="error">{error}</Feedback>}
        <div className="ledger-dialog-footer">
          <Button variant="secondary" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button type="submit" busy={busy} disabled={submitDisabled}>{submitLabel}</Button>
        </div>
      </form>
    </Dialog>
  );
}

/**
 * Asks before an action that removes data or cannot be undone. `onConfirm`
 * rejects with the server's error; the dialog then stays open and shows it.
 */
export function ConfirmAction({ title, message, confirmLabel, variant = 'danger', onConfirm, onClose }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const confirm = async () => {
    setBusy(true);
    setError('');
    try {
      await onConfirm();
    } catch (cause) {
      setError(cause.message || 'The change could not be saved. Try again.');
      setBusy(false);
    }
  };
  return (
    <Dialog open onClose={() => { if (!busy) onClose(); }} title={title}
      footer={(
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button variant={variant} busy={busy} onClick={confirm}>{confirmLabel}</Button>
        </>
      )}>
      <div className="grid gap-md">
        <p className="text-body-sm text-on-surface-variant">{message}</p>
        {error && <Feedback tone="error">{error}</Feedback>}
      </div>
    </Dialog>
  );
}
