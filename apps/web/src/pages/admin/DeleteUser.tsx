import { useState } from 'react';
import { useNavigate } from 'react-router';
import { adminKeys, useAdminMutation, useUsers, type AdminUser } from '../../api/admin';
import { apiDelete } from '../../api/client';
import { FormError } from '../../components/auth/PasswordErrors';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { Dialog } from '../../components/ui/Dialog';
import { Field } from '../../components/ui/Field';
import { SelectField } from '../../components/ui/SelectField';

/** Super Admin only: permanently deletes a deactivated account after handing its documents over. */
export function DeleteUser({ user }: { user: AdminUser }) {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [receiver, setReceiver] = useState('');
  const [typed, setTyped] = useState('');
  const active = useUsers({ status: 'active', limit: 100, offset: 0 });
  const remove = useAdminMutation(
    () => apiDelete<void>(`/users/${user.uuid}`, { transferToUuid: receiver }),
    [adminKeys.users],
  );

  if (user.status !== 'deactivated') {
    return <p className="text-xs text-slate-500">To delete this account permanently, deactivate it first.</p>;
  }
  const close = () => {
    setOpen(false);
    setReceiver('');
    setTyped('');
    remove.reset();
  };
  const confirmed = typed.trim().toUpperCase() === user.employeeId;
  return (
    <>
      <Button variant="danger" onClick={() => setOpen(true)}>
        Delete user
      </Button>
      {open && (
        <Dialog
          title="Delete user permanently?"
          description={`${user.displayName} (${user.employeeId}) will be removed and can’t be restored.`}
          onClose={close}
          footer={
            <>
              <Button variant="secondary" onClick={close}>
                Cancel
              </Button>
              <Button
                variant="danger"
                disabled={!receiver || !confirmed || remove.isPending}
                onClick={() =>
                  remove.mutate(undefined, { onSuccess: () => navigate('/admin/users', { replace: true }) })
                }
              >
                {remove.isPending ? 'Deleting…' : 'Delete user'}
              </Button>
            </>
          }
        >
          <div className="space-y-4">
            <FormError error={remove.error} />
            <Alert tone="warning">
              Their documents and folders, including My Documents and anything in the Recycle Bin, go to the
              person you choose. Access shared with them is removed. The activity log keeps its entries.
            </Alert>
            <SelectField
              label="Give their documents to"
              value={receiver}
              onChange={(e) => setReceiver(e.target.value)}
              options={[
                { value: '', label: 'Choose a person…' },
                ...(active.data?.data ?? [])
                  .filter((u) => u.uuid !== user.uuid)
                  .map((u) => ({ value: u.uuid, label: `${u.displayName} (${u.employeeId})` })),
              ]}
            />
            <Field
              label={`Type ${user.employeeId} to confirm`}
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              autoComplete="off"
              spellCheck={false}
            />
          </div>
        </Dialog>
      )}
    </>
  );
}
