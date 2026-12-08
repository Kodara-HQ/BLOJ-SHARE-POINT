import { ApiError } from '../../api/client';
import { Alert } from '../ui/Alert';

/** Shows API errors, listing each password-policy problem when the server returns them. */
export function FormError({ error }: { error: unknown }) {
  if (!error) return null;
  const details = error instanceof ApiError && Array.isArray(error.details) ? error.details : [];
  const problems = details.filter((d): d is string => typeof d === 'string');
  const message = error instanceof Error ? error.message : 'Something went wrong.';
  return (
    <Alert tone="error">
      <p>{message}</p>
      {problems.length > 0 && (
        <ul className="mt-1 list-disc pl-4">
          {problems.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      )}
    </Alert>
  );
}

export const PASSWORD_HINT =
  'At least 12 characters. A few unrelated words make a strong, memorable password.';
