import { useState } from 'react';
import { Text, TextInput } from 'react-native';
import { ApiError } from '../api';
import { useApp } from '../state';
import { Btn, color, H1, P, Screen } from '../ui';

export function Upgrade() {
  return (
    <Screen>
      <H1>Update the app to continue</H1>
      <P>This version of the app is too old to be used safely with the school’s system. Install the latest version from the store, then open it again.</P>
    </Screen>
  );
}

export function Unsafe() {
  return (
    <Screen>
      <H1>This copy of the app cannot keep school data safely</H1>
      <P>The school’s data on a phone has to be locked with encryption, and this build of the app has none. Nothing has been saved on this phone. Install the school’s own build of the app instead.</P>
    </Screen>
  );
}

export function Locked() {
  const { unlock } = useApp();
  const [failed, setFailed] = useState(false);
  return (
    <Screen>
      <H1>School app is locked</H1>
      <P>Use your fingerprint, face or phone code to open it.</P>
      {failed ? <P style={{ color: color.bad }}>That did not work. Try again.</P> : null}
      <Btn label="Unlock" onPress={() => void unlock().then((ok) => setFailed(!ok))} />
    </Screen>
  );
}

const field = { minHeight: 48, borderWidth: 1.5, borderColor: color.line, borderRadius: 10, paddingHorizontal: 12, fontSize: 16, backgroundColor: '#fff', color: color.ink } as const;

export function SignIn() {
  const { signIn, verifyMfa } = useApp();
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [challenge, setChallenge] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const run = async (job: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await job();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'The school could not be reached. Check your connection and try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen>
      <H1>Sign in</H1>
      {challenge ? (
        <>
          <P>Enter the 6-digit code from your authenticator app.</P>
          <TextInput accessibilityLabel="Authenticator code" style={field} value={code} onChangeText={setCode} keyboardType="number-pad" autoComplete="one-time-code" maxLength={8} />
          <Btn label="Verify" disabled={busy || code.length < 6} onPress={() => void run(() => verifyMfa(challenge, code))} />
        </>
      ) : (
        <>
          <Text style={{ color: color.muted }}>Use the same email or phone number and password as on the website.</Text>
          <TextInput accessibilityLabel="Email or phone" style={field} value={identifier} onChangeText={setIdentifier} autoCapitalize="none" autoCorrect={false} keyboardType="email-address" autoComplete="username" />
          <TextInput accessibilityLabel="Password" style={field} value={password} onChangeText={setPassword} secureTextEntry autoComplete="current-password" />
          <Btn label="Sign in" disabled={busy || !identifier || !password} onPress={() => void run(async () => { const r = await signIn(identifier.trim(), password); if (r.challengeToken) setChallenge(r.challengeToken); })} />
        </>
      )}
      {error ? <Text accessibilityRole="alert" style={{ color: color.bad, fontSize: 15 }}>{error}</Text> : null}
    </Screen>
  );
}
