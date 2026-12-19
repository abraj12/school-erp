import { Tabs } from 'expo-router';
import { useApp } from '../../src/state';
import { color } from '../../src/ui';

export default function TabsLayout() {
  const { counts } = useApp();
  const waiting = counts.pending + counts.needsAttention;
  return (
    <Tabs screenOptions={{ headerShown: false, tabBarActiveTintColor: color.brand, tabBarLabelStyle: { fontSize: 13, fontWeight: '600' } }}>
      <Tabs.Screen name="index" options={{ title: 'Today' }} />
      <Tabs.Screen name="sync" options={{ title: 'Sync', tabBarBadge: waiting > 0 ? waiting : undefined }} />
      <Tabs.Screen name="settings" options={{ title: 'Settings' }} />
    </Tabs>
  );
}
