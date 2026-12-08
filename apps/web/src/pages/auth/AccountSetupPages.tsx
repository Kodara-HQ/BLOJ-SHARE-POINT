import { useNavigate } from 'react-router';
import { useAuth } from '../../auth/context';
import { ChangePasswordForm } from '../../components/account/ChangePasswordForm';
import { MfaEnrolment } from '../../components/account/MfaEnrolment';
import { AuthLayout } from '../../components/auth/AuthLayout';

function SignOutLink() {
  const { logout } = useAuth();
  return (
    <button
      type="button"
      onClick={() => void logout()}
      className="mt-4 block w-full text-center text-sm text-slate-600 hover:underline"
    >
      Sign out
    </button>
  );
}

/** After each step the session is refreshed so the new access token drops the restriction. */
function useFinishStep() {
  const { reload } = useAuth();
  const navigate = useNavigate();
  return async () => {
    await reload();
    navigate('/', { replace: true });
  };
}

export function SetupPasswordPage() {
  const finish = useFinishStep();
  return (
    <AuthLayout
      title="Choose your own password"
      subtitle="Your account uses a temporary password. Replace it before continuing."
    >
      <ChangePasswordForm onDone={finish} submitLabel="Save password" />
      <SignOutLink />
    </AuthLayout>
  );
}

export function SetupMfaPage() {
  const finish = useFinishStep();
  return (
    <AuthLayout
      title="Set up two-step verification"
      subtitle="Your role requires a code from your phone at every sign-in."
    >
      <MfaEnrolment onFinished={finish} />
      <SignOutLink />
    </AuthLayout>
  );
}
