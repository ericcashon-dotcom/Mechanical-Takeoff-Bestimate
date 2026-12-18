/**
 * The New project dialog (docs/ui-notes.md): Name (required) and Job number (optional).
 * Create is the default button; it opens the new project's workspace.
 */
import { useState } from 'react';
import type { ReactNode } from 'react';
import { Button } from '../common/Button';
import { Dialog } from '../common/Dialog';
import { TextField } from '../common/TextField';

/** The longest name and job number the platform accepts (src/shared/validate.ts has the same numbers). */
const MAX_NAME_CHARS = 200;
const MAX_JOB_CHARS = 100;

export interface NewProjectDialogProps {
  readonly onCreate: (info: { name: string; jobNumber: string }) => Promise<boolean>;
  readonly onCancel: () => void;
}

export function NewProjectDialog(props: NewProjectDialogProps): ReactNode {
  const [name, setName] = useState('');
  const [jobNumber, setJobNumber] = useState('');
  const [nameError, setNameError] = useState<string | null>(null);
  const [working, setWorking] = useState(false);

  const submit = (): void => {
    if (working) return;
    if (name.trim() === '') {
      setNameError('Type a name for the project.');
      return;
    }
    setWorking(true);
    void props.onCreate({ name: name.trim(), jobNumber: jobNumber.trim() });
  };

  return (
    <Dialog
      title="New project"
      testId="new-project-dialog"
      onSubmit={submit}
      onCancel={() => {
        if (!working) props.onCancel();
      }}
      buttons={
        <>
          <Button onClick={props.onCancel} disabled={working} testId="new-project-cancel">
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={working} testId="new-project-create">
            Create
          </Button>
        </>
      }
    >
      <TextField
        label="Name"
        value={name}
        onChange={(value) => {
          setName(value);
          if (nameError !== null) setNameError(null);
        }}
        maxLength={MAX_NAME_CHARS}
        error={nameError}
        autoFocus
        disabled={working}
        testId="new-project-name"
      />
      <TextField label="Job number" optional value={jobNumber} onChange={setJobNumber} maxLength={MAX_JOB_CHARS} disabled={working} testId="new-project-job" />
    </Dialog>
  );
}
