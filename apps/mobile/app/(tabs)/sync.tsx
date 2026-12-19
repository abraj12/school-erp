import { View } from 'react-native';
import { useApp } from '../../src/state';
import { ago, Btn, Card, H1, H2, P, Pill, Screen } from '../../src/ui';

const names: Record<string, string> = { ATTENDANCE_REGISTER: 'Attendance', HOSTEL_ROLL_CALL: 'Roll call', TRIP_BOARDING: 'Bus', MEAL_SERVED: 'Meal', GATE_PASS: 'Gate pass' };

export default function Sync() {
  const { counts, attention, syncing, offline, fetchedAt, syncNow, dismiss } = useApp();
  return (
    <Screen>
      <H1>Sync</H1>
      <Card>
        <H2>{counts.pending === 0 ? 'Everything is sent' : `${counts.pending} waiting to send`}</H2>
        <P muted>{offline ? 'No connection. This phone will keep trying.' : 'Sent as soon as there is a connection.'}</P>
        <P muted>School data last updated {ago(fetchedAt)}.</P>
        <Btn label={syncing ? 'Sending…' : 'Send now'} disabled={syncing} onPress={() => void syncNow()} />
      </Card>
      {attention.length > 0 ? <H2>The school refused these</H2> : null}
      {attention.map((op) => (
        <Card key={op.clientUuid}>
          <View style={{ flexDirection: 'row', gap: 8 }}><Pill tone="bad" text={names[op.type] ?? op.type} /></View>
          <P>{op.message ?? 'The school refused this.'}</P>
          <P muted>Done on this phone {ago(op.occurredAt)}.</P>
          <Btn kind="quiet" label="I have read this" onPress={() => void dismiss(op.clientUuid)} />
        </Card>
      ))}
    </Screen>
  );
}
