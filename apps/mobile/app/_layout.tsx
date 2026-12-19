import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { ActivityIndicator, View } from 'react-native';
import { AppProvider, useApp } from '../src/state';
import { Locked, SignIn, Unsafe, Upgrade } from '../src/screens/gates';
import { color } from '../src/ui';

export default function Root() {
  return (
    <AppProvider>
      <StatusBar style="dark" />
      <Gate />
    </AppProvider>
  );
}

/** Nothing of the school is shown until the phone is supported, safe, signed in and, if asked, unlocked. */
function Gate() {
  const { phase } = useApp();
  if (phase === 'starting') return <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: color.page }}><ActivityIndicator accessibilityLabel="Starting" /></View>;
  if (phase === 'upgrade') return <Upgrade />;
  if (phase === 'unsafe') return <Unsafe />;
  if (phase === 'signedOut') return <SignIn />;
  if (phase === 'locked') return <Locked />;
  return <Stack screenOptions={{ headerShown: false }} />;
}
