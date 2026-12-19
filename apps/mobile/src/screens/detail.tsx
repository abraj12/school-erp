import { useRouter } from 'expo-router';
import type { ReactNode } from 'react';
import { Btn, H1, P, Screen } from '../ui';

/** A job screen: a way back, a title, and a plain note when the school's data is not on this phone. */
export function Job({ title, found, children }: { title: string; found: boolean; children: ReactNode }) {
  const router = useRouter();
  return (
    <Screen>
      <Btn kind="quiet" label="Back" onPress={() => router.back()} />
      <H1>{title}</H1>
      {found ? children : <P>This is no longer on your list. Go back and pull the school’s data again from the Sync tab.</P>}
    </Screen>
  );
}
