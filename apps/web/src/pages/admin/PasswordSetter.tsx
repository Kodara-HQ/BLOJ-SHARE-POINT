import { Eye, EyeOff, Wand2 } from 'lucide-react';
import { useState } from 'react';
import { PASSWORD_HINT } from '../../components/auth/PasswordErrors';
import { Button } from '../../components/ui/Button';
import { Field } from '../../components/ui/Field';

/** No 0/O, 1/l/I: easy to read out or copy from a screen. */
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';

/** A random password such as "Kq7m-Xw2c-Hp9t-Rz4b" (16 random characters). */
function generatePassword(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  const chars = [...bytes].map((b) => ALPHABET[b % ALPHABET.length]);
  return [0, 4, 8, 12].map((i) => chars.slice(i, i + 4).join('')).join('-');
}

export interface PasswordValue {
  password: string;
  mustChangePassword: boolean;
}

/** Password an administrator types (or generates) for someone, plus "change at first sign-in". */
export function PasswordSetter({
  value,
  onChange,
}: {
  value: PasswordValue;
  onChange: (v: PasswordValue) => void;
}) {
  const [visible, setVisible] = useState(false);
  return (
    <div className="space-y-3">
      <div className="flex items-end gap-2">
        <Field
          className="flex-1"
          label="Password"
          type={visible ? 'text' : 'password'}
          autoComplete="new-password"
          spellCheck={false}
          value={value.password}
          onChange={(e) => onChange({ ...value, password: e.target.value })}
          required
        />
        <Button
          variant="secondary"
          className="h-10"
          aria-label={visible ? 'Hide password' : 'Show password'}
          onClick={() => setVisible((v) => !v)}
        >
          {visible ? <EyeOff className="size-4" aria-hidden /> : <Eye className="size-4" aria-hidden />}
        </Button>
        <Button
          variant="secondary"
          className="h-10"
          onClick={() => {
            onChange({ ...value, password: generatePassword() });
            setVisible(true);
          }}
        >
          <Wand2 className="size-4" aria-hidden /> Generate
        </Button>
      </div>
      <p className="-mt-2 text-xs text-slate-500">{PASSWORD_HINT}</p>
      <label className="flex items-start gap-2 text-sm text-slate-700">
        <input
          type="checkbox"
          className="mt-0.5 size-4 rounded border-slate-300"
          checked={value.mustChangePassword}
          onChange={(e) => onChange({ ...value, mustChangePassword: e.target.checked })}
        />
        <span>
          Ask them to choose their own password the first time they sign in
          <span className="block text-xs text-slate-500">
            Recommended. Give them the password in person; it is not emailed.
          </span>
        </span>
      </label>
    </div>
  );
}
