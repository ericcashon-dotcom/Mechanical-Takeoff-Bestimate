/**
 * The question before leaving with changes that are not saved (docs/ARCHITECTURE.md
 * section 6; docs/ui-notes.md, Top bar): "Your latest changes to <name> are not saved in the
 * project (<cause>). A copy is kept ..." with Try again (the default, Enter), Close anyway
 * and Stay (Esc). The session decides what each answer does (src/app/session.ts).
 */
import type { ReactNode } from 'react';
import { notSavedSentence, rescueSentence } from '../../app/context';
import type { UnsavedChoice, UnsavedQuestion } from '../../app/context';
import { Button } from './Button';
import { Dialog } from './Dialog';

export function UnsavedChangesDialog(props: { question: UnsavedQuestion; onAnswer: (choice: UnsavedChoice) => void }): ReactNode {
  const { question, onAnswer } = props;
  const answer = (choice: UnsavedChoice): void => {
    if (!question.trying) onAnswer(choice);
  };
  return (
    <Dialog
      title="Changes not saved"
      role="alertdialog"
      testId="unsaved-dialog"
      onSubmit={() => answer('try-again')}
      onCancel={() => answer('stay')}
      buttons={
        <>
          <Button onClick={() => answer('stay')} disabled={question.trying} testId="unsaved-stay">
            Stay
          </Button>
          <Button variant="danger" onClick={() => answer('close-anyway')} disabled={question.trying} testId="unsaved-close-anyway">
            Close anyway
          </Button>
          <Button type="submit" variant="primary" autoFocus disabled={question.trying} testId="unsaved-try-again">
            {question.trying ? 'Trying again…' : 'Try again'}
          </Button>
        </>
      }
    >
      <p data-testid="unsaved-message" data-leaving={question.leaving} data-trying={String(question.trying)}>
        {notSavedSentence(question.projectName, question.cause)} {rescueSentence(question.rescueName)}
      </p>
    </Dialog>
  );
}
