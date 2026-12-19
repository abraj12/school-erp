import { useState } from 'react';
import { Alert, Switch, View } from 'react-native';
import { APP_VERSION } from '../../src/config';
import { useApp } from '../../src/state';
import { Btn, Card, H1, P, Screen } from '../../src/ui';

export default function Settings() {
  const { data, biometricLock, setBiometricLock, signOut } = useApp();
  const [busy, setBusy] = useState(false);

  const leave = async () => {
    setBusy(true);
    try {
      const r = await signOut();
      if (!r.done) {
        Alert.alert(
          'Work not sent yet',
          `${r.unsynced} item${r.unsynced === 1 ? ' has' : 's have'} not reached the school. Signing out now will lose ${r.unsynced === 1 ? 'it' : 'them'}.`,
          [{ text: 'Stay signed in', style: 'cancel' }, { text: 'Sign out and lose it', style: 'destructive', onPress: () => void signOut({ discardUnsynced: true }) }],
        );
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen>
      <H1>Settings</H1>
      <Card>
        <P>{data?.person.name ?? ''}</P>
        <P muted>{data?.roles.map((r) => r.replaceAll('_', ' ').toLowerCase()).join(', ')}</P>
      </Card>
      <Card>
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <P style={{ flex: 1 }}>Ask for fingerprint, face or phone code when opening the app</P>
          <Switch accessibilityLabel="Lock the app" value={biometricLock} onValueChange={(v) => void setBiometricLock(v)} />
        </View>
      </Card>
      <Btn kind="danger" label="Sign out" disabled={busy} onPress={() => void leave()} />
      <P muted>Signing out removes everything the school keeps on this phone. Version {APP_VERSION}.</P>
    </Screen>
  );
}
